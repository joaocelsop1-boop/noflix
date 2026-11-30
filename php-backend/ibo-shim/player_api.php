<?php
/**
 * IBO shim — player_api.php (protocolo Xtream).
 *
 * O app chama: player_api.php?username=<e-mail>&password=<senha>&action=...
 * 1) valida e-mail/senha do CinePlus + plano ativo (401 se inválido/vencido);
 * 2) repassa a chamada ao painel Xtream com as credenciais DO SERVIDOR;
 * 3) devolve o JSON do painel (com o filtro adulto aplicado nas listas).
 *
 * Actions liberadas: só as que o app Ibo Player 3.8 Tmdb usa (vistas no
 * dex). Qualquer outra action cai em 400 — fail closed.
 *
 * TV ao vivo: BLOQUEADA (CinePlus só tem filmes e séries). As actions de
 * ao vivo (get_live_categories, get_live_streams, get_short_epg,
 * get_simple_data_table) respondem vazio SEM chamar o painel — a seção
 * de TV ao vivo do app fica vazia.
 */
require_once __DIR__ . '/common.php';

$ALLOWED_ACTIONS = [
    'get_live_streams', 'get_vod_streams', 'get_series',
    'get_live_categories', 'get_vod_categories', 'get_series_categories',
    'get_series_info', 'get_vod_info', 'get_short_epg', 'get_simple_data_table',
];
// Params extras que o Xtream aceita nestas actions (o resto é descartado).
$ALLOWED_PARAMS = ['category_id', 'series_id', 'vod_id', 'stream_id'];

$username = $_GET['username'] ?? '';
$password = $_GET['password'] ?? '';
$action = $_GET['action'] ?? '';

if (!in_array($action, $ALLOWED_ACTIONS, true)) {
    ibo_json_fail(400, 'action-invalida');
}

$user = ibo_auth($username, $password);
if (!$user) {
    ibo_json_fail(401, 'E-mail ou senha inválidos, ou plano vencido.');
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

$extra = '';
foreach ($ALLOWED_PARAMS as $p) {
    if (isset($_GET[$p]) && $_GET[$p] !== '') {
        $extra .= '&' . $p . '=' . urlencode((string)$_GET[$p]);
    }
}

$timeout = in_array($action, ['get_live_streams', 'get_vod_streams', 'get_series'], true) ? 60 : 20;
$res = ibo_upstream_get(ibo_sigma_url($settings, $action, $extra), $timeout);
if ($res['error']) {
    ibo_json_fail(502, 'panel-unavailable');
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
echo json_encode($data);
