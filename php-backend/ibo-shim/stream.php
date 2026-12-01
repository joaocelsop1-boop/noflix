<?php
/**
 * IBO shim — stream.php (repasse de vídeo, mesmo modelo do stream.php do
 * CinePlus: a credencial do painel NUNCA aparece em nenhuma URL que o app
 * vê; o painel só é acessado no servidor).
 *
 * O app monta os streams como:
 *   <servidor>/live/<e-mail>/<senha>/<id>.ts
 *   <servidor>/movie/<e-mail>/<senha>/<id>.mp4
 *   <servidor>/series/<e-mail>/<senha>/<id>.mp4
 * O .htaccess reescreve para cá (?kind=&u=&p=&rest=). As playlists .m3u8
 * vindas do painel têm TODAS as URLs reescritas para cá também
 * (?seg=...&u=&p=), igual ao stream.php original.
 *
 * Ao vivo: BLOQUEADO (CinePlus só tem filmes e séries) — qualquer
 * /live/ cai em 403, nas três rotas abaixo.
 * Filme/série: repasse em blocos com suporte a Range (206).
 */
require_once __DIR__ . '/common.php';

$ALLOWED_TYPES = ['live', 'movie', 'series'];
$ALLOWED_EXTS = ['mp4', 'mkv', 'avi', 'mov', 'webm', 'm3u8', 'ts', 'mpg', 'mpeg', 'mp2t', 'm2ts', 'flv', 'wmv', '3gp', 'm4v', 'f4v', 'vob', 'asf', 'rm', 'rmvb', 'divx', 'ogv'];

function shim_stream_content_type($ext) {
    $map = [
        'm3u8' => 'application/vnd.apple.mpegurl',
        'ts' => 'video/MP2T', 'mp2t' => 'video/MP2T', 'm2ts' => 'video/MP2T',
        'mp4' => 'video/mp4', 'm4v' => 'video/x-m4v', 'f4v' => 'video/mp4',
        'mkv' => 'video/x-matroska', 'avi' => 'video/x-msvideo',
        'mov' => 'video/quicktime', 'webm' => 'video/webm',
        'mpg' => 'video/mpeg', 'mpeg' => 'video/mpeg',
        'flv' => 'video/x-flv', 'wmv' => 'video/x-ms-wmv', 'asf' => 'video/x-ms-asf',
        '3gp' => 'video/3gpp', 'vob' => 'video/mpeg', 'ogv' => 'video/ogg',
        'rm' => 'application/vnd.rn-realmedia', 'rmvb' => 'application/vnd.rn-realmedia',
        'divx' => 'video/divx', 'key' => 'application/octet-stream',
    ];
    return $map[strtolower($ext)] ?? 'application/octet-stream';
}

function shim_cache_control($ext) {
    $ext = strtolower($ext);
    if ($ext === 'ts' || $ext === 'm2ts' || $ext === 'mp2t') return 'public, max-age=31536000, immutable';
    if ($ext === 'm3u8') return 'no-cache';
    if (in_array($ext, ['mp4', 'mkv', 'webm', 'mov', 'avi', 'mpg', 'mpeg', 'm4v', 'f4v', 'ogv', '3gp'], true)) return 'public, max-age=86400';
    return 'no-cache';
}

// Valida kind/resto — nunca aceita ".." nem caracteres estranhos.
function shim_valid_rest($target) {
    if (!preg_match('#^(live|movie|series)/(.+)$#', $target, $m)) return null;
    $rest = $m[2];
    if (strpos($rest, '..') !== false) return null;
    if (preg_match('/%2e%2e/i', $rest)) return null;
    if (!preg_match('#^[A-Za-z0-9_\-./?=&%]+$#', $rest)) return null;
    return [$m[1], $rest];
}

function shim_resolve_url($uri, $base) {
    if (preg_match('#^https?://#i', $uri)) return $uri;
    $b = parse_url($base);
    $scheme = $b['scheme'] ?? 'http';
    $host = $b['host'] ?? '';
    $port = isset($b['port']) ? ':' . $b['port'] : '';
    if (strpos($uri, '/') === 0) return $scheme . '://' . $host . $port . $uri;
    $dir = rtrim(dirname($b['path'] ?? '/'), '/');
    return $scheme . '://' . $host . $port . $dir . '/' . $uri;
}

// Reescreve uma URL do painel para passar por este shim, com as
// credenciais DO CLIENTE (e-mail/senha do CinePlus) — nunca as do painel.
function shim_rewrite_panel_uri($uri, $playlistUrl, $email, $password) {
    $abs = shim_resolve_url($uri, $playlistUrl);
    $p = parse_url($abs);
    $hosts = [];
    foreach ([$GLOBALS['shimPanelHost'] ?? '', $GLOBALS['shimPanelRealHost'] ?? ''] as $h) {
        $hp = parse_url($h);
        if (!empty($hp['host'])) {
            $hosts[] = [strtolower($hp['host']), (int)($hp['port'] ?? (($hp['scheme'] ?? 'http') === 'https' ? 443 : 80))];
        }
    }
    $pPort = $p['port'] ?? (($p['scheme'] ?? 'http') === 'https' ? 443 : 80);
    $match = false;
    foreach ($hosts as $hh) {
        if (strtolower($p['host'] ?? '') === $hh[0] && (int)$pPort === $hh[1]) { $match = true; break; }
    }
    if (!$match) {
        // URL de outro host (servidor de stream): com a chave, vira token
        // opaco — senão voltava direta, com host e credencial expostos.
        $ext0 = strtolower(pathinfo(parse_url($abs, PHP_URL_PATH) ?? '', PATHINFO_EXTENSION));
        if ($ext0 !== '' && ibo_m3u_key() !== '') {
            $tok = ibo_m3u_encrypt_url($abs);
            if ($tok !== '') {
                $cred = '&u=' . rawurlencode($email) . '&p=' . rawurlencode($password);
                return 'stream.php?x=' . $tok . $cred;
            }
        }
        return $abs; // URL externa (CDN etc.): deixa como está
    }
    $path = $p['path'] ?? '';
    if (!preg_match('#^/(live|movie|series)/[^/]+/[^/]+/(.+)$#', $path, $m)) return $abs;
    $target = $m[1] . '/' . $m[2];
    if (!empty($p['query'])) $target .= '?' . $p['query'];
    $ext = strtolower(pathinfo(parse_url($target, PHP_URL_PATH), PATHINFO_EXTENSION));
    $cred = '&u=' . rawurlencode($email) . '&p=' . rawurlencode($password);
    if ($ext === 'm3u8') return 'stream.php?pl=' . rawurlencode($target) . $cred;
    return 'stream.php?seg=' . rawurlencode($target) . $cred;
}

function shim_rewrite_playlist($text, $playlistUrl, $email, $password) {
    $lines = explode("\n", $text);
    $out = [];
    foreach ($lines as $line) {
        $line = rtrim($line, "\r");
        if ($line === '') { $out[] = $line; continue; }
        if ($line[0] === '#') {
            $line = preg_replace_callback('/URI="([^"]+)"/', function ($m) use ($playlistUrl, $email, $password) {
                return 'URI="' . shim_rewrite_panel_uri($m[1], $playlistUrl, $email, $password) . '"';
            }, $line);
            $out[] = $line;
        } else {
            $out[] = shim_rewrite_panel_uri($line, $playlistUrl, $email, $password);
        }
    }
    return implode("\n", $out);
}

function shim_serve_playlist($url, $email, $password) {
    $res = ibo_upstream_get($url, 25);
    if (!empty($res['too_big'])) {
        // O painel devolveu o vídeo (não uma playlist) — repassa como vídeo
        // em blocos, sem guardar em memória.
        shim_serve_passthrough($url, 'mp4');
    }
    if ($res['error']) ibo_text_fail(502, 'Playlist indisponivel.');
    header('Content-Type: application/vnd.apple.mpegurl');
    header('Cache-Control: no-cache');
    echo shim_rewrite_playlist($res['body'], $res['url'], $email, $password);
    exit;
}

// ---------- playlist do painel COM failover automático ----------
// Igual ao shim_serve_playlist, mas a busca tenta os servidores da tabela
// panel_servers em ordem e PROMOVE o reserva se ele responder primeiro
// (ver ibo_upstream_get_failover em common.php). Usado nas rotas de
// playlist do painel (?pl= e VOD .m3u8). O ?x= (token opaco) continua no
// caminho comum: aquela URL já é direta, não é do painel.
function shim_serve_playlist_panel($kind, $rest, $email, $password, $settings, $pdo) {
    $res = ibo_upstream_get_failover($pdo, $settings, '/' . $kind . '/{USER}/{PASS}/' . $rest, [], 25, 2097152, 'playlist');
    if (!empty($res['too_big'])) {
        // O painel devolveu o vídeo (não uma playlist) — repassa como vídeo
        // em blocos, sem guardar em memória.
        shim_serve_passthrough($res['url'], 'mp4');
    }
    if ($res['error']) ibo_text_fail(502, 'Playlist indisponivel.');
    // Se o failover promoveu outro servidor, a reescrita usa o host NOVO —
    // senão as URLs do reserva não seriam reescritas para stream.php?seg=.
    if (!empty($res['server']['url'])) {
        $srv = $res['server'];
        $srvUrl = ibo_normalize_panel_url($srv['url']);
        $proxy = trim((string)($srv['panel_proxy'] ?? ''));
        $GLOBALS['shimPanelHost'] = $proxy !== '' ? rtrim($proxy, '/') : $srvUrl;
        $GLOBALS['shimPanelRealHost'] = $srvUrl;
    }
    header('Content-Type: application/vnd.apple.mpegurl');
    header('Cache-Control: no-cache');
    echo shim_rewrite_playlist($res['body'], $res['url'], $email, $password);
    exit;
}

function shim_serve_passthrough($url, $ext) {
    $ch = curl_init();
    curl_setopt($ch, CURLOPT_URL, $url);
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, false);
    curl_setopt($ch, CURLOPT_FOLLOWLOCATION, true);
    curl_setopt($ch, CURLOPT_MAXREDIRS, 5);
    curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 10);
    curl_setopt($ch, CURLOPT_USERAGENT, 'CinePlus-WebPlayer/1.0');
    curl_setopt($ch, CURLOPT_TIMEOUT, 0);
    curl_setopt($ch, CURLOPT_LOW_SPEED_LIMIT, 1024);
    curl_setopt($ch, CURLOPT_LOW_SPEED_TIME, 60);
    curl_setopt($ch, CURLOPT_BUFFERSIZE, 262144);
    curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, false);
    curl_setopt($ch, CURLOPT_SSL_VERIFYHOST, false);
    // HEAD é só sonda (o player quer os cabeçalhos): sem NOBODY o curl
    // baixaria o filme inteiro no servidor antes de responder.
    if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'HEAD') {
        curl_setopt($ch, CURLOPT_NOBODY, true);
    }
    $rangeHeaders = [];
    if (!empty($_SERVER['HTTP_RANGE'])) $rangeHeaders[] = 'Range: ' . $_SERVER['HTTP_RANGE'];
    if ($rangeHeaders) curl_setopt($ch, CURLOPT_HTTPHEADER, $rangeHeaders);
    curl_setopt($ch, CURLOPT_HEADERFUNCTION, function ($ch, $header) {
        $len = strlen($header);
        if (preg_match('/^HTTP\/\d+(?:\.\d+)?\s+(\d+)/i', $header, $m)) {
            http_response_code((int)$m[1]);
            if ((int)$m[1] >= 400) header('Cache-Control: no-store');
            return $len;
        }
        if (preg_match('/^(Content-Type|Content-Length|Content-Range|Accept-Ranges):/i', $header)) {
            header(trim($header));
        }
        return $len;
    });
    curl_setopt($ch, CURLOPT_WRITEFUNCTION, function ($ch, $data) {
        echo $data;
        flush();
        return strlen($data);
    });
    set_time_limit(0);
    header('Content-Type: ' . shim_stream_content_type($ext));
    header('Accept-Ranges: bytes');
    header('Cache-Control: ' . shim_cache_control($ext));
    curl_exec($ch);
    curl_close($ch);
    exit;
}

// ---- auth: e-mail/senha vêm na URL (u/p) — estilo Xtream ----
$email = $_GET['u'] ?? '';
$password = $_GET['p'] ?? '';
$user = ibo_auth($email, $password);
if (!$user) {
    ibo_text_fail(403, 'Plano inativo ou vencido.');
}

$mode = getenv('IBO_SHIM_MODE') ?: 'db';
$settings = ($mode === 'remote') ? ibo_settings_remote() : ibo_settings(ibo_pdo());
if ($settings['sigma_username'] === '' || $settings['sigma_password'] === '' || ibo_panel_base_url($settings) === '') {
    ibo_text_fail(503, 'Servidor IPTV nao configurado.');
}
// $pdo do failover: no modo remote não há banco (o único candidato é o
// $settings, sem promoção).
$failoverPdo = ($mode === 'remote') ? null : ibo_pdo();
// ENFORCE da trava de telas (não só o toque): o vídeo é o ponto onde a
// trava tem que valer. Antes isto aqui só renovava o last_seen_at e
// nunca bloqueava — um aparelho bloqueado no login tocava tudo pela
// playlist em cache. Agora: token (?d=) válido → renova e libera;
// sem token e sem nenhuma sessão de APK, com as telas ocupadas (ex.:
// o site com a tela) → 403 e o vídeo NÃO toca. $strictKey=false porque
// o player usa outro User-Agent que o login (ExoPlayer x OkHttp) —
// exigir a chave exata travaria até o aparelho legítimo (ver common.php).
$enforce = ibo_device_session_enforce($failoverPdo, $user, false);
if (!$enforce['allowed']) {
    ibo_text_fail(403, $enforce['message']);
}
$GLOBALS['shimPanelHost'] = ibo_panel_base_url($settings);
$GLOBALS['shimPanelRealHost'] = ibo_normalize_panel_url($settings['sigma_url'] ?? '');

// ---- stream opaco (?x=<token>): URL do fornecedor descriptografada no servidor ----
// O token só é gerado pelo ibo_rewrite_m3u (cache da M3U) com a chave
// IBO_M3U_KEY; sem a chave, nenhum token válido existe. Sem chave ou token
// inválido → 400. O host descriptografado nunca é devolvido ao cliente.
function shim_serve_token_playlist($url, $email, $password) {
    $res = ibo_upstream_get($url, 25);
    if (!empty($res['too_big'])) {
        shim_serve_passthrough($url, 'mp4');
    }
    if ($res['error']) ibo_text_fail(502, 'Playlist indisponivel.');
    $lines = explode("\n", $res['body']);
    $out = [];
    $cred = '&u=' . rawurlencode($email) . '&p=' . rawurlencode($password);
    foreach ($lines as $line) {
        $line = rtrim($line, "\r");
        if ($line === '') { $out[] = $line; continue; }
        if ($line[0] === '#') {
            $line = preg_replace_callback('/URI="([^"]+)"/', function ($m) use ($res, $cred) {
                $abs = shim_resolve_url($m[1], $res['url']);
                $tok = ibo_m3u_encrypt_url($abs);
                return ($tok !== '') ? 'URI="stream.php?x=' . $tok . $cred . '"' : $m[0];
            }, $line);
            $out[] = $line;
        } else {
            $abs = shim_resolve_url($line, $res['url']);
            $tok = ibo_m3u_encrypt_url($abs);
            $out[] = ($tok !== '') ? ('stream.php?x=' . $tok . $cred) : $line;
        }
    }
    header('Content-Type: application/vnd.apple.mpegurl');
    header('Cache-Control: no-cache');
    echo implode("\n", $out);
    exit;
}

if (isset($_GET['x'])) {
    $up = ibo_m3u_decrypt_url($_GET['x']);
    if ($up === '' || !preg_match('#^https?://#i', $up)) ibo_text_fail(400, 'Parametro invalido.');
    $uh = parse_url($up, PHP_URL_HOST) ?? '';
    $upath = parse_url($up, PHP_URL_PATH) ?? '';
    // Defesa em profundidade: nunca buscar endereço interno/privado.
    $uhLow = strtolower($uh);
    if ($uhLow === '' || $uhLow === 'localhost' || $uhLow === 'php' || $uhLow === 'db' || $uhLow === 'app'
        || preg_match('#^(127\.|10\.|172\.(1[6-9]|2[0-9]|3[01])\.|192\.168\.)#', $uhLow)) {
        ibo_text_fail(400, 'Parametro invalido.');
    }
    $ext = strtolower(pathinfo($upath, PATHINFO_EXTENSION));
    // Ao vivo não passa por aqui: .ts sem /movie|/series/ é canal ao vivo.
    if ($ext === 'ts' && !preg_match('#/(movie|series)/#i', $upath)) ibo_text_fail(403, 'TV ao vivo indisponivel.');
    if (!in_array($ext, $ALLOWED_EXTS, true)) $ext = 'mp4';
    if ($ext === 'm3u8') {
        shim_serve_token_playlist($up, $email, $password);
    }
    shim_serve_passthrough($up, $ext);
}

// ---- roteamento ----
if (isset($_GET['pl'])) {
    $v = shim_valid_rest($_GET['pl']);
    if (!$v) ibo_text_fail(400, 'Parametro invalido.');
    list($kind, $rest) = $v;
    if ($kind === 'live') ibo_text_fail(403, 'TV ao vivo indisponivel.');
    shim_serve_playlist_panel($kind, $rest, $email, $password, $settings, $failoverPdo);
}

if (isset($_GET['seg'])) {
    $v = shim_valid_rest($_GET['seg']);
    if (!$v) ibo_text_fail(400, 'Parametro invalido.');
    list($kind, $rest) = $v;
    if ($kind === 'live') ibo_text_fail(403, 'TV ao vivo indisponivel.');
    $ext = strtolower(pathinfo(parse_url($rest, PHP_URL_PATH), PATHINFO_EXTENSION));
    shim_serve_passthrough(ibo_panel_stream_url($settings, $kind, $rest), $ext);
}

$kind = $_GET['kind'] ?? '';
$rest = $_GET['rest'] ?? '';
$v = shim_valid_rest($kind . '/' . $rest);
if (!$v) ibo_text_fail(400, 'Parametro invalido.');
list($kind, $rest) = $v;
if ($kind === 'live') ibo_text_fail(403, 'TV ao vivo indisponivel.');
$ext = strtolower(pathinfo(parse_url($rest, PHP_URL_PATH), PATHINFO_EXTENSION));
if ($ext === 'm3u8') {
    shim_serve_playlist_panel($kind, $rest, $email, $password, $settings, $failoverPdo);
}
if (!in_array($ext, $ALLOWED_EXTS, true)) $ext = 'mp4';
shim_serve_passthrough(ibo_panel_stream_url($settings, $kind, $rest), $ext);
