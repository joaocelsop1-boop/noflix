<?php
/**
 * IBO shim — get.php (playlist M3U, protocolo Xtream).
 *
 * O app (ou outro player) chama:
 *   get.php?username=<e-mail>&password=<senha>&type=m3u_plus&output=ts
 * Valida e-mail/senha do CinePlus + plano ativo, busca a M3U no painel
 * com as credenciais DO SERVIDOR e reescreve todas as URLs dos streams
 * para passarem por stream.php (com as credenciais do cliente).
 */
require_once __DIR__ . '/common.php';

// A lista completa (~15 MB) demora mais que os 30 s padrao do PHP para
// baixar pelo proxy e reescrever: sem isso o processo morre com 500.
set_time_limit(120);
ini_set('memory_limit', '256M');

$username = $_GET['username'] ?? '';
$password = $_GET['password'] ?? '';

$user = ibo_auth($username, $password);
if (!$user) {
    ibo_text_fail(403, 'Plano inativo ou vencido.');
}

$mode = getenv('IBO_SHIM_MODE') ?: 'db';
$settings = ($mode === 'remote') ? ibo_settings_remote() : ibo_settings(ibo_pdo());
if ($settings['sigma_username'] === '' || $settings['sigma_password'] === '' || ibo_panel_base_url($settings) === '') {
    ibo_text_fail(503, 'Servidor IPTV nao configurado.');
}

$type = ($_GET['type'] ?? 'm3u_plus') === 'm3u' ? 'm3u' : 'm3u_plus';
$output = $_GET['output'] ?? 'ts';
$upstream = ibo_panel_base_url($settings)
    . '/get.php?username=' . urlencode($settings['sigma_username'])
    . '&password=' . urlencode($settings['sigma_password'])
    . '&type=' . $type . '&output=' . urlencode($output);
if (!empty($settings['panel_proxy'])) {
    $upstream .= '&panel=' . urlencode(ibo_normalize_panel_url($settings['sigma_url'] ?? ''));
}

$res = ibo_upstream_get($upstream, 60, 64 * 1024 * 1024); // M3U completa (41 mil filmes + series) tem ~15 MB: o teto padrao de 2 MB abortava e virava 502. get.php devolve lista em texto, nunca video, entao o teto alto e seguro.
if ($res['error']) {
    ibo_text_fail(502, 'Playlist indisponivel.');
}

$panelHost = parse_url(ibo_panel_base_url($settings), PHP_URL_HOST);
$realHost = parse_url(ibo_normalize_panel_url($settings['sigma_url'] ?? ''), PHP_URL_HOST);
$cred = '&u=' . rawurlencode($username) . '&p=' . rawurlencode($password);

$lines = explode("\n", $res['body']);
$out = [];
$pendingExtinf = null;
foreach ($lines as $line) {
    $line = rtrim($line, "\r");
    // Sem TV ao vivo no CinePlus: descarta o canal ao vivo e o #EXTINF dele.
    if (strpos($line, '#EXTINF') === 0) { $pendingExtinf = $line; continue; }
    if ($pendingExtinf !== null) {
        if (preg_match('#^https?://[^/]+/live/#i', $line)) { $pendingExtinf = null; continue; }
        $out[] = $pendingExtinf;
        $pendingExtinf = null;
    }
    if (preg_match('#^https?://([^/]+)/((live|movie|series)/[^/]+/[^/]+/.+)$#i', $line, $m)) {
        $host = strtolower($m[1]);
        if ($host === strtolower((string)$panelHost) || $host === strtolower((string)$realHost)) {
            $line = 'stream.php?seg=' . rawurlencode($m[2]) . $cred;
        }
    }
    $out[] = $line;
}

header('Content-Type: application/x-mpegurl; charset=utf-8');
header('Cache-Control: no-cache');
echo implode("\n", $out);
