<?php
/**
 * CinePlus - Cron de sync da lista M3U do painel (30/11/2026)
 *
 * POR QUE EXISTE: a lista completa (41 mil filmes + 1,3 mil séries,
 * ~15 MB) leva 30-60 s para o painel gerar, e nenhum pedido HTTP
 * através do /app/php/* sobrevive mais que ~30 s (o proxy na frente
 * corta a resposta — provado com diag_sleep=35 em 30/11). Por isso a
 * lista é construída AQUI, via CLI (sem limite de tempo), e gravada em
 * cache/m3u-plus.txt; o get.php do shim só serve o cache (< 1 s).
 *
 * O QUE FAZ:
 *   1. busca a m3u_plus AO VIVO no painel (via o proxy, até 180 s);
 *   2. reescreve os streams para stream.php (mesma regra do get.php),
 *      com placeholders __U__/__P__ no lugar das credenciais do
 *      cliente — o get.php substitui na hora de servir;
 *   3. grava atomicamente em cache/m3u-plus.txt (temp + rename);
 *   4. se o painel falhar, o cache antigo é mantido (nada é apagado).
 *
 * USO (crontab no host, a cada 30 min — o container PHP NÃO roda cron
 * sozinho; o nome do container varia por deploy no Coolify):
 *   0,30 * * * * docker exec $(docker ps --filter name=php --format '{{.Names}}' | head -1) php /var/www/html/cron-sync-m3u.php
 *
 * O get.php também dispara este script em 2º plano quando o cache está
 * vencido ou ausente, então o agendamento só garante a atualização
 * mesmo sem ninguém abrindo o app.
 *
 * SÓ CLI: chamado por HTTP devolve 403. Não recebe parâmetro, não
 * devolve segredo (a senha do painel nunca vai para o log).
 */

// Trava CLI — nunca roda pelo navegador.
if (php_sapi_name() !== 'cli') {
    http_response_code(403);
    die('Somente via CLI (cron).');
}

require_once __DIR__ . '/ibo-shim/common.php';

if (function_exists('set_time_limit')) set_time_limit(0);
// A lista do painel passa de 64 MB (medido 30/11: o download foi cortado
// no teto de 64 MB com HTTP 200). A reescrita segura ~4x o tamanho em
// memória (corpo + linhas + saída), então 512 MB de teto.
if (function_exists('ini_set')) @ini_set('memory_limit', '512M');

$startedAt = microtime(true);

// Trava por arquivo: um sync por vez (o get.php pode disparar em
// paralelo com o cron). Se a trava existir e tiver < 10 min, sai.
$lockFile = __DIR__ . '/cache/m3u-sync.lock';
if (!is_dir(__DIR__ . '/cache')) @mkdir(__DIR__ . '/cache', 0777, true);
$lock = @fopen($lockFile, 'c');
// Grava o status da última execução em cache/m3u-sync-status.json, para
// conferir de fora se o build rodou (o error_log do container não é
// visível daqui). Chamado em cada saída.
function m3u_sync_status($ok, $detail) {
    $file = __DIR__ . '/cache/m3u-sync-status.json';
    @file_put_contents($file, json_encode([
        'ok' => $ok,
        'at' => gmdate('Y-m-d H:i:s') . ' UTC',
        'detail' => $detail,
    ], JSON_UNESCAPED_SLASHES));
}

if ($lock === false || !flock($lock, LOCK_EX | LOCK_NB)) {
    error_log('cron-sync-m3u: ja rodando — saindo.');
    m3u_sync_status(false, 'ja rodando');
    exit(0);
}

$mode = getenv('IBO_SHIM_MODE') ?: 'db';
$settings = ($mode === 'remote') ? ibo_settings_remote() : ibo_settings(ibo_pdo());
if ($settings['sigma_username'] === '' || $settings['sigma_password'] === '' || ibo_panel_base_url($settings) === '') {
    error_log('cron-sync-m3u: servidor IPTV nao configurado.');
    m3u_sync_status(false, 'servidor IPTV nao configurado');
    flock($lock, LOCK_UN);
    fclose($lock);
    exit(1);
}

// Failover automático: se o ativo cair, o reserva responde e vira o ativo
// (ver ibo_upstream_get_failover em ibo-shim/common.php). No modo remote
// não há banco: o único candidato é o $settings (env), sem promoção.
$failoverPdo = ($mode === 'remote') ? null : ibo_pdo();
$res = ibo_upstream_get_failover($failoverPdo, $settings, '/get.php', ['type' => 'm3u_plus', 'output' => 'ts'], 180, 256 * 1024 * 1024, 'm3u');
if ($res['error']) {
    $detail = 'painel falhou: HTTP ' . ($res['code'] ?? '?');
    if (!empty($res['curl_error'])) $detail .= ' | curl: ' . $res['curl_error'];
    if (!empty($res['too_big'])) $detail .= ' | resposta > 256 MB';
    error_log('cron-sync-m3u: painel falhou — cache antigo mantido. ' . $detail);
    m3u_sync_status(false, $detail);
    flock($lock, LOCK_UN);
    fclose($lock);
    exit(1);
}

$panelHost = parse_url(ibo_panel_base_url($settings), PHP_URL_HOST);
$realHost = parse_url(ibo_normalize_panel_url($settings['sigma_url'] ?? ''), PHP_URL_HOST);
// Se o failover promoveu outro servidor, a lista veio dele: a reescrita
// tem que usar o host NOVO, senão as URLs do reserva não seriam reescritas.
if (!$res['error'] && !empty($res['server']['url'])) {
    $srvHost = parse_url(ibo_normalize_panel_url($res['server']['url']), PHP_URL_HOST);
    if (is_string($srvHost) && $srvHost !== '') { $panelHost = $srvHost; $realHost = $srvHost; }
}
$rewritten = ibo_rewrite_m3u($res['body'], $panelHost, $realHost, '&u=__U__&p=__P__');

if (substr(ltrim($rewritten), 0, 7) !== '#EXTM3U') {
    error_log('cron-sync-m3u: resposta do painel nao e M3U — cache antigo mantido.');
    m3u_sync_status(false, 'resposta do painel nao e M3U');
    flock($lock, LOCK_UN);
    fclose($lock);
    exit(1);
}

$tmp = IBO_M3U_CACHE_FILE . '.tmp.' . getmypid();
if (@file_put_contents($tmp, $rewritten, LOCK_EX) === false || !@rename($tmp, IBO_M3U_CACHE_FILE)) {
    @unlink($tmp);
    error_log('cron-sync-m3u: nao consegui gravar o cache.');
    m3u_sync_status(false, 'nao consegui gravar o cache');
    flock($lock, LOCK_UN);
    fclose($lock);
    exit(1);
}

$secs = (int)round(microtime(true) - $startedAt);
$lines = substr_count($rewritten, "\n") + 1;
m3u_sync_status(true, $lines . ' linhas, ' . round(strlen($rewritten) / 1048576, 1) . ' MB em ' . $secs . 's');
error_log('cron-sync-m3u: OK ' . $lines . ' linhas, ' . round(strlen($rewritten) / 1048576, 1) . ' MB em ' . $secs . 's.');
flock($lock, LOCK_UN);
fclose($lock);
exit(0);
