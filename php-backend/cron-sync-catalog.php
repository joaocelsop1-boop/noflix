<?php
/**
 * CinePlus - Cron de sync do catálogo no MySQL (tudo52)
 *
 * POR QUE EXISTE: o catálogo do painel (41 mil filmes, 1,3 mil séries)
 * leva 30-60s para o painel gerar ao vivo. O `catalog_snapshot`
 * (api.php) serve a navegação (home, grade, busca, gêneros, detalhe)
 * do MySQL — mas o banco só tem o que o sync gravou. Este script busca
 * as listas no painel e grava/atualiza `catalog_items` + `catalog_meta`
 * (mesmas funções do refresh em 2º plano, que aquece o banco quando há
 * tráfego; o cron garante o sync mesmo sem ninguém navegando, e é o
 * ÚNICO que apaga os títulos que sumiram do painel).
 *
 * O QUE FAZ (por aba: movie, series — NADA de TV ao vivo):
 *   1. busca get_vod_streams + get_series + categorias AO VIVO no painel
 *      (call_sigma, até 120s por lista — o painel é lento para gerar);
 *   2. grava/atualiza as linhas (INSERT ... ON DUPLICATE KEY UPDATE);
 *   3. apaga as linhas da aba que NÃO vieram nesta volta (updated_at
 *      anterior ao início do sync) — SÓ quando a lista veio não-vazia;
 *      se o painel falhar, NADA é apagado (o snapshot antigo continua
 *      sendo servido);
 *   4. grava synced_at + contagens + categorias em catalog_meta.
 *
 * USO (crontab no host, a cada 30 min — o container PHP NÃO roda cron
 * sozinho; o nome do container varia por deploy no Coolify):
 *   */30 * * * * docker exec $(docker ps --filter name=php --format '{{.Names}}' | head -1) php /var/www/html/cron-sync-catalog.php
 *
 * Sem o agendamento, nada quebra: o refresh em 2º plano do api.php
 * (stale-while-revalidate) continua aquecendo o banco quando o cache em
 * arquivo vence — o cron só é o sync garantido + a limpeza dos removidos.
 *
 * SÓ CLI: chamado por HTTP devolve 403. Não recebe parâmetro, não
 * devolve segredo (a senha do painel nunca vai para o log).
 */

// Trava CLI — nunca roda pelo navegador.
if (php_sapi_name() !== 'cli') {
    http_response_code(403);
    die('Somente via CLI (cron).');
}

// Reaproveita call_sigma(), sigma_url(), catalog_upsert_items(),
// catalog_meta_set() e ensure_catalog_schema() de api.php. O require
// roda o switch de api.php com ação vazia (default = nada); o output
// buffer engole essa saída para o log do cron ficar limpo.
ob_start();
require_once __DIR__ . '/api.php';
ob_end_clean();

if (function_exists('set_time_limit')) set_time_limit(0);

$settings = get_settings($pdo);
ensure_catalog_schema($pdo);

$syncStart = date('Y-m-d H:i:s');
$startedAt = microtime(true);

/** Busca uma lista AO VIVO no painel (sem cache em arquivo). Com failover:
 * se o ativo cair, o reserva responde e vira o ativo — o cron é quem
 * detecta a queda de madrugada, quando ninguém está navegando. */
function sync_fetch_list(&$settings, $action) {
    global $pdo;
    $res = call_sigma_failover($pdo, $settings, $action, '', 120);
    if ($res['error'] || empty($res['data']) || !is_array($res['data'])) {
        error_log('cron-sync-catalog: ' . $action . ' falhou (' . ($res['message'] ?? 'resposta vazia') . ') — snapshot antigo mantido.');
        return null;
    }
    return $res['data'];
}

/** id => nome das categorias de uma aba (para o upsert gravar o nome). */
function sync_category_map($list) {
    $map = [];
    foreach ((array)$list as $c) {
        if (isset($c['category_id'])) $map[(string)$c['category_id']] = (string)($c['category_name'] ?? '');
    }
    return $map;
}

$summary = [];
foreach (['movie' => ['get_vod_streams', 'get_vod_categories', 'cat_movie'],
          'series' => ['get_series', 'get_series_categories', 'cat_series']] as $kind => [$listAction, $catAction, $catMetaKey]) {
    $cats = sync_fetch_list($settings, $catAction);
    $catMap = $cats !== null ? sync_category_map($cats) : [];
    if ($cats !== null) {
        catalog_meta_set($pdo, $catMetaKey, json_encode(array_values(array_map(
            function ($c) { return ['category_id' => (string)($c['category_id'] ?? ''), 'category_name' => (string)($c['category_name'] ?? '')]; },
            array_filter((array)$cats, function ($c) { return isset($c['category_id']); }),
        ))));
    }
    $items = sync_fetch_list($settings, $listAction);
    if ($items === null) {
        $summary[$kind] = 'falhou (mantido)';
        continue;
    }
    catalog_upsert_items($pdo, $kind, $items, $catMap);
    // Apaga o que sumiu do painel NESTA volta: linha da aba com
    // updated_at anterior ao início do sync (o upsert marca NOW() em
    // tudo que veio). Só roda com lista não-vazia — com a lista vazia
    // o sync nem chega aqui (sync_fetch_list devolve null).
    try {
        $del = $pdo->prepare("DELETE FROM catalog_items WHERE kind = ? AND updated_at < ?");
        $del->execute([$kind, $syncStart]);
        $removed = $del->rowCount();
    } catch (Throwable $e) {
        error_log('cron-sync-catalog: limpeza ' . $kind . ': ' . $e->getMessage());
        $removed = -1;
    }
    $total = (int)$pdo->query("SELECT COUNT(*) FROM catalog_items WHERE kind = '" . $kind . "'")->fetchColumn();
    catalog_meta_set($pdo, $kind === 'movie' ? 'count_movie' : 'count_series', (string)$total);
    $summary[$kind] = 'total=' . $total . ' removidos=' . $removed;
}

catalog_meta_set($pdo, 'synced_at', date('Y-m-d H:i:s'));
$secs = (int)round(microtime(true) - $startedAt);
error_log('cron-sync-catalog: movie[' . $summary['movie'] . '] series[' . $summary['series'] . '] em ' . $secs . 's.');
