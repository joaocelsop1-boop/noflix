<?php
/**
 * IBO shim — get.php (playlist M3U, protocolo Xtream).
 *
 * O app (ou outro player) chama:
 *   get.php?username=<e-mail>&password=<senha>&type=m3u_plus&output=ts
 * Valida e-mail/senha do CinePlus + plano ativo e devolve a M3U com os
 * streams reescritos para stream.php (com as credenciais do cliente).
 *
 * A lista NÃO é buscada ao vivo no pedido: o painel leva 30-60 s para
 * gerá-la e nenhum pedido HTTP através do /app/php/* sobrevive mais que
 * ~30 s (o proxy na frente corta a resposta). O cron CLI
 * (cron-sync-m3u.php, sem limite de tempo) busca e grava o cache em
 * cache/m3u-plus.txt; aqui só servimos o cache (rápido, < 1 s). Se o
 * cache estiver vencido, servimos ele mesmo assim e disparamos o refresh
 * em 2º plano. Só sem cache nenhum é que tentamos a busca ao vivo (que
 * pode morrer no corte de 30 s e virar 502).
 */
require_once __DIR__ . '/common.php';

// A lista do painel passa de 64 MB; a reescrita segura ~4x o tamanho em
// memória, então o teto aqui é 512 MB.
if (function_exists('ini_set')) @ini_set('memory_limit', '512M');

$username = $_GET['username'] ?? '';
$password = $_GET['password'] ?? '';

$user = ibo_auth($username, $password);
if (!$user) {
    ibo_text_fail(403, 'Plano inativo ou vencido.');
}

// Trava de telas (mesmo controle do site): se as telas já estão ocupadas
// por outro aparelho, o login NOVO é bloqueado — nunca expulsa quem já
// está assistindo. No modo remote não há banco: o gate libera.
$gate = ibo_device_session_gate(ibo_device_pdo(), $user);
if (!$gate['allowed']) {
    ibo_text_fail(403, $gate['message']);
}
// Token da sessão deste aparelho (devolvido pelo gate): vai nas URLs de
// stream da M3U (?d=<token>) para o stream.php identificar o aparelho
// com precisão (ver ibo_device_session_enforce). Sem ele, o stream só
// consegue a heurística "existe sessão de APK" — e um aparelho a mais
// pega carona nela. Sem token (admin/remote), serve a M3U como antes.
$deviceToken = (string)($gate['token'] ?? '');

$cred = '&u=' . rawurlencode($username) . '&p=' . rawurlencode($password);

// ---- caminho rápido: cache em arquivo ----
$cacheFile = IBO_M3U_CACHE_FILE;
if (is_file($cacheFile) && filesize($cacheFile) > 1000) {
    $age = time() - (int)filemtime($cacheFile);
    if ($age > IBO_M3U_CACHE_TTL) {
        // Vencido: serve o velho e atualiza em 2º plano.
        ibo_m3u_refresh_background();
    }
    $cached = file_get_contents($cacheFile);
    if ($cached !== false && $cached !== '') {
        if ($deviceToken !== '') {
            // Só as URLs de stream têm '&u=__U__' (as linhas #EXTINF não
            // têm) — injeta o token do aparelho nelas antes de trocar as
            // credenciais. Um str_replace a mais no cache (~100 MB) é
            // barato (operação em C, mesmo custo do replace de __U__/__P__).
            $cached = str_replace('&u=__U__', '&d=' . $deviceToken . '&u=__U__', $cached);
        }
        header('Content-Type: application/x-mpegurl; charset=utf-8');
        header('Cache-Control: no-cache');
        echo str_replace(['__U__', '__P__'], [rawurlencode($username), rawurlencode($password)], $cached);
        exit;
    }
}

// ---- sem cache: dispara a construção e tenta a busca ao vivo ----
ibo_m3u_refresh_background();

$mode = getenv('IBO_SHIM_MODE') ?: 'db';
$settings = ($mode === 'remote') ? ibo_settings_remote() : ibo_settings(ibo_pdo());
if ($settings['sigma_username'] === '' || $settings['sigma_password'] === '' || ibo_panel_base_url($settings) === '') {
    ibo_text_fail(503, 'Servidor IPTV nao configurado.');
}

$type = ($_GET['type'] ?? 'm3u_plus') === 'm3u' ? 'm3u' : 'm3u_plus';
$output = $_GET['output'] ?? 'ts';
// Failover automático: se o ativo cair, o reserva responde e vira o ativo
// (ver ibo_upstream_get_failover em common.php). No modo remote não há
// banco: o único candidato é o $settings (env), sem promoção.
$failoverPdo = ($mode === 'remote') ? null : ibo_pdo();
$res = ibo_upstream_get_failover($failoverPdo, $settings, '/get.php', ['type' => $type, 'output' => $output], 60, 256 * 1024 * 1024, 'm3u'); // A lista do painel passa de 64 MB (medido 30/11: o download foi cortado no teto de 64 MB com HTTP 200). get.php devolve lista em texto, nunca video, entao o teto alto e seguro.
if ($res['error']) {
    // Deixa o motivo no arquivo de status (mesmo que o cron usa), para
    // diagnosticar sem abrir o terminal do container.
    $detail = 'ao vivo falhou: HTTP ' . ($res['code'] ?? '?');
    if (!empty($res['curl_error'])) $detail .= ' | curl: ' . $res['curl_error'];
    if (!empty($res['too_big'])) $detail .= ' | resposta > 256 MB';
    @file_put_contents(__DIR__ . '/../cache/m3u-sync-status.json', json_encode([
        'ok' => false,
        'at' => gmdate('Y-m-d H:i:s') . ' UTC',
        'detail' => $detail,
    ], JSON_UNESCAPED_SLASHES));
    ibo_text_fail(502, 'Playlist indisponivel.');
}

$panelHost = parse_url(ibo_panel_base_url($settings), PHP_URL_HOST);
$realHost = parse_url(ibo_normalize_panel_url($settings['sigma_url'] ?? ''), PHP_URL_HOST);
// Se o failover promoveu outro servidor, a lista veio dele: a reescrita
// tem que usar o host NOVO, senão as URLs do reserva não seriam reescritas.
if (!$res['error'] && !empty($res['server']['url'])) {
    $srvHost = parse_url(ibo_normalize_panel_url($res['server']['url']), PHP_URL_HOST);
    if (is_string($srvHost) && $srvHost !== '') { $panelHost = $srvHost; $realHost = $srvHost; }
}

header('Content-Type: application/x-mpegurl; charset=utf-8');
header('Cache-Control: no-cache');
$m3u = ibo_rewrite_m3u($res['body'], $panelHost, $realHost, $cred);
if ($deviceToken !== '') {
    // Caminho ao vivo (sem cache): as URLs já têm a credencial real
    // (&u=<e-mail>), não o placeholder — injeta o token do aparelho do
    // mesmo jeito.
    $m3u = str_replace('&u=' . rawurlencode($username), '&d=' . $deviceToken . '&u=' . rawurlencode($username), $m3u);
}
echo $m3u;
