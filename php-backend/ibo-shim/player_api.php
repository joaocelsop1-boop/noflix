<?php
/**
 * IBO shim — player_api.php (protocolo Xtream).
 *
 * Suporta:
 * 1) Login inicial Xtream: player_api.php?username=<e-mail>&password=<senha>
 *    (action vazia — é assim que Vu Player, IPTV Smarters, XCIPTV e o
 *    login por portal do IBO validam a conta ao clicar em "Entrar").
 *    Valida o cliente na tabela users do CinePlus (mesma senha do site,
 *    bcrypt) e devolve user_info + server_info com a validade do plano.
 *
 * 2) Consultas de catalogo: player_api.php?username=<e-mail>&password=<senha>&action=...
 *    Repassa a chamada ao painel Xtream com as credenciais DO SERVIDOR;
 *    o cliente nunca ve a credencial do painel.
 *
 * TV ao vivo: BLOQUEADA (CinePlus so tem filmes e series).
 */
require_once __DIR__ . '/common.php';

if (function_exists('ini_set')) {
    @ini_set('memory_limit', '512M');
    @ini_set('max_execution_time', '120');
}

$ALLOWED_ACTIONS = [
    'get_live_streams', 'get_vod_streams', 'get_series',
    'get_live_categories', 'get_vod_categories', 'get_series_categories',
    'get_series_info', 'get_vod_info', 'get_short_epg', 'get_simple_data_table',
];
// Params extras que o Xtream aceita nestas actions (o resto e descartado).
$ALLOWED_PARAMS = ['category_id', 'series_id', 'vod_id', 'stream_id'];

$username = trim((string)($_GET['username'] ?? ''));
$password = (string)($_GET['password'] ?? '');
$action   = trim((string)($_GET['action'] ?? ''));

// =========================================================================
// 1) LOGIN INICIAL XTREAM (action vazia)
// =========================================================================
if ($action === '') {
    $user = ibo_auth($username, $password);
    if (!$user) {
        header('Content-Type: application/json; charset=utf-8');
        header('Cache-Control: no-cache');
        echo json_encode([
            'user_info' => [
                'auth' => 0,
                'status' => 'Disabled',
                'message' => 'E-mail ou senha incorretos, ou plano expirado.'
            ]
        ], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        exit;
    }

    $expTimestamp = !empty($user['expires_at']) ? strtotime($user['expires_at']) : (time() + 86400 * 30);
    $createdTimestamp = !empty($user['created_at']) ? strtotime($user['created_at']) : time();

    // Trava de telas (mesmo controle do site: user_sessions +
    // plans.screens): se as telas já estão ocupadas por outro aparelho, o
    // login NOVO é bloqueado — nunca expulsa quem já está assistindo.
    // No modo remote não há banco: o gate libera (ver common.php).
    $gate = ibo_device_session_gate(ibo_device_pdo(), $user);
    if (!$gate['allowed']) {
        header('Content-Type: application/json; charset=utf-8');
        header('Cache-Control: no-cache');
        echo json_encode([
            'user_info' => [
                'auth' => 0,
                'status' => 'Disabled',
                'message' => $gate['message']
            ]
        ], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        exit;
    }

    // Telas simultaneas: a coluna screens fica na tabela plans (users.plan_id),
    // nao na tabela users. Sem plano, vale 1.
    $screens = 1;
    if (!empty($user['plan_id'])) {
        try {
            $stmt = ibo_pdo()->prepare("SELECT screens FROM plans WHERE id = ? LIMIT 1");
            $stmt->execute([(int)$user['plan_id']]);
            $row = $stmt->fetch();
            if ($row && (int)$row['screens'] > 0) $screens = (int)$row['screens'];
        } catch (Exception $e) {
            $screens = 1;
        }
    }

    // Host publico: por dentro do Docker o HTTP_HOST chega como "php"
    // (nome do servico) — o aplicativo usaria isso para montar URLs.
    // Usa o host encaminhado pelo proxy quando houver; senao, cineplus.shop.
    $host = $_SERVER['HTTP_X_FORWARDED_HOST'] ?? $_SERVER['HTTP_HOST'] ?? 'cineplus.shop';
    if ($host === '' || $host === 'php') $host = 'cineplus.shop';
    $proto = 'http';
    if ((!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
        || strtolower((string)($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '')) === 'https'
        || $host === 'cineplus.shop') {
        $proto = 'https';
    }
    $port  = ($proto === 'https') ? '443' : '80';

    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-cache');
    echo json_encode([
        'user_info' => [
            'username' => $user['email'] ?? $username,
            'password' => $password,
            'message' => 'CinePlus TV - Conectado com sucesso',
            'auth' => 1,
            'status' => 'Active',
            'exp_date' => (string)$expTimestamp,
            'is_trial' => (($user['status'] ?? '') === 'trial') ? '1' : '0',
            'active_cons' => '0',
            'created_at' => (string)$createdTimestamp,
            'max_connections' => (string)$screens,
            'allowed_output_formats' => ['m3u8', 'ts', 'mp4', 'mkv', 'avi']
        ],
        'server_info' => [
            'url' => $host,
            'port' => $port,
            'https_port' => '443',
            'server_protocol' => $proto,
            'rtmp_port' => '8880',
            'timezone' => 'America/Sao_Paulo',
            'timestamp_now' => time(),
            'time_now' => date('Y-m-d H:i:s')
        ]
    ], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    exit;
}

// =========================================================================
// 2) VALIDACOES DE ACTIONS
// =========================================================================
if (!in_array($action, $ALLOWED_ACTIONS, true)) {
    ibo_json_fail(400, 'action-invalida');
}

$user = ibo_auth($username, $password);
if (!$user) {
    ibo_json_fail(401, 'E-mail ou senha invalidos, ou plano vencido.');
}

$mode = getenv('IBO_SHIM_MODE') ?: 'db';
$settings = ($mode === 'remote') ? ibo_settings_remote() : ibo_settings(ibo_pdo());
if ($settings['sigma_username'] === '' || $settings['sigma_password'] === '' || ibo_panel_base_url($settings) === '') {
    ibo_json_fail(503, 'Servidor IPTV nao configurado.');
}

// Sem TV ao vivo no CinePlus: as actions de ao vivo respondem vazio,
// sem nem chamar o painel. O botao pode continuar aparecendo no app,
// mas sem nenhum canal dentro.
if ($action === 'get_live_categories' || $action === 'get_live_streams' || $action === 'get_simple_data_table') {
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-cache');
    echo '[]';
    exit;
}
if ($action === 'get_short_epg') {
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-cache');
    echo '{"epg_listings":[]}';
    exit;
}

// =========================================================================
// 3) CONSULTA AO PAINEL (COM AS CREDENCIAIS DO SERVIDOR)
// =========================================================================
$extra = '';
foreach ($ALLOWED_PARAMS as $p) {
    if (isset($_GET[$p]) && $_GET[$p] !== '') {
        $extra .= '&' . $p . '=' . urlencode((string)$_GET[$p]);
    }
}

$timeout = in_array($action, ['get_live_streams', 'get_vod_streams', 'get_series'], true) ? 90 : 25;
// Libera até 128 MB para filmes e séries (o padrão era só 2 MB)
$maxBytes = in_array($action, ['get_vod_streams', 'get_series'], true) ? (128 * 1024 * 1024) : 2097152;
// Failover automático: se o ativo cair, o reserva responde e vira o ativo
// (ver ibo_upstream_get_failover em common.php). No modo remote não há
// banco: o único candidato é o $settings (env), sem promoção.
$extraParams = [];
if ($extra !== '') parse_str(ltrim($extra, '&'), $extraParams);
$failoverPdo = ($mode === 'remote') ? null : ibo_pdo();
// ENFORCE da trava de telas (não só o toque): as consultas devolvem o
// catálogo — um aparelho acima do limite não pode VER os filmes. Antes
// isto aqui só renovava o last_seen_at e nunca bloqueava, então um
// aparelho bloqueado no login via a lista completa (get_vod_streams /
// get_series). $strictKey=true porque as actions usam o mesmo cliente
// HTTP do login (mesmo User-Agent), então a chave do aparelho BATE
// (ver common.php).
$enforce = ibo_device_session_enforce($failoverPdo, $user, true);
if (!$enforce['allowed']) {
    ibo_json_fail(403, $enforce['message']);
}
$res = ibo_upstream_get_failover($failoverPdo, $settings, '/player_api.php', array_merge(['action' => $action], is_array($extraParams) ? $extraParams : []), $timeout, $maxBytes, 'json');
if ($res['error']) {
    ibo_json_fail(502, 'panel-unavailable');
}
// Promoção aconteceu: as chamadas seguintes deste pedido (mapa de
// categorias, limpeza de URLs) usam o servidor que respondeu.
if (!empty($res['server']['url'])) {
    $settings['sigma_url'] = $res['server']['url'];
    $settings['sigma_username'] = $res['server']['username'];
    $settings['sigma_password'] = $res['server']['password'];
}

$data = json_decode($res['body'], true);
if ($data === null && trim($res['body']) !== '') {
    ibo_json_fail(502, 'panel-unavailable');
}
if (!is_array($data)) $data = [];

// Filtro adulto nas listas (mesma regra do site).
if ($action === 'get_live_streams') {
    $data = ibo_filter_adult_items($data, 'live', $settings);
} elseif ($action === 'get_vod_streams') {
    $data = ibo_filter_adult_items($data, 'vod', $settings);
} elseif ($action === 'get_series') {
    $data = ibo_filter_adult_items($data, 'series', $settings);
} elseif ($action === 'get_vod_info' || $action === 'get_series_info') {
    $info = $data['info'] ?? $data;
    $catId = isset($info['category_id']) ? (string)$info['category_id'] : null;
    $kind = $action === 'get_vod_info' ? 'vod' : 'series';
    $cats = ibo_category_map($settings, $kind);
    if ((!empty($info['is_adult'])) || ($catId !== null && isset($cats[$catId]) && ibo_is_adult_category($cats[$catId]))) {
        ibo_json_fail(403, 'Conteudo indisponivel para este plano.');
    }
}

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-cache');
echo json_encode(ibo_scrub_panel_urls($data, ibo_panel_hosts($settings)), JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
