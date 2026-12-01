<?php
/**
 * CinePlus - API Bridge para o Painel Sigma (Xtream Codes API)
 * CORRIGIDO:
 * - sem CORS aberto
 * - catálogo exige login; test_connection exige admin
 * - a ação que devolvia a URL direta foi REMOVIDA (o player usa stream.php, que nunca expõe a senha do painel)
 * - test_connection exige admin e usa os valores digitados no formulário
 *   (POST) quando presentes — a URL testada é a digitada, não só a salva
 * - cache em arquivo cache/ (TTL 3600s) nas listas grandes; se o painel falhar,
 *   devolve o cache antigo, senão array vazio (nunca erro fatal)
 * - stale-while-revalidate: cache velho (até 24h) é servido NA HORA e a
 *   atualização roda em 2º plano (refresh_catalog) — o usuário nunca mais
 *   espera 30-60s pelo painel só porque o cache venceu
 * - create_order: pedido pendente + Pix pelo gateway selecionado no admin
 *   (Mercado Pago, LynxPix, Efí, Asaas) ou Pix fixo manual; o erro do
 *   gateway volta legível ({ok:false, error}) e o pedido falho é cancelado
 * - test_gateway: testa as credenciais do gateway (digitadas ou salvas)
 *   sem criar cobrança — o admin confere a chave antes de qualquer cliente
 * - rate / my_rating: avaliações "SUA NOTA" (1 a 5)
 * - save_pix_key: chave Pix do usuário (Indique e Ganhe)
 * - adult_unlock: libera conteúdo adulto na sessão com a senha da conta
 */
require_once __DIR__ . '/config.php';

header('Content-Type: application/json; charset=utf-8');

function api_error($msg, $code = 403) {
    http_response_code($code);
    // Mesmo formato das actions novas ({ok:false, error:"..."}): o front
    // extrai `error` como string — com boolean `true` o React não renderiza
    // nada e a tela ficava com a barra de erro vazia. Nenhum fluxo checa
    // `error === true` (verificado: admin.php, src/lib, middleware só usam
    // `error` como string ou `ok`).
    echo json_encode(['ok' => false, 'error' => $msg, 'message' => $msg]);
    exit;
}

function api_require_login() {
    // Sessão única (tudo20): current_user() já invalida a sessão quando
    // outro aparelho entrou depois — uma sessão encerrada não passa aqui.
    global $pdo;
    if (!current_user($pdo)) api_error('Login necessário.', 401);
}

function api_require_admin() {
    global $pdo;
    $u = current_user($pdo);
    if (!$u || ($u['role'] ?? '') !== 'admin') api_error('Acesso restrito ao administrador.', 403);
}

// ---------- helpers das actions NOFLIX (me / login / logout / plans / register) ----------
// Payload público do usuário: nunca inclui senha/hash nem dados internos.
function api_public_user($pdo, $user) {
    $planName = null;
    if (!empty($user['plan_id'])) {
        $stmt = $pdo->prepare("SELECT name FROM plans WHERE id = ? LIMIT 1");
        $stmt->execute([(int)$user['plan_id']]);
        $planName = $stmt->fetchColumn() ?: null;
    }
    return [
        'id' => (int)$user['id'],
        'name' => $user['name'],
        'email' => $user['email'],
        'plan_id' => $user['plan_id'] !== null ? (int)$user['plan_id'] : null,
        'plan_name' => $planName,
        'expires_at' => $user['expires_at'] ?? null,
        'status' => $user['status'] ?? null,
        // tudo51 (M3): o app esconde a aba Desenvolvedor quando role !== 'admin'.
        'role' => $user['role'] ?? 'client',
    ];
}

// Lê um campo POST aceitando form-urlencoded/multipart ($_POST) OU JSON
// (o front Next.js pode enviar fetch com JSON). Só usado pelas actions novas.
function api_post_field($key, $default = '') {
    if (isset($_POST[$key])) return $_POST[$key];
    static $json = null;
    if ($json === null) {
        $json = [];
        $raw = file_get_contents('php://input');
        if ($raw !== false && $raw !== '') {
            $decoded = json_decode($raw, true);
            if (is_array($decoded)) $json = $decoded;
        }
    }
    return $json[$key] ?? $default;
}

// Erro JSON no formato das actions novas ({ok:false, error:"..."}).
function api_auth_error($msg, $code = 400) {
    http_response_code($code);
    echo json_encode(['ok' => false, 'error' => $msg]);
}

$settings = get_settings($pdo);

$action = $_GET['action'] ?? ($_POST['action'] ?? '');

// Libera a trava da sessão ANTES das chamadas lentas ao painel: o PHP trava
// o arquivo da sessão enquanto a requisição roda, e sem isso as 6 chamadas do
// catálogo ficam numa fila, uma esperando a outra — é isso que deixa o site
// lento e o logout demorando. Depois daqui o $_SESSION continua legível, só
// não dá para gravar nele (adult_unlock reabre a sessão para gravar).
session_write_close();

// ---------- cache em arquivo ----------
define('CATALOG_CACHE_DIR', __DIR__ . '/cache');
define('CATALOG_CACHE_TTL', 3600);
// Velho (até 24h): ainda serve na hora, e a atualização roda em 2º plano.
// O catálogo do painel muda pouco (títulos novos entram de vez em quando) —
// servir a lista de ontem por alguns minutos é melhor que travar a tela
// por 30-60s esperando o painel gerar 20 mil filmes de novo.
define('CATALOG_CACHE_STALE_TTL', 86400);
define('CATALOG_REFRESH_LOCK', CATALOG_CACHE_DIR . '/refresh.lock');
define('CATALOG_REFRESH_LOCK_TTL', 600); // não dispara outro refresh por 10 min

function catalog_cache_get($key) {
    $file = CATALOG_CACHE_DIR . '/' . $key . '.json';
    if (!file_exists($file)) return null;
    $data = json_decode(@file_get_contents($file), true);
    if ($data === null) return null;
    return ['mtime' => filemtime($file), 'data' => $data];
}

function catalog_cache_put($key, $data) {
    if (!is_dir(CATALOG_CACHE_DIR)) {
        @mkdir(CATALOG_CACHE_DIR, 0777, true);
    }
    @file_put_contents(CATALOG_CACHE_DIR . '/' . $key . '.json', json_encode($data), LOCK_EX);
}

// Dispara a atualização do cache em 2º plano (fire-and-forget): o usuário
// já recebeu a resposta com o cache velho; este pedido só avisa o servidor
// para buscar as listas novas. Trava de 10 min evita disparar um refresh
// por lista velha quando a inicial pede filme+série+ao vivo de uma vez.
// O refresh roda no próprio servidor (127.0.0.1) com o cookie da sessão,
// para passar no login — e continua mesmo depois que este pedido desliga
// (ignore_user_abort no refresh_catalog).
function catalog_trigger_refresh() {
    $lock = CATALOG_REFRESH_LOCK;
    if (file_exists($lock) && (time() - filemtime($lock) < CATALOG_REFRESH_LOCK_TTL)) return;
    if (!is_dir(CATALOG_CACHE_DIR)) @mkdir(CATALOG_CACHE_DIR, 0777, true);
    @touch($lock);
    $ch = curl_init();
    curl_setopt($ch, CURLOPT_URL, 'http://127.0.0.1/api.php?action=refresh_catalog');
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_TIMEOUT_MS, 300);
    curl_setopt($ch, CURLOPT_CONNECTTIMEOUT_MS, 200);
    $cookie = $_SERVER['HTTP_COOKIE'] ?? '';
    if ($cookie !== '') curl_setopt($ch, CURLOPT_COOKIE, $cookie);
    curl_exec($ch);
    curl_close($ch);
}

// ---------- chamada ao painel ----------
function call_sigma($url, $timeout = 20) {
    $ch = curl_init();
    curl_setopt($ch, CURLOPT_URL, $url);
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_USERAGENT, 'CinePlus-WebPlayer/1.0');
    curl_setopt($ch, CURLOPT_TIMEOUT, $timeout);
    curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 10);
    curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, false);
    curl_setopt($ch, CURLOPT_SSL_VERIFYHOST, false);
    $response = curl_exec($ch);
    $error = curl_error($ch);
    $httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    if ($error || $response === false) {
        return ['error' => true, 'message' => $error ?: 'Falha na conexão com o painel'];
    }
    if ($httpCode >= 400) {
        return ['error' => true, 'message' => 'Painel respondeu HTTP ' . $httpCode];
    }
    $data = json_decode($response, true);
    if ($data === null && trim((string)$response) !== '') {
        return ['error' => true, 'message' => 'Resposta inválida do painel'];
    }
    return ['error' => false, 'code' => $httpCode, 'data' => ($data === null ? [] : $data)];
}

// ---------- chamada ao painel COM failover automático ----------
// Mesmo formato de retorno do call_sigma, mas tenta os servidores da
// tabela panel_servers em ordem (ativo primeiro) e PROMOVE o reserva se
// ele for o primeiro a responder (ver panel_request_with_failover em
// config.php). $settings é passado por referência: se houver promoção, ele
// passa a refletir o servidor novo (url/usuário/senha) — sem isso o
// scrub_panel_urls() do chamador usaria os hosts do servidor antigo e
// deixaria URLs do reserva sem limpar. O test_connection NÃO usa esta
// função: ele testa uma URL digitada pelo admin, não a lista de servidores.
function call_sigma_failover($pdo, &$settings, $action, $extra = '', $timeout = 20) {
    $params = ['action' => $action];
    if ($extra !== '') {
        parse_str(ltrim($extra, '&'), $extraParams);
        if (is_array($extraParams)) $params = array_merge($params, $extraParams);
    }
    $res = panel_request_with_failover($pdo, '/player_api.php', $params, $timeout, 'json');
    if ($res['error']) {
        return ['error' => true, 'message' => $res['message']];
    }
    // Promoção aconteceu: o $settings do chamador passa a ser o servidor
    // que respondeu (o próximo get_settings() já leria do banco, mas as
    // funções deste pedido — scrub_panel_urls, panel_hosts — usam este array).
    if (!empty($res['server']['url']) && normalize_panel_url($res['server']['url']) !== normalize_panel_url($settings['sigma_url'] ?? '')) {
        $settings['sigma_url'] = $res['server']['url'];
        $settings['sigma_username'] = $res['server']['username'];
        $settings['sigma_password'] = $res['server']['password'];
    }
    $data = json_decode($res['body'], true);
    if ($data === null && trim((string)$res['body']) !== '') {
        return ['error' => true, 'message' => 'Resposta inválida do painel'];
    }
    return ['error' => false, 'code' => $res['code'], 'data' => ($data === null ? [] : $data)];
}

function sigma_url($settings, $action, $extra = '') {
    // panel_base_url: usa o proxy (se configurado) ou a URL do painel
    // normalizada. O proxy preserva o caminho, então o /player_api.php
    // chega ao painel mesmo quando a Oracle é bloqueada por IP.
    // &panel=<url do admin>: diz ao proxy QUAL painel usar — trocou a
    // "URL do Servidor" no admin, o proxy passa a usar a nova sem precisar
    // editar o proxy-painel.php. O proxy remove o parâmetro antes de
    // encaminhar ao painel.
    $base = panel_base_url($settings);
    $panelParam = '';
    if (!empty($settings['panel_proxy'])) {
        $panelParam = '&panel=' . urlencode(normalize_panel_url($settings['sigma_url'] ?? ''));
    }
    return $base . '/player_api.php?username=' . urlencode($settings['sigma_username']) . '&password=' . urlencode($settings['sigma_password']) . '&action=' . $action . $extra . $panelParam;
}

// ---------- limpeza de URLs do painel nas respostas ----------
// O painel Xtream às vezes devolve `direct_source` (URL completa do stream,
// com o host de stream e a credencial DO SERVIDOR) em get_vod_info /
// get_series_info — e URLs de capa hospedadas no próprio painel. Se isso
// chegasse ao navegador, o cliente via o fornecedor e a credencial.
// Remove `direct_source` em qualquer profundidade e qualquer URL cujo host
// seja o do painel/proxy e cujo caminho seja de stream (/live/|/movie/|/series/).
function panel_hosts($settings) {
    $hosts = [];
    foreach ([panel_base_url($settings), normalize_panel_url($settings['sigma_url'] ?? '')] as $u) {
        $h = parse_url((string)$u, PHP_URL_HOST);
        if (is_string($h) && $h !== '') $hosts[] = strtolower($h);
    }
    return array_values(array_unique($hosts));
}
function scrub_panel_urls($data, $hosts) {
    if (!is_array($data)) return $data;
    $hosts = array_map('strtolower', (array)$hosts);
    foreach ($data as $k => $v) {
        if ($k === 'direct_source') { unset($data[$k]); continue; }
        if (is_array($v)) { $data[$k] = scrub_panel_urls($v, $hosts); continue; }
        if (is_string($v) && $hosts !== [] && preg_match('#^https?://#i', $v)) {
            $h = parse_url($v, PHP_URL_HOST);
            if ($h !== null && in_array(strtolower((string)$h), $hosts, true)) {
                $path = parse_url($v, PHP_URL_PATH) ?? '';
                if (preg_match('#/(live|movie|series)/#i', $path)) unset($data[$k]);
            }
        }
    }
    return $data;
}

// ---------- filtro de conteúdo adulto ----------
function is_adult_category($name) {
    return (bool) preg_match('/adult|xxx|porn|erotic|\+?18|rated\s*x/i', (string)$name);
}

function adult_allowed() {
    // perfil kids nunca vê adulto; adulto só com senha confirmada na sessão
    if (!empty($_SESSION['profile_kids'])) return false;
    return !empty($_SESSION['adult_ok']);
}

function category_map($settings, $kind) {
    // $kind: live | vod | series — retorna [category_id => category_name]
    $action = $kind === 'live' ? 'get_live_categories' : ($kind === 'vod' ? 'get_vod_categories' : 'get_series_categories');
    $list = catalog_list($settings, $action, '', 'cat_' . $kind);
    $map = [];
    foreach ((array)$list as $c) {
        if (isset($c['category_id'])) $map[(string)$c['category_id']] = (string)($c['category_name'] ?? '');
    }
    return $map;
}

function filter_adult_items($items, $kind, $settings, $forceHide = false) {
    if (!$forceHide && adult_allowed()) return array_values((array)$items);
    $cats = category_map($settings, $kind);
    $out = [];
    foreach ((array)$items as $it) {
        if (!empty($it['is_adult'])) continue;
        $catId = isset($it['category_id']) ? (string)$it['category_id'] : null;
        if ($catId !== null && isset($cats[$catId]) && is_adult_category($cats[$catId])) continue;
        $out[] = $it;
    }
    return $out;
}

function filter_adult_categories($cats, $forceHide = false) {
    if (!$forceHide && adult_allowed()) return array_values((array)$cats);
    $out = [];
    foreach ((array)$cats as $c) {
        if (is_adult_category($c['category_name'] ?? '')) continue;
        $out[] = $c;
    }
    return $out;
}

// ---------- lista com cache ----------
function catalog_list($settings, $action, $extra, $cacheKey) {
    global $pdo; // o failover precisa do PDO (a lista de servidores vem do banco)
    $cached = catalog_cache_get($cacheKey);
    if ($cached && (time() - $cached['mtime'] < CATALOG_CACHE_TTL)) {
        return $cached['data'];
    }
    // Cache VELHO (até 24h): serve na hora e atualiza em 2º plano. Antes,
    // cache vencido = esperar o painel gerar 20 mil filmes (30-60s) com a
    // tela travada — era isso que deixava cada abertura lenta.
    if ($cached && (time() - $cached['mtime'] < CATALOG_CACHE_STALE_TTL)) {
        catalog_trigger_refresh();
        return $cached['data'];
    }
    // Listas do catalogo sao grandes (20 mil filmes) e o painel via proxy pode
    // levar mais que os 20 s padrao para gerar+enviar — 60 s aqui, senao o
    // catalogo frio nunca popula o cache e os filmes somem. Com failover:
    // se o ativo cair, o reserva responde e vira o ativo.
    $res = call_sigma_failover($pdo, $settings, $action, $extra, 60);
    if ($res['error']) {
        // painel falhou: devolve o cache antigo se existir, senão vazio
        if ($cached) return $cached['data'];
        return [];
    }
    $data = is_array($res['data']) ? $res['data'] : [];
    // Não grava cache vazio: um retorno vazio seria servido por 1h e o
    // catálogo pareceria incompleto. Sem cache, a próxima carga tenta de novo.
    if (!empty($data)) {
        catalog_cache_put($cacheKey, $data);
    }
    return $data;
}

// ---------- tudo52: catálogo em cache no MySQL ----------
// O cache em arquivo some no rebuild e o painel leva 30-60s para gerar
// 41 mil filmes — o snapshot no MySQL (tabelas criadas por
// ensure_catalog_schema em config.php) sobrevive ao deploy e serve a
// navegação sem chamar o painel. O STREAM continua ao vivo (só o
// catálogo é cacheado); get_vod_info/get_series_info e /api/stream não
// passam por aqui.

function catalog_meta_get($pdo, $key) {
    try {
        $stmt = $pdo->prepare("SELECT meta_value FROM catalog_meta WHERE meta_key = ? LIMIT 1");
        $stmt->execute([(string)$key]);
        $v = $stmt->fetchColumn();
        return $v === false ? null : $v;
    } catch (Throwable $e) {
        return null;
    }
}

function catalog_meta_set($pdo, $key, $value) {
    try {
        $pdo->prepare("INSERT INTO catalog_meta (meta_key, meta_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE meta_value = VALUES(meta_value)")->execute([(string)$key, $value === null ? null : (string)$value]);
    } catch (Throwable $e) {
        error_log('catalog_meta_set: ' . $e->getMessage());
    }
}

/** Primeiro ano de 4 dígitos num campo do painel (year, releaseDate...). */
function catalog_parse_year($value) {
    if ($value === null || $value === '') return null;
    if (is_numeric($value)) {
        $y = (int)$value;
        return ($y >= 1900 && $y <= 2100) ? $y : null;
    }
    if (preg_match('/(\d{4})/', (string)$value, $m)) {
        $y = (int)$m[1];
        return ($y >= 1900 && $y <= 2100) ? $y : null;
    }
    return null;
}

/** Ano embutido no NOME ("Filme (2024)", "Filme · 2024", "Filme.2024").
 * Mesma regra segura do cleanTitle do Next: só ano em parênteses no fim
 * ou com "·"/"." antes — ano solto ("Blade Runner 2049") NÃO é ano.
 * tudo53 (K3): o snapshot guardava year=NULL quando o painel não manda
 * year/releaseDate, e só o Next re-derivava do nome; com o ano gravado
 * no sync, o snapshot já nasce certo para todo consumidor. */
function catalog_year_from_name($name) {
    $s = trim((string)$name);
    if ($s === '') return null;
    if (preg_match('/\(\s*(\d{4})\s*\)\s*$/', $s, $m)) {
        $y = (int)$m[1];
        if ($y >= 1900 && $y <= 2100) return $y;
    }
    if (preg_match('/[·.]\s*(\d{4})\s*$/', $s, $m)) {
        $y = (int)$m[1];
        if ($y >= 1900 && $y <= 2100) return $y;
    }
    return null;
}

/** Normaliza um item cru do painel para a linha do catalog_items.
 * Devolve null quando não dá para identificar o título (sem id/nome).
 * A nota segue a mesma regra do Next (rating_5based x2, senão rating);
 * NULL = o painel não informou (diferente de 0 — o front distingue
 * "sem nota" de "nota zero"). O ano do fim do nome ("Filme (2024)")
 * é o 3º fallback (tudo53), depois de year e releaseDate. */
function catalog_normalize_item($raw, $kind, $catMap, $sortOrder) {
    if (!is_array($raw)) return null;
    $id = isset($raw['stream_id']) ? (int)$raw['stream_id'] : (isset($raw['series_id']) ? (int)$raw['series_id'] : 0);
    $name = trim((string)($raw['name'] ?? ''));
    if ($id <= 0 || $name === '') return null;
    $rating = null;
    $five = isset($raw['rating_5based']) ? (float)$raw['rating_5based'] : 0;
    if ($five > 0) {
        $rating = round(min(10, max(0, $five * 2)), 1);
    } elseif (isset($raw['rating']) && (float)$raw['rating'] > 0) {
        $rating = round(min(10, max(0, (float)$raw['rating'])), 1);
    }
    $year = catalog_parse_year($raw['year'] ?? null);
    if ($year === null) $year = catalog_parse_year($raw['releaseDate'] ?? $raw['first_air_date'] ?? null);
    if ($year === null) $year = catalog_year_from_name($name);
    $catId = isset($raw['category_id']) ? (string)$raw['category_id'] : null;
    $clean = mb_strtolower($name, 'UTF-8');
    $trans = @iconv('UTF-8', 'ASCII//TRANSLIT//IGNORE', $clean);
    if (is_string($trans) && $trans !== '') $clean = $trans;
    return [
        'kind' => $kind,
        'panel_id' => $id,
        'name' => mb_substr($name, 0, 500),
        'clean_name' => mb_substr($clean, 0, 500),
        'year' => $year,
        'rating' => $rating,
        'poster' => isset($raw['cover']) && $raw['cover'] !== '' ? (string)$raw['cover'] : (isset($raw['stream_icon']) && $raw['stream_icon'] !== '' ? (string)$raw['stream_icon'] : null),
        'backdrop' => isset($raw['backdrop_path']) && $raw['backdrop_path'] !== '' ? (string)$raw['backdrop_path'] : (isset($raw['backdrop']) && $raw['backdrop'] !== '' ? (string)$raw['backdrop'] : null),
        'plot' => isset($raw['plot']) && $raw['plot'] !== '' ? (string)$raw['plot'] : null,
        'category_id' => $catId,
        'category_name' => ($catId !== null && isset($catMap[$catId])) ? (string)$catMap[$catId] : null,
        'ext' => isset($raw['container_extension']) ? mb_substr((string)$raw['container_extension'], 0, 10) : null,
        'sort_order' => (int)$sortOrder,
    ];
}

/** Grava (INSERT ... ON DUPLICATE KEY UPDATE) uma aba inteira no
 * catalog_items, em lotes de 200. updated_at=NOW() em toda linha tocada
 * — é o que permite ao sync apagar só o que sumiu do painel. Devolve o
 * nº de linhas tocadas (0 = lista vazia ou erro — o chamador NÃO apaga
 * nada nesse caso). */
function catalog_upsert_items($pdo, $kind, $items, $catMap) {
    ensure_catalog_schema($pdo);
    $rows = [];
    $order = 0;
    foreach ((array)$items as $raw) {
        $norm = catalog_normalize_item($raw, $kind, $catMap, $order++);
        if ($norm !== null) $rows[] = $norm;
    }
    if (empty($rows)) return 0;
    $cols = ['kind', 'panel_id', 'name', 'clean_name', 'year', 'rating', 'poster', 'backdrop', 'plot', 'category_id', 'category_name', 'ext', 'sort_order'];
    $touched = 0;
    try {
        foreach (array_chunk($rows, 200) as $chunk) {
            $placeholders = [];
            $params = [];
            foreach ($chunk as $r) {
                $placeholders[] = '(' . implode(',', array_fill(0, count($cols), '?')) . ')';
                foreach ($cols as $c) $params[] = $r[$c];
            }
            $updates = [];
            foreach ($cols as $c) {
                if ($c === 'kind' || $c === 'panel_id') continue;
                // category_name vem de OUTRA busca (categorias) que pode
                // falhar sozinha: sem COALESCE, uma falha transitória
                // dela apagaria o nome gravado de todos os itens.
                if ($c === 'category_name') {
                    $updates[] = 'category_name = COALESCE(VALUES(category_name), category_name)';
                    continue;
                }
                $updates[] = $c . ' = VALUES(' . $c . ')';
            }
            $updates[] = 'updated_at = NOW()';
            // updated_at é NOW() direto no SQL (um por linha), não
            // parâmetro — os '?' são só as 13 colunas normalizadas.
            $placeholders = array_map(
                function ($p) { return str_replace(')', ', NOW())', $p); },
                $placeholders,
            );
            $sql = 'INSERT INTO catalog_items (' . implode(',', $cols) . ', updated_at) VALUES ' . implode(',', $placeholders) . ' ON DUPLICATE KEY UPDATE ' . implode(',', $updates);
            $stmt = $pdo->prepare($sql);
            $stmt->execute($params);
            $touched += $stmt->rowCount();
        }
    } catch (Throwable $e) {
        error_log('catalog_upsert_items: ' . $e->getMessage());
    }
    return $touched;
}

/** Lê o snapshot de uma aba do MySQL, no MESMO formato cru do painel
 * (stream_id/series_id, name, cover/stream_icon, rating, year,
 * category_id, plot...) — o mapper do Next não precisa saber de onde
 * veio. Ordem do painel preservada (sort_order). Devolve
 * ['items' => [...], 'total' => N] ou null quando a aba está vazia. */
function catalog_snapshot_items($pdo, $kind) {
    ensure_catalog_schema($pdo);
    try {
        $stmt = $pdo->prepare("SELECT panel_id, name, year, rating, poster, backdrop, plot, category_id, category_name, ext FROM catalog_items WHERE kind = ? ORDER BY sort_order ASC, panel_id ASC");
        $stmt->execute([$kind]);
        $rows = $stmt->fetchAll();
        if (empty($rows)) return null;
        $items = [];
        foreach ($rows as $r) {
            $id = (int)$r['panel_id'];
            $items[] = [
                'stream_id' => $id,
                'series_id' => $id,
                'name' => $r['name'],
                'cover' => $r['poster'],
                'stream_icon' => $r['poster'],
                'backdrop_path' => $r['backdrop'],
                'backdrop' => $r['backdrop'],
                'rating' => $r['rating'] !== null ? (float)$r['rating'] : null,
                'year' => $r['year'] !== null ? (int)$r['year'] : null,
                'category_id' => $r['category_id'],
                'category_name' => $r['category_name'],
                'plot' => $r['plot'],
                'container_extension' => $r['ext'],
            ];
        }
        return ['items' => $items, 'total' => count($items)];
    } catch (Throwable $e) {
        error_log('catalog_snapshot_items: ' . $e->getMessage());
        return null;
    }
}

/** Categorias de uma aba guardadas no sync (JSON, na ordem do painel).
 * Devolve [{category_id, category_name}] ou null quando não há. */
function catalog_snapshot_categories($pdo, $kind) {
    $raw = catalog_meta_get($pdo, $kind === 'movie' ? 'cat_movie' : 'cat_series');
    if ($raw === null || $raw === '') return null;
    $list = json_decode($raw, true);
    if (!is_array($list) || empty($list)) return null;
    $out = [];
    foreach ($list as $c) {
        if (isset($c['category_id']) && isset($c['category_name'])) {
            $out[] = ['category_id' => (string)$c['category_id'], 'category_name' => (string)$c['category_name']];
        }
    }
    return empty($out) ? null : $out;
}

// ---------- Mercado Pago: criar pagamento Pix ----------
function mp_create_pix($token, $amount, $email, $description, $externalRef) {
    $ch = curl_init();
    curl_setopt($ch, CURLOPT_URL, 'https://api.mercadopago.com/v1/payments');
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_POST, true);
    curl_setopt($ch, CURLOPT_TIMEOUT, 30);
    curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 10);
    curl_setopt($ch, CURLOPT_HTTPHEADER, [
        'Authorization: Bearer ' . $token,
        'Content-Type: application/json',
        'X-Idempotency-Key: ' . $externalRef
    ]);
    curl_setopt($ch, CURLOPT_POSTFIELDS, json_encode([
        'transaction_amount' => (float)$amount,
        'description' => $description,
        'payment_method_id' => 'pix',
        'payer' => ['email' => $email],
        'external_reference' => $externalRef
    ]));
    $resp = curl_exec($ch);
    $code = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $err = curl_error($ch);
    curl_close($ch);
    if ($err || $resp === false) {
        return ['error' => true, 'message' => 'Falha ao falar com o Mercado Pago.'];
    }
    $data = json_decode($resp, true);
    if ($code >= 400 || empty($data['point_of_interaction']['transaction_data']['qr_code'])) {
        $msg = $data['message'] ?? ('Mercado Pago respondeu HTTP ' . $code);
        return ['error' => true, 'message' => 'Mercado Pago: ' . $msg];
    }
    // tudo42: devolve também o id do pagamento (charge_id) — a confirmação
    // automática precisa dele para consultar o status depois.
    $tx = $data['point_of_interaction']['transaction_data'];
    $tx['charge_id'] = (string)($data['id'] ?? '');
    return ['error' => false, 'data' => $tx];
}

// ---------- HTTP genérico p/ gateways (LynxPix / Efí / Asaas) ----------
function gw_http($url, $method, $headers, $body = null, $certPath = '', $certPass = '') {
    $ch = curl_init();
    curl_setopt($ch, CURLOPT_URL, $url);
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_TIMEOUT, 30);
    curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 10);
    curl_setopt($ch, CURLOPT_CUSTOMREQUEST, $method);
    curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);
    if ($body !== null) curl_setopt($ch, CURLOPT_POSTFIELDS, is_string($body) ? $body : json_encode($body, JSON_UNESCAPED_UNICODE));
    if ($certPath !== '') {
        // Efí (produção) exige mTLS com o certificado da conta. O .p12
        // enviado no admin é convertido para PEM no upload (o cURL não
        // lê .p12 de forma confiável); caminho manual .p12 continua
        // aceito e usa o tipo P12. A senha vem do admin (aba Pagamentos)
        // — antes era fixa '' e o mTLS falhava quando o .p12 tinha senha.
        curl_setopt($ch, CURLOPT_SSLCERT, $certPath);
        curl_setopt($ch, CURLOPT_SSLCERTTYPE, strtolower(substr($certPath, -4)) === '.p12' ? 'P12' : 'PEM');
        curl_setopt($ch, CURLOPT_SSLCERTPASSWD, $certPass);
    }
    $resp = curl_exec($ch);
    $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $err = curl_error($ch);
    curl_close($ch);
    if ($err || $resp === false) return ['error' => true, 'code' => 0, 'message' => 'Sem resposta do gateway.'];
    $data = json_decode($resp, true);
    return ['error' => false, 'code' => $code, 'data' => is_array($data) ? $data : []];
}

// ---------- LynxPix: criar cobrança Pix ----------
// API https://lynxpix.cc/api/v1 — Bearer <api_key>.
// POST /pixQrCode/create {amountCents, description, expiresIn, metadata}
// → {id, brCode, brCodeBase64, status, expiresAt}
function lynx_create_pix($apiKey, $amount, $description, $metadata) {
    if (trim($apiKey) === '') return ['error' => true, 'message' => 'LynxPix: chave de API não configurada no admin (aba Pagamentos).'];
    $r = gw_http('https://lynxpix.cc/api/v1/pixQrCode/create', 'POST', [
        'Authorization: Bearer ' . trim($apiKey),
        'Content-Type: application/json',
        'Accept: application/json',
    ], ['amountCents' => (int)round($amount * 100), 'description' => mb_substr($description, 0, 140), 'expiresIn' => 3600, 'metadata' => $metadata]);
    if ($r['error']) return ['error' => true, 'message' => 'LynxPix: ' . $r['message']];
    if ($r['code'] === 401) return ['error' => true, 'message' => 'LynxPix: chave de API inválida ou revogada.'];
    if ($r['code'] < 200 || $r['code'] >= 300) {
        $d = $r['data'];
        $m = (string)(($d['error']['message'] ?? $d['error'] ?? $d['message'] ?? ''));
        return ['error' => true, 'message' => 'LynxPix recusou (HTTP ' . $r['code'] . ')' . ($m !== '' ? ': ' . mb_substr($m, 0, 120) : '.')];
    }
    $d = $r['data']['data'] ?? $r['data'];
    if (empty($d['id']) || empty($d['brCode'])) return ['error' => true, 'message' => 'LynxPix não devolveu o QR Code.'];
    $img = (string)($d['brCodeBase64'] ?? '');
    if ($img !== '' && strpos($img, 'data:') !== 0) $img = 'data:image/png;base64,' . $img;
    return ['error' => false, 'data' => ['qr_code' => (string)$d['brCode'], 'qr_code_base64' => $img, 'charge_id' => (string)$d['id']]];
}

// ---------- Efí (ex-Gerencianet): cobrança Pix ----------
// Base da API Pix da Efí (doc dev.efipay.com.br): produção
// pix.api.efipay.com.br, sandbox pix-h.api.efipay.com.br. O host antigo
// api.efipay.com.br NÃO serve a API Pix — as chamadas falhavam.
// OAuth client_id:client_secret → access_token; POST /v2/cob {calendario,
// valor, chave (a chave Pix da conta Efí), solicitacaoPagador}; depois
// GET /v2/loc/{id}/qrcode → {qrcode, imagemQrcode}. O certificado (PEM
// convertido do .p12 no upload) é obrigatório em TODAS as chamadas,
// inclusive no /oauth/token.
function efi_base($settings) {
    return !empty($settings['efi_sandbox']) ? 'https://pix-h.api.efipay.com.br' : 'https://pix.api.efipay.com.br';
}

// [caminho do certificado, senha] para o mTLS (gw_http).
function efi_cert_args($settings) {
    return [trim($settings['efi_cert_path'] ?? ''), trim($settings['efi_cert_password'] ?? '')];
}

function efi_create_pix($settings, $amount, $description) {
    $cid = trim($settings['efi_client_id'] ?? '');
    $csec = trim($settings['efi_client_secret'] ?? '');
    if ($cid === '' || $csec === '') return ['error' => true, 'message' => 'Efí: client_id ou client_secret não configurados no admin (aba Pagamentos).'];
    $pixKey = trim($settings['pix_key'] ?? '');
    if ($pixKey === '') return ['error' => true, 'message' => 'Efí: preencha "Sua chave Pix" no admin — é a chave recebedora da conta Efí.'];
    [$cert, $certPass] = efi_cert_args($settings);
    $base = efi_base($settings);
    $tok = gw_http($base . '/oauth/token', 'POST', [
        'Authorization: Basic ' . base64_encode($cid . ':' . $csec),
        'Content-Type: application/json',
    ], ['grant_type' => 'client_credentials'], $cert, $certPass);
    if ($tok['error'] || $tok['code'] >= 400 || empty($tok['data']['access_token'])) {
        $hint = $cert === '' ? ' Em produção a Efí exige o certificado — envie o .p12 no admin (aba Pagamentos, seção Efí).' : ' Confira o certificado e as credenciais (a senha do .p12 está certa?).';
        return ['error' => true, 'message' => 'Efí: falha ao autenticar (HTTP ' . $tok['code'] . ').' . $hint];
    }
    $at = $tok['data']['access_token'];
    // Descrição OPCIONAL (pedido do dono): o campo "Descrição da
    // cobrança Pix" no admin pode ficar vazio — nesse caso o
    // solicitacaoPagador NÃO é enviado (a cobrança vai sem descrição: o
    // pagador vê só o nome do recebedor e o valor). Se preenchido, envia
    // o valor do campo (sugestão: "Taxa de seguro"). O texto NUNCA pode
    // dizer que é IPTV, filme, série, streaming nem CinePlus. O
    // $description que o checkout passa ("CinePlus - Plano ...") é
    // descartado aqui de propósito — ele nunca chega na Efí.
    $descNeutral = trim($settings['efi_pix_description'] ?? '');
    $cobBody = [
        'calendario' => ['expiracao' => 3600],
        'valor' => ['original' => number_format((float)$amount, 2, '.', '')],
        'chave' => $pixKey,
    ];
    if ($descNeutral !== '') $cobBody['solicitacaoPagador'] = mb_substr($descNeutral, 0, 140);
    $cob = gw_http($base . '/v2/cob', 'POST', [
        'Authorization: Bearer ' . $at,
        'Content-Type: application/json',
    ], $cobBody, $cert, $certPass);
    if ($cob['error'] || $cob['code'] >= 400 || empty($cob['data']['loc']['id'])) {
        $d = $cob['data'];
        $m = (string)(($d['mensagem'] ?? $d['message'] ?? ''));
        return ['error' => true, 'message' => 'Efí: não foi possível criar a cobrança (HTTP ' . $cob['code'] . ')' . ($m !== '' ? ': ' . mb_substr($m, 0, 120) : '.')];
    }
    $locId = (int)$cob['data']['loc']['id'];
    $qr = gw_http($base . '/v2/loc/' . $locId . '/qrcode', 'GET', [
        'Authorization: Bearer ' . $at,
        'Content-Type: application/json',
    ], null, $cert, $certPass);
    if ($qr['error'] || $qr['code'] >= 400 || empty($qr['data']['qrcode'])) {
        return ['error' => true, 'message' => 'Efí: cobrança criada, mas o QR Code não voltou. Tente de novo.'];
    }
    $img = (string)($qr['data']['imagemQrcode'] ?? '');
    if ($img !== '' && strpos($img, 'data:') !== 0) $img = 'data:image/png;base64,' . $img;
    return ['error' => false, 'data' => [
        'qr_code' => (string)$qr['data']['qrcode'],
        'qr_code_base64' => $img,
        'charge_id' => (string)($cob['data']['txid'] ?? ''),
    ]];
}

// ---------- Asaas: cobrança Pix ----------
// API por token (header access_token). Precisa de um customer: busca por
// e-mail e cria se não existir. POST /v3/payments {customer, billingType
// PIX, value, dueDate, description, externalReference}; depois
// GET /v3/payments/{id}/pixQrCode → {payload, encodedImage}.
function asaas_create_pix($apiKey, $sandbox, $amount, $email, $name, $description, $externalRef) {
    if (trim($apiKey) === '') return ['error' => true, 'message' => 'Asaas: chave de API não configurada no admin (aba Pagamentos).'];
    $base = $sandbox ? 'https://api-sandbox.asaas.com' : 'https://api.asaas.com';
    $h = ['access_token: ' . trim($apiKey), 'Content-Type: application/json'];
    $fail = function ($r, $what) {
        $d = $r['data'];
        $errs = $d['errors'] ?? [];
        $m = '';
        if (is_array($errs) && !empty($errs[0]['description'])) $m = (string)$errs[0]['description'];
        elseif (!empty($d['message'])) $m = (string)$d['message'];
        return ['error' => true, 'message' => 'Asaas: ' . $what . ' (HTTP ' . $r['code'] . ')' . ($m !== '' ? ': ' . mb_substr($m, 0, 140) : '.')];
    };
    $found = gw_http($base . '/v3/customers?email=' . urlencode($email), 'GET', $h);
    if ($found['error'] || $found['code'] >= 400) return $fail($found, 'não foi possível buscar o cliente');
    $cusId = $found['data']['data'][0]['id'] ?? null;
    if (!$cusId) {
        $created = gw_http($base . '/v3/customers', 'POST', $h, ['name' => $name !== '' ? $name : $email, 'email' => $email]);
        if ($created['error'] || $created['code'] >= 400 || empty($created['data']['id'])) return $fail($created, 'não foi possível criar o cliente');
        $cusId = $created['data']['id'];
    }
    $pay = gw_http($base . '/v3/payments', 'POST', $h, [
        'customer' => $cusId,
        'billingType' => 'PIX',
        'value' => (float)$amount,
        'dueDate' => date('Y-m-d', strtotime('+1 day')),
        'description' => mb_substr($description, 0, 140),
        'externalReference' => $externalRef,
    ]);
    if ($pay['error'] || $pay['code'] >= 400 || empty($pay['data']['id'])) return $fail($pay, 'não foi possível criar a cobrança');
    $qr = gw_http($base . '/v3/payments/' . rawurlencode((string)$pay['data']['id']) . '/pixQrCode', 'GET', $h);
    if ($qr['error'] || $qr['code'] >= 400 || empty($qr['data']['payload'])) return $fail($qr, 'cobrança criada, mas o QR Code não voltou');
    $img = (string)($qr['data']['encodedImage'] ?? '');
    if ($img !== '' && strpos($img, 'data:') !== 0) $img = 'data:image/png;base64,' . $img;
    return ['error' => false, 'data' => [
        'qr_code' => (string)$qr['data']['payload'],
        'qr_code_base64' => $img,
        'charge_id' => (string)$pay['data']['id'],
    ]];
}

// ---------- NuPay (Nubank): pagamento no app ----------
// API NuPay for Business (SpinPay): base sandbox
// https://sandbox-api.spinpay.com.br, produção https://api.spinpay.com.br.
// Auth: X-Merchant-Key + X-Merchant-Token. POST /v1/checkouts/payments
// cria o pagamento (status WAITING_PAYMENT_METHOD) e devolve paymentUrl
// (link p/ o cliente autorizar no app Nubank) + pspReferenceId.
// O cliente paga no app; a confirmação é por consulta de status
// (GET /v1/checkouts/payments/{pspReferenceId}/status → COMPLETED).
// O shopper EXIGE CPF (document) — o checkout pede o CPF quando o
// gateway é NuPay. amount.value é em REAIS (decimal), não centavos.
function nupay_create_payment($settings, $amount, $user, $document, $description, $extRef) {
    $key = trim($settings['nupay_merchant_key'] ?? '');
    $tok = trim($settings['nupay_merchant_token'] ?? '');
    if ($key === '' || $tok === '') return ['error' => true, 'message' => 'NuPay: Merchant Key ou Merchant Token não configurados no admin (aba Pagamentos).'];
    $cpf = preg_replace('/\D+/', '', (string)$document);
    if (strlen($cpf) !== 11) return ['error' => true, 'message' => 'NuPay: informe um CPF válido (11 dígitos) para pagar.'];
    $base = !empty($settings['nupay_sandbox']) ? 'https://sandbox-api.spinpay.com.br' : 'https://api.spinpay.com.br';
    $name = trim((string)($user['name'] ?? ''));
    $parts = preg_split('/\s+/', $name, -1, PREG_SPLIT_NO_EMPTY);
    $first = $parts[0] ?? 'Cliente';
    $last = count($parts) > 1 ? implode(' ', array_slice($parts, 1)) : $first;
    $phone = preg_replace('/\D+/', '', (string)($user['whatsapp'] ?? ''));
    if (strlen($phone) > 11 && substr($phone, 0, 2) === '55') $phone = substr($phone, 2);
    $body = [
        'merchantOrderReference' => $extRef,
        'transactionId' => $extRef . '-' . bin2hex(random_bytes(4)),
        'referenceId' => $extRef . '-' . bin2hex(random_bytes(6)),
        'merchantName' => 'CinePlus',
        'storeName' => 'CinePlus',
        'amount' => ['value' => (float)$amount, 'currency' => 'BRL'],
        'delayToAutoCancel' => 30,
        'paymentMethod' => ['type' => 'nupay', 'authorizationType' => 'manually_authorized'],
        // Sem returnUrl/cancelUrl: o cliente volta pelo próprio app e a
        // tela de planos continua conferindo o status (polling). URLs
        // vazias seriam rejeitadas pela validação da NuPay.
        'shopper' => [
            'reference' => (string)($user['id'] ?? ''),
            'firstName' => mb_substr($first, 0, 60),
            'lastName' => mb_substr($last, 0, 60),
            'document' => $cpf,
            'documentType' => 'CPF',
            'email' => (string)($user['email'] ?? ''),
            'phone' => ['country' => '55', 'number' => $phone],
            'locale' => 'pt-BR',
        ],
        'items' => [[
            'id' => (string)$extRef,
            'description' => mb_substr($description, 0, 140),
            'value' => (float)$amount,
            'quantity' => 1,
            'discount' => 0,
            'taxAmount' => 0,
            'amountExcludingTax' => (float)$amount,
            'amountIncludingTax' => (float)$amount,
        ]],
    ];
    $r = gw_http($base . '/v1/checkouts/payments', 'POST', [
        'X-Merchant-Key: ' . $key,
        'X-Merchant-Token: ' . $tok,
        'Content-Type: application/json',
        'Accept: application/json',
    ], $body);
    if ($r['error']) return ['error' => true, 'message' => 'NuPay: ' . $r['message']];
    if ($r['code'] === 401) return ['error' => true, 'message' => 'NuPay: Merchant Key ou Token inválidos (ou do ambiente errado — sandbox x produção).'];
    if ($r['code'] < 200 || $r['code'] >= 300 || empty($r['data']['pspReferenceId'])) {
        $d = $r['data'];
        $m = (string)(($d['message'] ?? $d['error'] ?? ''));
        return ['error' => true, 'message' => 'NuPay recusou (HTTP ' . $r['code'] . ')' . ($m !== '' ? ': ' . mb_substr($m, 0, 140) : '.')];
    }
    return ['error' => false, 'data' => [
        'payment_url' => (string)($r['data']['paymentUrl'] ?? ''),
        'psp_reference_id' => (string)$r['data']['pspReferenceId'],
        'charge_id' => (string)$r['data']['pspReferenceId'],
    ]];
}

// ---------- InfinityPay: cobrança Pix ----------
// API https://app.infinitypay.inf.br/api/v1 — OAuth2 client_credentials.
// POST /oauth/token {grant_type, client_id, client_secret} → access_token.
// POST /cobrancas {amount_cents, description} (+ Idempotency-Key) → Charge
// {id, qr_code (copia e cola Pix), status}. GET /cobrancas/{id} → status
// ('paid' = pago). A chave é de Teste ou Produção (o modo vem da chave).
function infinitypay_token($settings) {
    $cid = trim($settings['infinity_client_id'] ?? '');
    $csec = trim($settings['infinity_client_secret'] ?? '');
    if ($cid === '' || $csec === '') return ['error' => true, 'message' => 'InfinityPay: client_id ou client_secret não configurados no admin (aba Pagamentos).'];
    $ch = curl_init();
    curl_setopt($ch, CURLOPT_URL, 'https://app.infinitypay.inf.br/oauth/token');
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_POST, true);
    curl_setopt($ch, CURLOPT_TIMEOUT, 30);
    curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 10);
    curl_setopt($ch, CURLOPT_POSTFIELDS, http_build_query(['grant_type' => 'client_credentials', 'client_id' => $cid, 'client_secret' => $csec]));
    $resp = curl_exec($ch);
    $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $err = curl_error($ch);
    curl_close($ch);
    if ($err || $resp === false) return ['error' => true, 'message' => 'InfinityPay: sem resposta.'];
    $data = json_decode($resp, true);
    if ($code >= 400 || empty($data['access_token'])) {
        return ['error' => true, 'message' => 'InfinityPay: não autenticou (HTTP ' . $code . '). Confira client_id e client_secret.'];
    }
    return ['error' => false, 'token' => (string)$data['access_token']];
}

function infinitypay_create_pix($settings, $amount, $description, $orderId) {
    $t = infinitypay_token($settings);
    if ($t['error']) return $t;
    $r = gw_http('https://app.infinitypay.inf.br/api/v1/cobrancas', 'POST', [
        'Authorization: Bearer ' . $t['token'],
        'Content-Type: application/json',
        'Accept: application/json',
        'Idempotency-Key: cineplus-order-' . $orderId,
    ], ['amount_cents' => (int)round((float)$amount * 100), 'description' => mb_substr($description, 0, 255)]);
    if ($r['error']) return ['error' => true, 'message' => 'InfinityPay: ' . $r['message']];
    if ($r['code'] < 200 || $r['code'] >= 300 || empty($r['data']['id']) || empty($r['data']['qr_code'])) {
        $d = $r['data'];
        $m = (string)(($d['message'] ?? $d['error'] ?? ''));
        return ['error' => true, 'message' => 'InfinityPay recusou (HTTP ' . $r['code'] . ')' . ($m !== '' ? ': ' . mb_substr($m, 0, 140) : '.')];
    }
    return ['error' => false, 'data' => [
        'qr_code' => (string)$r['data']['qr_code'],
        'qr_code_base64' => '',
        'charge_id' => (string)$r['data']['id'],
    ]];
}

// ---------- tudo43: PicPay ----------
// PicPay E-commerce API pública: POST /payments com x-picpay-token.
// Devolve paymentUrl (abre o app PicPay) + qrcode {content, base64}.
// O cliente paga no app PicPay (saldo ou cartão). A confirmação é por
// polling (GET /payments/{referenceId}/status) — sem webhook.
function picpay_create_payment($settings, $amount, $user, $document, $description, $extRef) {
    $tok = trim($settings['picpay_token'] ?? '');
    if ($tok === '') return ['error' => true, 'message' => 'PicPay: token de API não configurado no admin (aba Pagamentos).'];
    $cpf = preg_replace('/\D+/', '', (string)$document);
    if (strlen($cpf) !== 11) return ['error' => true, 'message' => 'PicPay: informe um CPF válido (11 dígitos) para pagar.'];
    // Nome do cliente: primeiro + último (o PicPay exige os dois).
    $name = trim((string)($user['name'] ?? 'Cliente'));
    $parts = preg_split('/\s+/', $name, -1, PREG_SPLIT_NO_EMPTY);
    $first = $parts[0] ?? 'Cliente';
    $last = count($parts) > 1 ? implode(' ', array_slice($parts, 1)) : $first;
    $phone = preg_replace('/\D+/', '', (string)($user['whatsapp'] ?? ''));
    if ($phone !== '' && strlen($phone) <= 11) $phone = '+55' . $phone;
    $h = ['x-picpay-token: ' . $tok, 'Content-Type: application/json', 'Accept: application/json'];
    // callbackUrl é obrigatório na API (o PicPay avisa por POST quando o
    // status muda). Não usamos webhook — a confirmação é por polling no
    // order_status — mas a URL precisa existir e devolver 200. returnUrl é
    // para onde o cliente volta depois de pagar no app.
    $appUrl = 'https://cineplus.shop/app';
    $body = [
        'referenceId' => $extRef,
        'callbackUrl' => $appUrl . '/api/panel/picpay-callback',
        'returnUrl' => $appUrl . '/planos',
        'value' => (float)$amount,
        'buyer' => [
            'firstName' => mb_substr($first, 0, 60),
            'lastName' => mb_substr($last, 0, 60),
            'document' => $cpf,
            'email' => (string)($user['email'] ?? ''),
            'phone' => $phone,
        ],
    ];
    $r = gw_http('https://appws.picpay.com/ecommerce/public/payments', 'POST', $h, $body);
    if ($r['error']) return ['error' => true, 'message' => 'PicPay: ' . $r['message']];
    if ($r['code'] === 401 || $r['code'] === 403) return ['error' => true, 'message' => 'PicPay: token inválido ou sem permissão. Gere um novo no Painel Lojista PicPay → Integrações.'];
    $d = $r['data'];
    $payUrl = (string)($d['paymentUrl'] ?? '');
    $qrContent = (string)($d['qrcode']['content'] ?? '');
    $qrB64 = (string)($d['qrcode']['base64'] ?? '');
    if ($r['code'] < 200 || $r['code'] >= 300 || ($payUrl === '' && $qrB64 === '')) {
        $m = (string)(($d['message'] ?? $d['error'] ?? ''));
        return ['error' => true, 'message' => 'PicPay recusou (HTTP ' . $r['code'] . ')' . ($m !== '' ? ': ' . mb_substr($m, 0, 140) : '.')];
    }
    // A imagem do QR vem como base64 puro — vira data URI p/ o front exibir.
    $img = '';
    if ($qrB64 !== '') {
        $img = str_starts_with($qrB64, 'data:') ? $qrB64 : 'data:image/png;base64,' . $qrB64;
    }
    return ['error' => false, 'data' => [
        'qr_code' => $qrContent,
        'qr_code_base64' => $img,
        'charge_id' => $extRef,
        'payment_url' => $payUrl,
    ]];
}

// ---------- tudo42: confirmação automática ----------
// O app pergunta o status do pedido a cada 5s (order_status). Até o tudo42
// isso só lia o banco — o plano só ativava quando o admin aprovava na mão
// (aba Vendas & Pix), mesmo nos gateways "automáticos". Agora, quando o
// pedido está pendente e tem a referência do gateway (gateway_ref), o
// servidor pergunta AO GATEWAY se a cobrança foi paga e, se sim, aprova e
// ativa o plano sozinho. É seguro contra webhook falso: o servidor confere
// direto no gateway com as credenciais do admin, não aceita aviso de fora.
// A checagem é no máximo 1x a cada 15s por pedido (gateway_checked_at).
function gateway_paid_status($gw, $settings, $ref) {
    if ($ref === '') return false;
    if ($gw === 'mp') {
        $tok = trim($settings['mp_access_token'] ?? '');
        if ($tok === '') return false;
        $r = gw_http('https://api.mercadopago.com/v1/payments/' . rawurlencode($ref), 'GET', ['Authorization: Bearer ' . $tok, 'Content-Type: application/json']);
        if ($r['error'] || $r['code'] >= 400) return false;
        return ($r['data']['status'] ?? '') === 'approved';
    }
    if ($gw === 'lynx') {
        $key = trim($settings['lynx_api_key'] ?? '');
        if ($key === '') return false;
        $r = gw_http('https://lynxpix.cc/api/v1/pixQrCode/check?id=' . rawurlencode($ref), 'GET', ['Authorization: Bearer ' . $key, 'Content-Type: application/json', 'Accept: application/json']);
        if ($r['error'] || $r['code'] >= 400) return false;
        $d = $r['data']['data'] ?? $r['data'];
        $st = strtolower((string)($d['status'] ?? ''));
        return in_array($st, ['paid', 'approved', 'completed', 'confirmed', 'received', 'concluida'], true);
    }
    if ($gw === 'efi') {
        $cid = trim($settings['efi_client_id'] ?? '');
        $csec = trim($settings['efi_client_secret'] ?? '');
        if ($cid === '' || $csec === '') return false;
        [$cert, $certPass] = efi_cert_args($settings);
        $base = efi_base($settings);
        $tok = gw_http($base . '/oauth/token', 'POST', [
            'Authorization: Basic ' . base64_encode($cid . ':' . $csec),
            'Content-Type: application/json',
        ], ['grant_type' => 'client_credentials'], $cert, $certPass);
        if ($tok['error'] || $tok['code'] >= 400 || empty($tok['data']['access_token'])) return false;
        $r = gw_http($base . '/v2/cob/' . rawurlencode($ref), 'GET', [
            'Authorization: Bearer ' . $tok['data']['access_token'],
            'Content-Type: application/json',
        ], null, $cert, $certPass);
        if ($r['error'] || $r['code'] >= 400) return false;
        return ($r['data']['status'] ?? '') === 'CONCLUIDA';
    }
    if ($gw === 'asaas') {
        $key = trim($settings['asaas_api_key'] ?? '');
        if ($key === '') return false;
        $base = !empty($settings['asaas_sandbox']) ? 'https://api-sandbox.asaas.com' : 'https://api.asaas.com';
        $r = gw_http($base . '/v3/payments/' . rawurlencode($ref), 'GET', ['access_token: ' . $key, 'Content-Type: application/json']);
        if ($r['error'] || $r['code'] >= 400) return false;
        return in_array((string)($r['data']['status'] ?? ''), ['RECEIVED', 'CONFIRMED'], true);
    }
    if ($gw === 'nupay') {
        $key = trim($settings['nupay_merchant_key'] ?? '');
        $tok = trim($settings['nupay_merchant_token'] ?? '');
        if ($key === '' || $tok === '') return false;
        $base = !empty($settings['nupay_sandbox']) ? 'https://sandbox-api.spinpay.com.br' : 'https://api.spinpay.com.br';
        $r = gw_http($base . '/v1/checkouts/payments/' . rawurlencode($ref) . '/status', 'GET', [
            'X-Merchant-Key: ' . $key,
            'X-Merchant-Token: ' . $tok,
            'Accept: application/json',
        ]);
        if ($r['error'] || $r['code'] >= 400) return false;
        return ($r['data']['status'] ?? '') === 'COMPLETED';
    }
    if ($gw === 'infinity') {
        $t = infinitypay_token($settings);
        if ($t['error']) return false;
        $r = gw_http('https://app.infinitypay.inf.br/api/v1/cobrancas/' . rawurlencode($ref), 'GET', [
            'Authorization: Bearer ' . $t['token'],
            'Accept: application/json',
        ]);
        if ($r['error'] || $r['code'] >= 400) return false;
        return ($r['data']['status'] ?? '') === 'paid';
    }
    if ($gw === 'picpay') {
        $tok = trim($settings['picpay_token'] ?? '');
        if ($tok === '') return false;
        // O status é consultado pelo referenceId (o nosso $extRef, guardado
        // como gateway_ref). 'paid' = cliente autorizou; 'completed' = valor
        // liquidado. Os dois liberam o plano.
        $r = gw_http('https://appws.picpay.com/ecommerce/public/payments/' . rawurlencode($ref) . '/status', 'GET', [
            'x-picpay-token: ' . $tok,
            'Accept: application/json',
        ]);
        if ($r['error'] || $r['code'] >= 400) return false;
        $st = strtolower((string)($r['data']['status'] ?? ''));
        return in_array($st, ['paid', 'completed'], true);
    }
    return false;
}

// Aprova o pedido e ativa o plano — MESMA lógica da aprovação manual do
// admin (admin.php approve_order): pedido approved, usuário active com
// plan_id + expires_at estendido, comissão do afiliado. Só aprova pedido
// pendente (idempotente: chamar 2x não duplica nada).
// tudo51 (P2): ATÔMICO — tudo dentro de uma transação, e o UPDATE do pedido
// só aprova se ele AINDA estiver pending (rowCount()===0 = outro processo
// aprovou primeiro: aborta sem tocar em expires_at nem comissão). Sem isso,
// dois polls simultâneos dobravam a duração e duplicavam a comissão.
function approve_order_auto($pdo, $order, $settings) {
    if (($order['status'] ?? '') !== 'pending') return false;
    $pdo->beginTransaction();
    try {
        $stmt = $pdo->prepare("SELECT o.*, p.duration_days FROM orders o JOIN plans p ON p.id = o.plan_id WHERE o.id = ?");
        $stmt->execute([(int)$order['id']]);
        $full = $stmt->fetch();
        if (!$full || $full['status'] !== 'pending') { $pdo->rollBack(); return false; }
        $upd = $pdo->prepare("UPDATE orders SET status = 'approved', approved_at = NOW() WHERE id = ? AND status = 'pending'");
        $upd->execute([(int)$full['id']]);
        if ($upd->rowCount() === 0) { $pdo->rollBack(); return false; }
        $pdo->prepare("UPDATE users SET status = 'active', plan_id = ?, expires_at = DATE_ADD(GREATEST(NOW(), COALESCE(expires_at, NOW())), INTERVAL ? DAY) WHERE id = ?")->execute([(int)$full['plan_id'], (int)$full['duration_days'], (int)$full['user_id']]);
        $userStmt = $pdo->prepare("SELECT referred_by FROM users WHERE id = ?");
        $userStmt->execute([(int)$full['user_id']]);
        $referrerId = $userStmt->fetchColumn();
        if ($referrerId) {
            $pct = floatval($settings['affiliate_percent'] ?? 10);
            $commission = (float)$full['amount'] * ($pct / 100);
            $pdo->prepare("INSERT INTO commissions (order_id, affiliate_id, referred_id, amount, status) VALUES (?, ?, ?, ?, 'pending')")->execute([(int)$full['id'], (int)$referrerId, (int)$full['user_id'], $commission]);
        }
        $pdo->commit();
        return true;
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        error_log('approve_order_auto: ' . $e->getMessage());
        return false;
    }
}

// ---------- Servidores do painel (tabela panel_servers) ----------
// CRUD do admin "Servidores" (Configurações no app). A senha NUNCA volta
// nas respostas: só `has_password`. O servidor ATIVO é o que get_settings()
// e o shim usam — trocar o ativo invalida os caches do catálogo/M3U.
function panel_servers_table_exists($pdo) {
    try {
        return (bool)$pdo->query("SHOW TABLES LIKE 'panel_servers'")->fetch();
    } catch (Throwable $e) {
        return false;
    }
}

function panel_server_public($row) {
    return [
        'id' => (int)$row['id'],
        'name' => (string)$row['name'],
        'url' => (string)$row['url'],
        'username' => (string)($row['username'] ?? ''),
        'is_active' => (int)$row['is_active'] === 1,
        'has_password' => (($row['password'] ?? '') !== ''),
    ];
}

function panel_server_validate_url($raw) {
    $url = normalize_panel_url(trim((string)$raw));
    if ($url === '') return '';
    $host = parse_url($url, PHP_URL_HOST);
    if (empty($host)) return '';
    return $url;
}

// ---------- ações ----------
switch ($action) {
    case 'test_connection':
        api_require_admin();
        // Valores digitados no formulário do admin (POST) têm prioridade: o
        // teste usa a URL NOVA, não só a salva. Sem POST, usa o salvo.
        // Com proxy configurado, o teste passa pelo proxy com ?panel=<URL
        // digitada> — sem isso o proxy testaria o painel antigo (o fixo dele).
        $tUrl = normalize_panel_url(trim($_POST['sigma_url'] ?? $settings['sigma_url'] ?? ''));
        $tUser = trim($_POST['sigma_username'] ?? $settings['sigma_username'] ?? '');
        $tPass = trim($_POST['sigma_password'] ?? $settings['sigma_password'] ?? '');
        $tProxy = trim($_POST['panel_proxy'] ?? $settings['panel_proxy'] ?? '');
        $testBase = $tProxy !== '' ? rtrim($tProxy, '/') : $tUrl;
        $panelParam = $tProxy !== '' ? '&panel=' . urlencode($tUrl) : '';
        $url = $testBase . "/player_api.php?username=" . urlencode($tUser) . "&password=" . urlencode($tPass) . $panelParam;
        $res = call_sigma($url);
        if ($res['error']) {
            echo json_encode(['success' => false, 'message' => 'Falha ao conectar: ' . $res['message']]);
        } else {
            $data = $res['data'];
            if (isset($data['user_info']['auth']) && $data['user_info']['auth'] == 1) {
                echo json_encode([
                    'success' => true,
                    'message' => 'Conexão bem sucedida com o Sigma!',
                    'status' => $data['user_info']['status'] ?? 'Active',
                    'exp_date' => isset($data['user_info']['exp_date']) ? date('d/m/Y H:i', $data['user_info']['exp_date']) : 'Ilimitado',
                    'active_cons' => $data['user_info']['active_cons'] ?? 0,
                    'max_connections' => $data['user_info']['max_connections'] ?? 1
                ]);
            } else {
                echo json_encode(['success' => false, 'message' => 'Servidor respondeu, mas usuário ou senha inválidos.']);
            }
        }
        break;

    case 'admin_servers_list':
        api_require_admin();
        if (!panel_servers_table_exists($pdo)) {
            echo json_encode(['ok' => true, 'servers' => [], 'table_missing' => true]);
            break;
        }
        $rows = $pdo->query("SELECT * FROM panel_servers ORDER BY id ASC")->fetchAll();
        echo json_encode(['ok' => true, 'servers' => array_map('panel_server_public', $rows)]);
        break;

    case 'admin_servers_create':
        api_require_admin();
        if (!panel_servers_table_exists($pdo)) {
            api_auth_error('Tabela panel_servers não existe. Aplique a migração php-backend/migration-panel-servers.sql no banco.', 500);
            break;
        }
        $cName = trim((string)api_post_field('name', ''));
        $cUrl = panel_server_validate_url(api_post_field('url', ''));
        $cUser = trim((string)api_post_field('username', ''));
        $cPass = (string)api_post_field('password', '');
        if ($cName === '') {
            api_auth_error('Informe o nome do servidor.', 400);
            break;
        }
        if ($cUrl === '') {
            api_auth_error('URL do servidor inválida. Use http:// ou https://, ex.: http://zro1.site:80', 400);
            break;
        }
        $count = (int)$pdo->query("SELECT COUNT(*) FROM panel_servers")->fetchColumn();
        $stmt = $pdo->prepare("INSERT INTO panel_servers (name, url, username, password, is_active) VALUES (?, ?, ?, ?, ?)");
        $stmt->execute([mb_substr($cName, 0, 100), $cUrl, mb_substr($cUser, 0, 100), mb_substr($cPass, 0, 100), $count === 0 ? 1 : 0]);
        $row = $pdo->query("SELECT * FROM panel_servers WHERE id = " . (int)$pdo->lastInsertId() . " LIMIT 1")->fetch();
        echo json_encode(['ok' => true, 'server' => panel_server_public($row)]);
        break;

    case 'admin_servers_update':
        api_require_admin();
        if (!panel_servers_table_exists($pdo)) {
            api_auth_error('Tabela panel_servers não existe. Aplique a migração php-backend/migration-panel-servers.sql no banco.', 500);
            break;
        }
        $uId = (int)(api_post_field('id', '') !== '' ? api_post_field('id') : ($_GET['id'] ?? 0));
        $uRow = $pdo->prepare("SELECT * FROM panel_servers WHERE id = ? LIMIT 1");
        $uRow->execute([$uId]);
        $uOld = $uRow->fetch();
        if (!$uOld) {
            api_auth_error('Servidor não encontrado.', 404);
            break;
        }
        $uName = trim((string)api_post_field('name', ''));
        $uUrl = panel_server_validate_url(api_post_field('url', ''));
        $uUser = trim((string)api_post_field('username', ''));
        $uPass = (string)api_post_field('password', '');
        if ($uName === '') {
            api_auth_error('Informe o nome do servidor.', 400);
            break;
        }
        if ($uUrl === '') {
            api_auth_error('URL do servidor inválida. Use http:// ou https://, ex.: http://zro1.site:80', 400);
            break;
        }
        if ($uPass !== '') {
            $stmt = $pdo->prepare("UPDATE panel_servers SET name = ?, url = ?, username = ?, password = ? WHERE id = ?");
            $stmt->execute([mb_substr($uName, 0, 100), $uUrl, mb_substr($uUser, 0, 100), mb_substr($uPass, 0, 100), $uId]);
        } else {
            // Senha em branco = manter a atual.
            $stmt = $pdo->prepare("UPDATE panel_servers SET name = ?, url = ?, username = ? WHERE id = ?");
            $stmt->execute([mb_substr($uName, 0, 100), $uUrl, mb_substr($uUser, 0, 100), $uId]);
        }
        $row = $pdo->query("SELECT * FROM panel_servers WHERE id = " . $uId . " LIMIT 1")->fetch();
        echo json_encode(['ok' => true, 'server' => panel_server_public($row)]);
        break;

    case 'admin_servers_delete':
        api_require_admin();
        if (!panel_servers_table_exists($pdo)) {
            api_auth_error('Tabela panel_servers não existe. Aplique a migração php-backend/migration-panel-servers.sql no banco.', 500);
            break;
        }
        $dId = (int)(api_post_field('id', '') !== '' ? api_post_field('id') : ($_GET['id'] ?? 0));
        $dRow = $pdo->prepare("SELECT * FROM panel_servers WHERE id = ? LIMIT 1");
        $dRow->execute([$dId]);
        $dOld = $dRow->fetch();
        if (!$dOld) {
            api_auth_error('Servidor não encontrado.', 404);
            break;
        }
        if ((int)$dOld['is_active'] === 1) {
            api_auth_error('Não é possível excluir o servidor ativo. Ative outro servidor antes de excluir este.', 400);
            break;
        }
        $count = (int)$pdo->query("SELECT COUNT(*) FROM panel_servers")->fetchColumn();
        if ($count <= 1) {
            api_auth_error('Não é possível excluir o último servidor. Adicione outro servidor antes.', 400);
            break;
        }
        $pdo->prepare("DELETE FROM panel_servers WHERE id = ?")->execute([$dId]);
        echo json_encode(['ok' => true]);
        break;

    case 'admin_servers_activate':
        api_require_admin();
        if (!panel_servers_table_exists($pdo)) {
            api_auth_error('Tabela panel_servers não existe. Aplique a migração php-backend/migration-panel-servers.sql no banco.', 500);
            break;
        }
        $aId = (int)(api_post_field('id', '') !== '' ? api_post_field('id') : ($_GET['id'] ?? 0));
        $aRow = $pdo->prepare("SELECT * FROM panel_servers WHERE id = ? LIMIT 1");
        $aRow->execute([$aId]);
        $aOld = $aRow->fetch();
        if (!$aOld) {
            api_auth_error('Servidor não encontrado.', 404);
            break;
        }
        try {
            $pdo->beginTransaction();
            $pdo->exec("UPDATE panel_servers SET is_active = 0");
            $stmt = $pdo->prepare("UPDATE panel_servers SET is_active = 1 WHERE id = ?");
            $stmt->execute([$aId]);
            $pdo->commit();
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) $pdo->rollBack();
            error_log('admin_servers_activate: ' . $e->getMessage());
            api_auth_error('Não foi possível ativar o servidor. Tente de novo.', 500);
            break;
        }
        // Trocar de servidor invalida o catálogo em cache (arquivo + MySQL)
        // e a lista M3U do shim — o próximo acesso busca no painel novo.
        clear_catalog_cache();
        @unlink(__DIR__ . '/cache/m3u-plus.txt');
        $row = $pdo->query("SELECT * FROM panel_servers WHERE id = " . $aId . " LIMIT 1")->fetch();
        echo json_encode(['ok' => true, 'server' => panel_server_public($row)]);
        break;

    case 'get_live_categories':
        api_require_login();
        echo json_encode(filter_adult_categories(catalog_list($settings, 'get_live_categories', '', 'cat_live')));
        break;

    case 'get_vod_categories':
        api_require_login();
        echo json_encode(filter_adult_categories(catalog_list($settings, 'get_vod_categories', '', 'cat_vod')));
        break;

    case 'get_series_categories':
        api_require_login();
        echo json_encode(filter_adult_categories(catalog_list($settings, 'get_series_categories', '', 'cat_series')));
        break;

    case 'get_live_streams':
        api_require_login();
        $catId = $_GET['category_id'] ?? '';
        $extra = $catId !== '' ? '&category_id=' . urlencode($catId) : '';
        $key = 'live' . ($catId !== '' ? '_' . preg_replace('/[^0-9]/', '', $catId) : '');
        echo json_encode(filter_adult_items(catalog_list($settings, 'get_live_streams', $extra, $key), 'live', $settings));
        break;

    case 'get_vod_streams':
        api_require_login();
        $catId = $_GET['category_id'] ?? '';
        $extra = $catId !== '' ? '&category_id=' . urlencode($catId) : '';
        $key = 'vod' . ($catId !== '' ? '_' . preg_replace('/[^0-9]/', '', $catId) : '');
        echo json_encode(filter_adult_items(catalog_list($settings, 'get_vod_streams', $extra, $key), 'vod', $settings));
        break;

    case 'get_series':
        api_require_login();
        $catId = $_GET['category_id'] ?? '';
        $extra = $catId !== '' ? '&category_id=' . urlencode($catId) : '';
        $key = 'series' . ($catId !== '' ? '_' . preg_replace('/[^0-9]/', '', $catId) : '');
        echo json_encode(filter_adult_items(catalog_list($settings, 'get_series', $extra, $key), 'series', $settings));
        break;

    case 'catalog_snapshot':
        // tudo52: catálogo servido do SNAPSHOT no MySQL (sem chamar o
        // painel). kind=movie|series. Devolve {ok, source, items,
        // categories, synced_at, total} no mesmo formato cru do painel —
        // o mapper do Next não distingue do ao vivo. O filtro de adulto
        // é por sessão, igual ao cache em arquivo. Sem snapshot (banco
        // vazio, antes do 1º sync), cai para o caminho antigo
        // (cache em arquivo / painel ao vivo) — nunca devolve vazio por
        // causa do cache. O STREAM não passa por aqui: play continua
        // resolvendo a URL ao vivo.
        api_require_login();
        $snapKind = ($_GET['kind'] ?? 'movie') === 'series' ? 'series' : 'movie';
        // filter_adult_items espera 'vod' | 'series' (o mapa de categorias
        // é por ação do painel); 'movie' cairia no mapa de séries.
        $snapFilterKind = $snapKind === 'movie' ? 'vod' : 'series';
        $snap = catalog_snapshot_items($pdo, $snapKind);
        if ($snap !== null) {
            $snapCats = catalog_snapshot_categories($pdo, $snapKind);
            if ($snapCats === null) {
                // Sem categorias guardadas no sync: deriva dos itens.
                $seenCat = [];
                $snapCats = [];
                foreach ($snap['items'] as $it) {
                    $cid = isset($it['category_id']) ? (string)$it['category_id'] : '';
                    if ($cid === '' || isset($seenCat[$cid])) continue;
                    $seenCat[$cid] = true;
                    $snapCats[] = ['category_id' => $cid, 'category_name' => (string)($it['category_name'] ?? $cid)];
                }
            }
            echo json_encode([
                'ok' => true,
                'source' => 'db',
                'items' => filter_adult_items($snap['items'], $snapFilterKind, $settings),
                'categories' => filter_adult_categories($snapCats),
                'synced_at' => catalog_meta_get($pdo, 'synced_at'),
                'total' => $snap['total'],
            ]);
            break;
        }
        $snapAction = $snapKind === 'movie' ? 'get_vod_streams' : 'get_series';
        $snapCatAction = $snapKind === 'movie' ? 'get_vod_categories' : 'get_series_categories';
        $snapKey = $snapKind === 'movie' ? 'vod' : 'series';
        $snapCatKey = $snapKind === 'movie' ? 'cat_vod' : 'cat_series';
        echo json_encode([
            'ok' => true,
            'source' => 'live',
            'items' => filter_adult_items(catalog_list($settings, $snapAction, '', $snapKey), $snapFilterKind, $settings),
            'categories' => filter_adult_categories(catalog_list($settings, $snapCatAction, '', $snapCatKey)),
            'synced_at' => null,
            'total' => null,
        ]);
        break;

    case 'refresh_catalog':
        // Atualização do cache em 2º plano (stale-while-revalidate): chamado
        // pelo catalog_list quando o cache está velho. Quem chamou já
        // respondeu com o cache velho — este pedido só regrava os arquivos.
        // Roda até o fim mesmo se quem disparou desligar (ignore_user_abort);
        // cada lista leva até 60s no painel, 6 listas no pior caso.
        // tudo52: além do arquivo, regrava o SNAPSHOT no MySQL
        // (catalog_items + catalog_meta) — é o que aquece o banco sem
        // depender do cron: na prática o refresh é o sync contínuo. O
        // cron-sync-catalog.php faz o mesmo + apaga o que sumiu do painel.
        api_require_login();
        ignore_user_abort(true);
        set_time_limit(0);
        $refreshMap = [
            'vod' => ['get_vod_streams', ''],
            'series' => ['get_series', ''],
            'live' => ['get_live_streams', ''],
            'cat_vod' => ['get_vod_categories', ''],
            'cat_series' => ['get_series_categories', ''],
            'cat_live' => ['get_live_categories', ''],
        ];
        $refreshCats = ['movie' => [], 'series' => []];
        $refreshCounts = ['movie' => 0, 'series' => 0];
        foreach ($refreshMap as $refreshKey => $spec) {
            [$refreshAction, $refreshExtra] = $spec;
            $refreshRes = call_sigma_failover($pdo, $settings, $refreshAction, $refreshExtra, 60);
            if (!$refreshRes['error'] && !empty($refreshRes['data']) && is_array($refreshRes['data'])) {
                catalog_cache_put($refreshKey, $refreshRes['data']);
                if ($refreshKey === 'cat_vod') $refreshCats['movie'] = $refreshRes['data'];
                elseif ($refreshKey === 'cat_series') $refreshCats['series'] = $refreshRes['data'];
            }
        }
        // Categorias primeiro (o upsert precisa do id -> nome); depois as
        // listas. Ao vivo NÃO vai para o banco (só filme/série).
        $refreshCatMaps = [];
        foreach (['movie' => 'cat_movie', 'series' => 'cat_series'] as $refreshKind => $refreshMetaKey) {
            $map = [];
            foreach ((array)$refreshCats[$refreshKind] as $c) {
                if (isset($c['category_id'])) $map[(string)$c['category_id']] = (string)($c['category_name'] ?? '');
            }
            $refreshCatMaps[$refreshKind] = $map;
            if (!empty($refreshCats[$refreshKind])) {
                catalog_meta_set($pdo, $refreshMetaKey, json_encode(array_values(array_map(
                    function ($c) { return ['category_id' => (string)($c['category_id'] ?? ''), 'category_name' => (string)($c['category_name'] ?? '')]; },
                    array_filter((array)$refreshCats[$refreshKind], function ($c) { return isset($c['category_id']); }),
                ))));
            }
        }
        foreach (['vod' => 'movie', 'series' => 'series'] as $refreshCacheKey => $refreshKind) {
            $cached = catalog_cache_get($refreshCacheKey);
            if ($cached && !empty($cached['data'])) {
                // rowCount do upsert mistura insert/update (1/2/0) — a
                // contagem do meta é o tamanho da lista do painel.
                catalog_upsert_items($pdo, $refreshKind, $cached['data'], $refreshCatMaps[$refreshKind]);
                $refreshCounts[$refreshKind] = count($cached['data']);
            }
        }
        if ($refreshCounts['movie'] > 0 || $refreshCounts['series'] > 0) {
            catalog_meta_set($pdo, 'synced_at', date('Y-m-d H:i:s'));
            catalog_meta_set($pdo, 'count_movie', (string)$refreshCounts['movie']);
            catalog_meta_set($pdo, 'count_series', (string)$refreshCounts['series']);
        }
        @unlink(CATALOG_CACHE_DIR . '/refresh.lock');
        echo json_encode(['ok' => true]);
        break;

    case 'get_vod_info':
        api_require_login();
        $vodId = $_GET['vod_id'] ?? '';
        if (!ctype_digit((string)$vodId)) api_error('vod_id inválido.', 400);
        $res = call_sigma_failover($pdo, $settings, 'get_vod_info', '&vod_id=' . urlencode($vodId));
        if ($res['error']) {
            echo json_encode(['error' => true, 'message' => 'Não foi possível carregar os detalhes.']);
        } else {
            echo json_encode(scrub_panel_urls($res['data'], panel_hosts($settings)));
        }
        break;

    case 'get_series_info':
        api_require_login();
        $seriesId = $_GET['series_id'] ?? '';
        if (!ctype_digit((string)$seriesId)) api_error('series_id inválido.', 400);
        $res = call_sigma_failover($pdo, $settings, 'get_series_info', '&series_id=' . urlencode($seriesId));
        if ($res['error']) {
            echo json_encode(['error' => true, 'message' => 'Não foi possível carregar os episódios.']);
        } else {
            echo json_encode(scrub_panel_urls($res['data'], panel_hosts($settings)));
        }
        break;

    case 'create_order':
        // tudo42-fix: o gateway pode ser lento (um gateway externo levou ~14s
        // por chamada, 2 chamadas seguidas). Dá 180s p/ o PHP não morrer
        // no max_execution_time padrão (30s) no meio da criação do Pix.
        // tudo51 (P5): Efí faz 3 chamadas e Asaas 4 (até 30s cada) — pior
        // caso 90-120s > 60s: o PHP morria entre criar a cobrança e o
        // UPDATE, e o pedido ficava pending sem QR e com cobrança viva no
        // gateway. Não afeta o gateway ativo (Lynx = 1 chamada).
        if (function_exists('set_time_limit')) set_time_limit(180);
        api_require_login();
        if ($_SERVER['REQUEST_METHOD'] !== 'POST') api_error('Método inválido.', 405);
        $user = current_user($pdo);
        if (!$user) api_error('Login necessário.', 401);
        $planId = intval(api_post_field('plan_id', 0));
        $stmt = $pdo->prepare("SELECT * FROM plans WHERE id = ? AND active = 1 LIMIT 1");
        $stmt->execute([$planId]);
        $plan = $stmt->fetch();
        if (!$plan) api_error('Plano inválido.', 400);
        // WhatsApp opcional do checkout
        $wa = trim((string)api_post_field('whatsapp', ''));
        if ($wa !== '' && $wa !== ($user['whatsapp'] ?? '')) {
            $pdo->prepare("UPDATE users SET whatsapp = ? WHERE id = ?")->execute([$wa, $user['id']]);
        }
        // Gateway selecionado no admin (aba Pagamentos). 'mp' sem token cai
        // para manual (comportamento antigo); os outros sem credencial
        // devolvem erro legível — nunca caem em silêncio para o manual.
        $gw = (string)($settings['payment_gateway'] ?? 'mp');
        // tudo43: o PagBank foi removido — quem ainda tinha 'pagbank' salvo
        // vira PicPay automaticamente (é só colar o token do PicPay no admin).
        if ($gw === 'pagbank') $gw = 'picpay';
        if (!in_array($gw, ['mp', 'lynx', 'efi', 'asaas', 'manual', 'nupay', 'infinity', 'picpay'], true)) $gw = 'mp';
        if ($gw === 'mp' && empty($settings['mp_access_token'])) $gw = 'manual';
        // CPF do checkout — NuPay e PicPay exigem (shopper.document /
        // tax_id). Os outros gateways ignoram.
        $document = trim((string)api_post_field('document', ''));
        // "Gerar novo Pix": o usuário pediu um QR novo — pula o reaproveitamento
        // do pedido pendente e chama o gateway de novo (sem isso o botão
        // devolvia o QR antigo, que podia ser de outra configuração).
        $forceNew = !empty(api_post_field('force_new', ''));
        // Reaproveita pedido pendente recente do MESMO plano e MESMO
        // gateway (evita duplicar QR). Pedido manual não tem QR, então
        // não entra aqui — cada clique gera um pedido novo p/ aprovar.
        // NuPay não tem QR: reaproveita pelo payment_url.
        $stmt = $pdo->prepare("SELECT * FROM orders WHERE user_id = ? AND plan_id = ? AND status = 'pending' AND gateway = ? AND created_at >= DATE_SUB(NOW(), INTERVAL 30 MINUTE) ORDER BY id DESC LIMIT 1");
        $stmt->execute([$user['id'], $planId, $gw]);
        $existing = $stmt->fetch();
        $reusable = $existing && ($gw === 'nupay' ? !empty($existing['payment_url']) : !empty($existing['pix_code']));
        if (!$forceNew && $reusable) {
            echo json_encode([
                'success' => true, 'ok' => true, 'mode' => $gw, 'order_id' => (int)$existing['id'],
                'amount' => (float)$existing['amount'], 'plan_name' => $plan['name'],
                'qr_code' => $existing['pix_code'], 'qr_code_base64' => $existing['pix_qr_url'] ?: null,
                'pix_code' => $existing['pix_code'], 'pix_qr_url' => $existing['pix_qr_url'] ?: null,
                'payment_url' => $existing['payment_url'] ?? null,
                'pix_key' => ($settings['pix_key'] ?? '') ?: null,
                'pix_fixed_code' => ($settings['pix_fixed_code'] ?? '') ?: null,
                'pix_fixed_qr' => ($settings['pix_fixed_qr'] ?? '') ?: null,
                'pix_beneficiary' => ($settings['pix_beneficiary'] ?? '') ?: null,
            ]);
            break;
        }
        $pdo->prepare("INSERT INTO orders (user_id, plan_id, amount, status, gateway, payment_url) VALUES (?, ?, ?, 'pending', ?, '')")->execute([$user['id'], $planId, $plan['price'], $gw]);
        $orderId = (int)$pdo->lastInsertId();
        if ($gw === 'manual') {
            // Pix fixo: o cliente paga com o QR/copia-e-cola do admin e o
            // admin aprova na aba Vendas & Pix.
            echo json_encode([
                'success' => true, 'ok' => true, 'mode' => 'manual', 'order_id' => $orderId,
                'amount' => (float)$plan['price'], 'plan_name' => $plan['name'],
                'qr_code' => null, 'qr_code_base64' => null,
                'pix_code' => null, 'pix_qr_url' => null,
                'pix_key' => ($settings['pix_key'] ?? '') ?: null,
                'pix_fixed_code' => ($settings['pix_fixed_code'] ?? '') ?: null,
                'pix_fixed_qr' => ($settings['pix_fixed_qr'] ?? '') ?: null,
                'pix_beneficiary' => ($settings['pix_beneficiary'] ?? '') ?: null,
            ]);
            break;
        }
        $desc = 'CinePlus - Plano ' . $plan['name'];
        $extRef = 'cineplus-order-' . $orderId;
        // tudo51 (P5): qualquer exceção no meio da criação do Pix cancela
        // o pedido e devolve JSON legível — nunca deixa o pedido pending
        // sem QR. (O cancelamento aqui é no nosso banco; o estorno da
        // cobrança no gateway, se ela chegou a ser criada, não é feito
        // por nenhum gateway hoje — ver relatório.)
        try {
        if ($gw === 'mp') {
            $res = mp_create_pix(($settings['mp_access_token'] ?? ''), (float)$plan['price'], $user['email'], $desc, $extRef);
        } elseif ($gw === 'lynx') {
            $res = lynx_create_pix(($settings['lynx_api_key'] ?? ''), (float)$plan['price'], $desc, ['order_id' => $orderId, 'user_id' => (int)$user['id']]);
        } elseif ($gw === 'efi') {
            $res = efi_create_pix($settings, (float)$plan['price'], $desc);
        } elseif ($gw === 'nupay') {
            $res = nupay_create_payment($settings, (float)$plan['price'], $user, $document, $desc, $extRef);
        } elseif ($gw === 'infinity') {
            $res = infinitypay_create_pix($settings, (float)$plan['price'], $desc, $orderId);
        } elseif ($gw === 'picpay') {
            $res = picpay_create_payment($settings, (float)$plan['price'], $user, $document, $desc, $extRef);
        } else { // asaas
            $res = asaas_create_pix(($settings['asaas_api_key'] ?? ''), !empty($settings['asaas_sandbox']), (float)$plan['price'], $user['email'], (string)($user['name'] ?? ''), $desc, $extRef);
        }
        if ($res['error']) {
            // O pedido falho é cancelado: sem isso ele ficava 'pending'
            // para sempre e o cliente achava que o pagamento estava a caminho.
            $pdo->prepare("UPDATE orders SET status = 'cancelled' WHERE id = ?")->execute([$orderId]);
            echo json_encode(['success' => false, 'ok' => false, 'message' => $res['message'], 'error' => $res['message']]);
            break;
        }
        $qrCode = $res['data']['qr_code'] ?? '';
        $qrB64 = $res['data']['qr_code_base64'] ?? '';
        // tudo42: guarda a referência do gateway (id da cobrança/pagamento)
        // e o link de pagamento (NuPay) — é com a referência que o
        // order_status confere se foi pago e ativa o plano sozinho.
        $gwRef = (string)($res['data']['charge_id'] ?? '');
        $payUrl = (string)($res['data']['payment_url'] ?? '');
        $pdo->prepare("UPDATE orders SET pix_code = ?, pix_qr_url = ?, gateway_ref = ?, payment_url = ? WHERE id = ?")->execute([$qrCode, $qrB64, $gwRef, $payUrl, $orderId]);
        echo json_encode([
            'success' => true, 'ok' => true, 'mode' => $gw, 'order_id' => $orderId,
            'amount' => (float)$plan['price'], 'plan_name' => $plan['name'],
            'qr_code' => $qrCode, 'qr_code_base64' => $qrB64 ?: null,
            'pix_code' => $qrCode, 'pix_qr_url' => $qrB64 ?: null,
            'payment_url' => $payUrl ?: null,
            'pix_key' => null,
            'pix_fixed_code' => null, 'pix_fixed_qr' => null, 'pix_beneficiary' => null,
        ]);
        } catch (Throwable $e) {
            error_log('create_order: ' . $e->getMessage());
            $pdo->prepare("UPDATE orders SET status = 'cancelled' WHERE id = ?")->execute([$orderId]);
            echo json_encode(['success' => false, 'ok' => false, 'message' => 'Falha ao gerar o Pix. O pedido foi cancelado — tente novamente.', 'error' => 'Falha ao gerar o Pix. O pedido foi cancelado — tente novamente.']);
        }
        break;

    case 'test_gateway':
        // Admin testa as credenciais do gateway selecionado SEM criar
        // cobrança (o usuário colou o token e o Pix "não saiu" — aqui ele
        // vê na hora se a chave é válida ou não, antes de qualquer cliente).
        api_require_admin();
        if ($_SERVER['REQUEST_METHOD'] !== 'POST') api_error('Método inválido.', 405);
        $gwT = trim((string)api_post_field('gateway', (string)($settings['payment_gateway'] ?? 'mp')));
        if ($gwT === 'pagbank') $gwT = 'picpay';
        if (!in_array($gwT, ['mp', 'lynx', 'efi', 'asaas', 'manual', 'nupay', 'infinity', 'picpay'], true)) $gwT = 'mp';
        // Permite testar os valores DIGITADOS no formulário (ainda não
        // salvos): o admin cola a chave, testa, e só depois salva.
        $tok = function ($key) use ($settings) {
            $v = trim((string)api_post_field($key, ''));
            return $v !== '' ? $v : trim((string)($settings[$key] ?? ''));
        };
        if ($gwT === 'manual') {
            $hasKey = trim((string)api_post_field('pix_key', (string)($settings['pix_key'] ?? ''))) !== ''
                || trim((string)api_post_field('pix_fixed_code', (string)($settings['pix_fixed_code'] ?? ''))) !== ''
                || trim((string)api_post_field('pix_fixed_qr', (string)($settings['pix_fixed_qr'] ?? ''))) !== '';
            echo json_encode($hasKey
                ? ['ok' => true, 'message' => 'Pix fixo configurado: o cliente verá o QR/código e a chave na tela de planos.']
                : ['ok' => false, 'error' => 'Nada configurado: preencha a chave Pix, o copia e cola ou a imagem do QR fixo.']);
            break;
        }
        if ($gwT === 'mp') {
            $t = $tok('mp_access_token');
            if ($t === '') { echo json_encode(['ok' => false, 'error' => 'Cole o token de acesso do Mercado Pago.']); break; }
            $r = gw_http('https://api.mercadopago.com/v1/payments/search?limit=1', 'GET', ['Authorization: Bearer ' . $t, 'Content-Type: application/json']);
            if ($r['error']) { echo json_encode(['ok' => false, 'error' => 'Mercado Pago sem resposta.']); break; }
            echo json_encode($r['code'] === 401
                ? ['ok' => false, 'error' => 'Token inválido ou expirado. Gere um novo em Mercado Pago → Suas integrações → Credenciais.']
                : (['ok' => true, 'message' => 'Token do Mercado Pago válido. O Pix vai gerar o QR de verdade.']));
            break;
        }
        if ($gwT === 'lynx') {
            $t = $tok('lynx_api_key');
            if ($t === '') { echo json_encode(['ok' => false, 'error' => 'Cole a chave de API da LynxPix.']); break; }
            $r = gw_http('https://lynxpix.cc/api/v1/pixQrCode/check?id=' . rawurlencode('lynx_teste_chave'), 'GET', ['Authorization: Bearer ' . $t, 'Content-Type: application/json', 'Accept: application/json']);
            if ($r['error']) { echo json_encode(['ok' => false, 'error' => 'LynxPix sem resposta.']); break; }
            // tudo51: o teste é heurístico — SÓ o 401 prova alguma coisa
            // (chave inválida). Qualquer outro retorno (403, 404, 200...)
            // NÃO prova que a chave é válida: antes o 403 dizia "válida"
            // por engano. Resposta não-401 = inconclusiva.
            if ($r['code'] === 401) {
                echo json_encode(['ok' => false, 'error' => 'Chave de API inválida ou revogada.']);
            } else {
                echo json_encode(['ok' => false, 'error' => 'Não foi possível confirmar a chave (a LynxPix respondeu HTTP ' . $r['code'] . ', que não confirma nem invalida a chave — este teste só detecta chave inválida, quando devolve 401). Para validar de verdade, gere um Pix de teste no checkout.']);
            }
            break;
        }
        if ($gwT === 'efi') {
            $cid = $tok('efi_client_id');
            $csec = $tok('efi_client_secret');
            if ($cid === '' || $csec === '') { echo json_encode(['ok' => false, 'error' => 'Preencha o client_id e o client_secret da Efí.']); break; }
            $cert = trim((string)api_post_field('efi_cert_path', (string)($settings['efi_cert_path'] ?? '')));
            $certPass = trim((string)api_post_field('efi_cert_password', (string)($settings['efi_cert_password'] ?? '')));
            $base = !empty($settings['efi_sandbox']) ? 'https://pix-h.api.efipay.com.br' : 'https://pix.api.efipay.com.br';
            $r = gw_http($base . '/oauth/token', 'POST', [
                'Authorization: Basic ' . base64_encode($cid . ':' . $csec),
                'Content-Type: application/json',
            ], ['grant_type' => 'client_credentials'], $cert, $certPass);
            if ($r['error'] || $r['code'] >= 400 || empty($r['data']['access_token'])) {
                $hint = $cert === '' ? ' Em produção a Efí exige o certificado — envie o .p12 no admin (aba Pagamentos, seção Efí).' : ' Confira o certificado e as credenciais (a senha do .p12 está certa?).';
                echo json_encode(['ok' => false, 'error' => 'Efí não autenticou (HTTP ' . $r['code'] . ').' . $hint]);
                break;
            }
            echo json_encode(['ok' => true, 'message' => 'Credenciais da Efí válidas.']);
            break;
        }
        if ($gwT === 'nupay') {
            $k = $tok('nupay_merchant_key');
            $t = $tok('nupay_merchant_token');
            if ($k === '' || $t === '') { echo json_encode(['ok' => false, 'error' => 'Cole a Merchant Key e o Merchant Token do NuPay.']); break; }
            $sandbox = api_post_field('nupay_sandbox', '') !== '' ? (bool)api_post_field('nupay_sandbox') : !empty($settings['nupay_sandbox']);
            $base = $sandbox ? 'https://sandbox-api.spinpay.com.br' : 'https://api.spinpay.com.br';
            $r = gw_http($base . '/v1/checkouts/payment-methods', 'GET', ['X-Merchant-Key: ' . $k, 'X-Merchant-Token: ' . $t, 'Accept: application/json']);
            if ($r['error']) { echo json_encode(['ok' => false, 'error' => 'NuPay sem resposta.']); break; }
            if ($r['code'] === 401) { echo json_encode(['ok' => false, 'error' => 'Merchant Key ou Token inválidos — confira se são do ambiente certo (sandbox x produção).']); break; }
            echo json_encode(['ok' => true, 'message' => 'Credenciais do NuPay válidas (' . ($sandbox ? 'sandbox' : 'produção') . '). O cliente vai autorizar no app Nubank.']);
            break;
        }
        if ($gwT === 'infinity') {
            $cid = $tok('infinity_client_id');
            $csec = $tok('infinity_client_secret');
            if ($cid === '' || $csec === '') { echo json_encode(['ok' => false, 'error' => 'Cole o client_id e o client_secret do InfinityPay.']); break; }
            $t = infinitypay_token(array_merge($settings, ['infinity_client_id' => $cid, 'infinity_client_secret' => $csec]));
            echo json_encode($t['error']
                ? ['ok' => false, 'error' => $t['message']]
                : ['ok' => true, 'message' => 'Credenciais do InfinityPay válidas. O Pix vai gerar o QR de verdade.']);
            break;
        }
        if ($gwT === 'picpay') {
            $t = $tok('picpay_token');
            if ($t === '') { echo json_encode(['ok' => false, 'error' => 'Cole o token de API do PicPay (x-picpay-token).']); break; }
            // GET /payments/{ref}/status com um referenceId inexistente:
            // token válido devolve 404 (não achou o pagamento); token
            // inválido devolve 401.
            $r = gw_http('https://appws.picpay.com/ecommerce/public/payments/cineplus-teste/status', 'GET', ['x-picpay-token: ' . $t, 'Accept: application/json']);
            if ($r['error']) { echo json_encode(['ok' => false, 'error' => 'PicPay sem resposta.']); break; }
            if ($r['code'] === 401 || $r['code'] === 403) { echo json_encode(['ok' => false, 'error' => 'Token inválido ou sem permissão. Gere um novo no Painel Lojista PicPay → Integrações.']); break; }
            echo json_encode(['ok' => true, 'message' => 'Token do PicPay válido. O cliente vai pagar no app PicPay.']);
            break;
        }
        // asaas
        $t = $tok('asaas_api_key');
        if ($t === '') { echo json_encode(['ok' => false, 'error' => 'Cole a chave de API do Asaas.']); break; }
        $sandbox = api_post_field('asaas_sandbox', '') !== '' ? (bool)api_post_field('asaas_sandbox') : !empty($settings['asaas_sandbox']);
        $base = $sandbox ? 'https://api-sandbox.asaas.com' : 'https://api.asaas.com';
        $r = gw_http($base . '/v3/customers?limit=1', 'GET', ['access_token: ' . $t, 'Content-Type: application/json']);
        if ($r['error']) { echo json_encode(['ok' => false, 'error' => 'Asaas sem resposta.']); break; }
        if ($r['code'] === 401) { echo json_encode(['ok' => false, 'error' => 'Chave de API inválida. Confira se a chave é do ambiente certo (produção x sandbox).']); break; }
        echo json_encode(['ok' => true, 'message' => 'Chave do Asaas válida (' . ($sandbox ? 'sandbox' : 'produção') . ').']);
        break;

    case 'rate':
        api_require_login();
        if ($_SERVER['REQUEST_METHOD'] !== 'POST') api_error('Método inválido.', 405);
        $user = current_user($pdo);
        $rateType = (string)api_post_field('type', '');
        $type = in_array($rateType, ['movie', 'series', 'live'], true) ? $rateType : 'movie';
        $streamId = intval(api_post_field('stream_id', 0));
        $rating = intval(api_post_field('rating', 0));
        if ($streamId <= 0 || $rating < 1 || $rating > 5) api_error('Avaliação inválida.', 400);
        $pdo->prepare("INSERT INTO user_ratings (user_id, stream_type, stream_id, rating) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE rating = VALUES(rating)")->execute([$user['id'], $type, $streamId, $rating]);
        echo json_encode(['success' => true, 'rating' => $rating]);
        break;

    case 'my_rating':
        api_require_login();
        $user = current_user($pdo);
        $type = in_array($_GET['type'] ?? '', ['movie', 'series', 'live'], true) ? $_GET['type'] : 'movie';
        $streamId = intval($_GET['stream_id'] ?? 0);
        $stmt = $pdo->prepare("SELECT rating FROM user_ratings WHERE user_id = ? AND stream_type = ? AND stream_id = ? LIMIT 1");
        $stmt->execute([$user['id'], $type, $streamId]);
        $r = $stmt->fetchColumn();
        echo json_encode(['success' => true, 'rating' => $r === false ? 0 : (int)$r]);
        break;

    case 'save_pix_key':
        api_require_login();
        if ($_SERVER['REQUEST_METHOD'] !== 'POST') api_error('Método inválido.', 405);
        $user = current_user($pdo);
        $pixKey = trim((string)api_post_field('pix_key', ''));
        $pdo->prepare("UPDATE users SET pix_key = ? WHERE id = ?")->execute([$pixKey, $user['id']]);
        echo json_encode(['success' => true]);
        break;

    case 'adult_unlock':
        api_require_login();
        if ($_SERVER['REQUEST_METHOD'] !== 'POST') api_error('Método inválido.', 405);
        if (!empty($_SESSION['profile_kids'])) {
            echo json_encode(['success' => false, 'message' => 'Conteúdo adulto indisponível no perfil infantil.']);
            break;
        }
        $user = current_user($pdo);
        $pass = (string)api_post_field('password', '');
        if ($user && password_verify($pass, $user['password'])) {
            session_start();
            $_SESSION['adult_ok'] = 1;
            session_write_close();
            echo json_encode(['success' => true]);
        } else {
            echo json_encode(['success' => false, 'message' => 'Senha incorreta.']);
        }
        break;

    case 'public_catalog':
        // Catálogo público (como o da CinePlus): sem login, sem conteúdo adulto,
        // só campos de exibição — nunca URLs de stream nem credenciais.
        $pubMovies = filter_adult_items(catalog_list($settings, 'get_vod_streams', '', 'vod'), 'vod', $settings, true);
        $pubSeries = filter_adult_items(catalog_list($settings, 'get_series', '', 'series'), 'series', $settings, true);
        $pubLive = filter_adult_items(catalog_list($settings, 'get_live_streams', '', 'live'), 'live', $settings, true);
        $pubMap = function ($items, $kind, $max) {
            $out = [];
            foreach ((array)$items as $it) {
                if (count($out) >= $max) break;
                if ($kind === 'movie') {
                    $out[] = ['id' => $it['stream_id'] ?? null, 'title' => $it['name'] ?? '', 'img' => $it['stream_icon'] ?? '', 'year' => $it['year'] ?? '', 'rating' => $it['rating_5based'] ?? $it['rating'] ?? ''];
                } elseif ($kind === 'series') {
                    $yr = isset($it['releaseDate']) ? substr((string)$it['releaseDate'], 0, 4) : ($it['year'] ?? '');
                    $out[] = ['id' => $it['series_id'] ?? null, 'title' => $it['name'] ?? '', 'img' => $it['cover'] ?? '', 'year' => $yr, 'rating' => $it['rating_5based'] ?? $it['rating'] ?? ''];
                } else {
                    $out[] = ['id' => $it['stream_id'] ?? null, 'title' => $it['name'] ?? '', 'img' => $it['stream_icon'] ?? ''];
                }
            }
            return $out;
        };
        echo json_encode([
            'movies' => $pubMap($pubMovies, 'movie', 300),
            'series' => $pubMap($pubSeries, 'series', 150),
            'live' => $pubMap($pubLive, 'live', 100)
        ]);
        break;

    case 'get_epg':
        // Guia de programação do canal (Xtream get_short_epg): programa atual + próximo.
        api_require_login();
        $streamId = $_GET['stream_id'] ?? '';
        if (!ctype_digit((string)$streamId)) api_error('stream_id inválido.', 400);
        $res = call_sigma_failover($pdo, $settings, 'get_short_epg', '&stream_id=' . urlencode($streamId) . '&limit=3');
        if ($res['error']) {
            echo json_encode(['success' => false, 'message' => 'Programação indisponível.']);
            break;
        }
        $list = $res['data']['epg_listings'] ?? [];
        $now = time();
        $cur = null;
        $next = null;
        foreach ((array)$list as $e) {
            $start = intval($e['start_timestamp'] ?? 0);
            $stop = intval($e['stop_timestamp'] ?? 0);
            // O Xtream devolve título e descrição em base64 — mas só usa o
            // decodificado se for texto UTF-8 legível: um título em texto puro
            // pode ser um base64 válido por acaso (ex.: "Cine") e virar lixo.
            $title = trim((string)($e['title'] ?? ''));
            $dec = base64_decode($title, true);
            if ($dec !== false && $dec !== '' && preg_match('//u', $dec) && !preg_match('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/', $dec)) $title = $dec;
            $desc = trim((string)($e['description'] ?? ''));
            $decD = base64_decode($desc, true);
            if ($decD !== false && $decD !== '' && preg_match('//u', $decD) && !preg_match('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/', $decD)) $desc = $decD;
            $item = ['title' => $title, 'description' => $desc, 'start' => $start, 'stop' => $stop];
            if ($start && $stop && $start <= $now && $now < $stop) $cur = $item;
            elseif ($start > $now && !$next) $next = $item;
        }
        echo json_encode(['success' => true, 'now' => $cur, 'next' => $next]);
        break;

    case 'referral_stats':
        api_require_login();
        $user = current_user($pdo);
        if (!$user) api_error('Login necessário.', 401);
        $stmt = $pdo->prepare("SELECT COUNT(*) FROM users WHERE referred_by = ?");
        $stmt->execute([$user['id']]);
        $indicated = (int)$stmt->fetchColumn();
        $stmt = $pdo->prepare("SELECT COALESCE(SUM(amount), 0) FROM commissions WHERE affiliate_id = ? AND status = 'pending'");
        $stmt->execute([$user['id']]);
        $pending = (float)$stmt->fetchColumn();
        $stmt = $pdo->prepare("SELECT COALESCE(SUM(amount), 0) FROM commissions WHERE affiliate_id = ? AND status = 'paid'");
        $stmt->execute([$user['id']]);
        $paid = (float)$stmt->fetchColumn();
        echo json_encode(['success' => true, 'indicated' => $indicated, 'pending' => $pending, 'paid' => $paid]);
        break;

    // tudo51 (B3): pedido pendente do usuário logado (o mais recente).
    // O app chama ao montar /planos: se houver pedido pending, restaura o
    // estado `order` (QR/copia-e-cola/link) e retoma o polling — o cliente
    // que pagou no app do banco e fechou a aba não perde mais o pedido.
    // Sem login obrigatório de plano: basta estar logado.
    case 'my_pending_order':
        api_require_login();
        $user = current_user($pdo);
        if (!$user) api_error('Login necessário.', 401);
        $stmt = $pdo->prepare("SELECT id, plan_id, amount, status, pix_code, pix_qr_url, payment_url, gateway, gateway_ref, created_at FROM orders WHERE user_id = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 1");
        $stmt->execute([(int)$user['id']]);
        $pend = $stmt->fetch() ?: null;
        echo json_encode(['ok' => true, 'order' => $pend ? [
            'id' => (int)$pend['id'],
            'plan_id' => (int)$pend['plan_id'],
            'amount' => (float)$pend['amount'],
            'status' => $pend['status'],
            'pix_code' => $pend['pix_code'] ?? null,
            'pix_qr_url' => $pend['pix_qr_url'] ?? null,
            'payment_url' => $pend['payment_url'] ?? null,
            'gateway' => $pend['gateway'] ?? '',
            'gateway_ref' => $pend['gateway_ref'] ?? '',
            'created_at' => $pend['created_at'],
        ] : null]);
        break;

    case 'order_status':
        api_require_login();
        $user = current_user($pdo);
        if (!$user) api_error('Login necessário.', 401);
        $orderId = intval($_GET['order_id'] ?? 0);
        $stmt = $pdo->prepare("SELECT * FROM orders WHERE id = ? AND user_id = ? LIMIT 1");
        $stmt->execute([$orderId, $user['id']]);
        $ord = $stmt->fetch();
        if (!$ord) { echo json_encode(['success' => true, 'status' => 'not_found']); break; }
        // tudo42: confirmação automática. Pedido pendente com referência do
        // gateway → pergunta ao gateway (no máximo 1x a cada 15s) se foi
        // pago; se sim, aprova e ativa o plano sozinho.
        if ($ord['status'] === 'pending' && !empty($ord['gateway_ref']) && in_array($ord['gateway'], ['mp', 'lynx', 'efi', 'asaas', 'nupay', 'infinity', 'picpay'], true)) {
            $last = $ord['gateway_checked_at'] ?? null;
            $due = !$last || (time() - strtotime((string)$last)) >= 15;
            if ($due) {
                $pdo->prepare("UPDATE orders SET gateway_checked_at = NOW() WHERE id = ?")->execute([$orderId]);
                if (gateway_paid_status($ord['gateway'], $settings, (string)$ord['gateway_ref'])) {
                    approve_order_auto($pdo, $ord, $settings);
                    $ord['status'] = 'approved';
                }
            }
        }
        echo json_encode(['success' => true, 'status' => $ord['status']]);
        break;

    // ---------- actions NOFLIX (JSON; não alteram as actions existentes) ----------
    case 'me':
        // GET, sem login obrigatório.
        $meUser = current_user($pdo);
        // tudo51 (B5): plano do usuário com telas — o app consome
        // `me.plan.screens` para exibir "N telas".
        $mePlan = null;
        if ($meUser && !empty($meUser['plan_id'])) {
            $mePlanStmt = $pdo->prepare("SELECT id, name, screens FROM plans WHERE id = ? LIMIT 1");
            $mePlanStmt->execute([(int)$meUser['plan_id']]);
            $mePlanRow = $mePlanStmt->fetch();
            if ($mePlanRow) $mePlan = ['id' => (int)$mePlanRow['id'], 'name' => $mePlanRow['name'], 'screens' => (int)($mePlanRow['screens'] ?? 1)];
        }
        echo json_encode([
            'loggedIn' => $meUser !== null,
            // tudo51 (B5): a sessão tinha user_id mas o token não existe
            // mais em user_sessions — outro aparelho entrou e a expulsou
            // (limite de telas do plano) ou houve logout. O app mostra a
            // mensagem e volta ao login.
            'sessionEnded' => !empty($GLOBALS['session_token_mismatch']),
            'user' => $meUser ? api_public_user($pdo, $meUser) : null,
            'plan' => $mePlan,
            'canWatch' => user_can_watch($meUser),
            // Suporte (contato do admin): público, é o botão "Suporte" do app.
            'support' => [
                'whatsapp' => trim((string)($settings['support_whatsapp'] ?? '')),
                'telegram' => trim((string)($settings['support_telegram'] ?? '')),
            ],
            // Notificação de título quebrado (tudo29): SÓ um booleano — o
            // token do bot NUNCA sai do servidor. O app mostra o botão
            // "Avisar que não funcionou" na tela de erro de reprodução só
            // quando o dono configurou token + chat ID no admin.
            'reportBroken' => trim((string)($settings['telegram_notify_token'] ?? '')) !== '' && trim((string)($settings['telegram_notify_chat_id'] ?? '')) !== '',
            // tudo42: gateway de pagamento ativo — o checkout pede o CPF
            // quando é NuPay ou PicPay (os dois exigem o CPF do cliente).
            'paymentGateway' => (string)($settings['payment_gateway'] ?? 'mp'),
        ]);
        break;

    case 'report_broken':
        // POST — cliente logado avisa que um título não tocou; o dono
        // recebe no Telegram (token + chat ID do admin, aba Servidor
        // Sigma, seção Notificações Telegram).
        // Segurança: o token NUNCA aparece na resposta nem no log; só
        // usuário logado passa; 1 aviso por título por sessão (a chave
        // fica na $_SESSION — a sessão foi fechada no topo do arquivo,
        // por isso ela é reaberta aqui, como o adult_unlock faz).
        if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
            api_auth_error('Método inválido.', 405);
            break;
        }
        api_require_login();
        $repUser = current_user($pdo);
        if (!$repUser) api_error('Login necessário.', 401);
        $repToken = trim((string)($settings['telegram_notify_token'] ?? ''));
        $repChat = trim((string)($settings['telegram_notify_chat_id'] ?? ''));
        if ($repToken === '' || $repChat === '') {
            echo json_encode(['ok' => false, 'error' => 'not_configured']);
            break;
        }
        $repTitle = trim((string)api_post_field('title', ''));
        $repKind = api_post_field('kind', 'movie') === 'series' ? 'series' : 'movie';
        $repYear = intval(api_post_field('year', 0));
        $repPanelId = intval(api_post_field('panel_id', 0));
        $repSeason = intval(api_post_field('season', 0));
        $repEpisode = intval(api_post_field('episode', 0));
        if ($repTitle === '') {
            api_auth_error('Título não informado.', 400);
            break;
        }
        $repKey = $repKind . ':' . ($repPanelId > 0 ? (string)$repPanelId : md5($repTitle . '|' . $repYear)) . ($repKind === 'series' && $repSeason > 0 ? ':S' . $repSeason . 'E' . $repEpisode : '');
        if (session_status() !== PHP_SESSION_ACTIVE) session_start();
        if (!isset($_SESSION['reported_broken']) || !is_array($_SESSION['reported_broken'])) $_SESSION['reported_broken'] = [];
        if (!empty($_SESSION['reported_broken'][$repKey])) {
            session_write_close();
            echo json_encode(['ok' => true, 'already' => true]);
            break;
        }
        // Mensagem para o dono: nome do título, tipo, ano, quem reportou
        // (perfil + e-mail da conta logada) e a data/hora do aviso.
        $repLabel = $repKind === 'series' ? 'série' : 'filme';
        $repWhat = $repTitle . ($repYear > 0 ? ' (' . $repYear . ', ' . $repLabel . ')' : ' (' . $repLabel . ')');
        if ($repKind === 'series' && $repSeason > 0 && $repEpisode > 0) {
            $repWhat = $repTitle . ' — S' . $repSeason . ' E' . $repEpisode . ($repYear > 0 ? ' (' . $repYear . ', série)' : ' (série)');
        }
        $repName = trim((string)($repUser['name'] ?? ''));
        $repEmail = trim((string)($repUser['email'] ?? ''));
        $repText = "🎬 Título não funcionou: " . $repWhat . "\n👤 Reportado por: " . ($repName !== '' ? $repName : 'cliente') . " (" . $repEmail . ")\n🕐 " . date('d/m/Y H:i');
        // tudo35: envio IGUAL ao bot de notificações do dono (bot.py,
        // enviar_telegram_notificacao): mesmo endpoint, POST form-encoded,
        // parse_mode=HTML + disable_web_page_preview. O texto é escapado
        // para HTML — título/nome podem ter "&" ou "<", e sem escape o
        // Telegram devolve 400 com parse_mode=HTML.
        // tudo35: envio IGUAL ao bot de notificações do dono (bot.py,
        // enviar_telegram_notificacao): mesmo endpoint, POST form-encoded,
        // parse_mode=HTML + disable_web_page_preview. O texto é escapado
        // para HTML — título/nome podem ter "&" ou "<", e sem escape o
        // Telegram devolve 400 com parse_mode=HTML.
        $repTextHtml = htmlspecialchars($repText, ENT_QUOTES, 'UTF-8');
        // tudo36: envia ao Telegram — tenta com parse_mode=HTML (igual ao
        // bot); se o Telegram recusar o HTML (HTTP 400), tenta de novo
        // como TEXTO PURO (sem parse_mode). A entrega importa mais que a
        // formatação: um 400 de parse nunca mais pode deixar o dono sem o
        // aviso. O detalhe do erro volta na resposta (sem o token) para o
        // diagnóstico no teste ao vivo (aba Network): 401 = token
        // inválido, 403 = bot bloqueado/chat não encontrado, 400 = pedido
        // recusado. O token vai só na URL da chamada servidor→Telegram —
        // nunca em resposta, log ou front.
        $repSendTelegram = function (string $text, bool $html) use ($repToken, $repChat): array {
            $fields = ['chat_id' => $repChat, 'text' => $text, 'disable_web_page_preview' => 'true'];
            if ($html) $fields['parse_mode'] = 'HTML';
            $ch = curl_init();
            curl_setopt($ch, CURLOPT_URL, 'https://api.telegram.org/bot' . $repToken . '/sendMessage');
            curl_setopt($ch, CURLOPT_POST, true);
            curl_setopt($ch, CURLOPT_POSTFIELDS, http_build_query($fields));
            curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
            curl_setopt($ch, CURLOPT_TIMEOUT, 10);
            curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 5);
            $resp = curl_exec($ch);
            $http = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
            $err = curl_error($ch);
            curl_close($ch);
            $sent = $resp !== false && $http === 200;
            $detail = '';
            if ($resp !== false && $resp !== '') {
                $dec = json_decode((string)$resp, true);
                if ($sent) $sent = !empty($dec['ok']);
                if (is_array($dec) && !empty($dec['description'])) $detail = (string)$dec['description'];
            }
            return ['sent' => $sent, 'http' => $http, 'err' => $err, 'detail' => $detail];
        };
        $repRes = $repSendTelegram($repTextHtml, true);
        $repTriedPlain = false;
        if (!$repRes['sent'] && $repRes['http'] === 400) {
            // HTML recusado — reenvia como texto puro (o texto original,
            // sem escape HTML).
            $repRes = $repSendTelegram($repText, false);
            $repTriedPlain = true;
        }
        $repSent = $repRes['sent'];
        $repHttp = $repRes['http'];
        $repErr = $repRes['err'];
        $repDetail = $repRes['detail'];
        if ($repSent) {
            // Só marca como enviado quando o Telegram confirmou — se a
            // entrega falhar, o cliente pode tentar de novo (a notificação
            // nunca chegou ao dono).
            $_SESSION['reported_broken'][$repKey] = time();
            session_write_close();
            echo json_encode(['ok' => true]);
        } else {
            session_write_close();
            // Sem o token e sem o chat ID no log: só o código HTTP/erro cURL.
            error_log('report_broken: falha ao enviar para o Telegram (HTTP ' . $repHttp . ($repErr !== '' ? ', cURL: ' . $repErr : '') . ($repDetail !== '' ? ', Telegram: ' . $repDetail : '') . ($repTriedPlain ? ', tentou texto puro' : '') . ')');
            echo json_encode(['ok' => false, 'error' => 'send_failed', 'http' => $repHttp, 'detail' => $repDetail]);
        }
        break;

    case 'login':
        // POST email + password. Mensagem genérica: nunca revela se o
        // e-mail existe. A sessão foi fechada (session_write_close) antes
        // das chamadas lentas ao painel, por isso ela é reaberta aqui
        // para a trava de login e para gravar $_SESSION.
        if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
            api_auth_error('Método inválido.', 405);
            break;
        }
        if (session_status() !== PHP_SESSION_ACTIVE) session_start();
        // tudo21: a trava é por e-mail (no banco) — lê o e-mail ANTES de
        // checar, senão não há como saber qual conta está travada.
        $loginEmail = trim((string)api_post_field('email'));
        $loginPass = (string)api_post_field('password');
        $lockMsg = login_throttle_check($pdo, $loginEmail);
        if ($lockMsg !== '') {
            session_write_close();
            api_auth_error($lockMsg, 429);
            break;
        }
        $loginUser = null;
        if ($loginEmail !== '' && $loginPass !== '') {
            $stmt = $pdo->prepare("SELECT * FROM users WHERE email = ? LIMIT 1");
            $stmt->execute([$loginEmail]);
            $loginUser = $stmt->fetch() ?: null;
        }
        if ($loginUser && password_verify($loginPass, $loginUser['password'])) {
            login_throttle_reset($pdo, $loginEmail);
            session_regenerate_id(true);
            $_SESSION['user_id'] = (int)$loginUser['id'];
            $_SESSION['user_name'] = $loginUser['name'];
            $_SESSION['user_email'] = $loginUser['email'];
            $_SESSION['user_role'] = $loginUser['role'];
            // Sessão única (tudo20): este login invalida qualquer sessão
            // antiga da mesma conta (outro aparelho).
            // Trava de telas (01/12): se as telas estão ocupadas por
            // aplicativo, o login é BLOQUEADO (mint devolve false).
            $newToken = mint_session_token($pdo, (int)$loginUser['id']);
            if ($newToken === false) {
                unset($_SESSION['user_id'], $_SESSION['user_name'], $_SESSION['user_email'], $_SESSION['user_role'], $_SESSION['session_token']);
                session_write_close();
                api_auth_error('Este e-mail já está em uso em outro aparelho. Feche o outro aparelho e tente de novo.', 403);
            } else {
                $_SESSION['session_token'] = $newToken;
                // tudo55: login persistente — emite o token lembrar-de-mim
                // (cookie de 30 dias) para esta sessão.
                mint_remember_token($pdo, (int)$loginUser['id'], $_SESSION['session_token']);
                unset($_SESSION['profile_id'], $_SESSION['profile_name'], $_SESSION['profile_kids'], $_SESSION['adult_ok']);
                $loginPayload = api_public_user($pdo, $loginUser);
                $loginCanWatch = user_can_watch($loginUser);
                session_write_close();
                echo json_encode(['ok' => true, 'user' => $loginPayload, 'canWatch' => $loginCanWatch]);
            }
        } else {
            // tudo22: a 5ª falha já trava — devolve a mensagem de bloqueio
            // nela, não só na 6ª tentativa.
            $justLocked = login_throttle_fail($pdo, $loginEmail);
            session_write_close();
            if ($justLocked !== '') {
                api_auth_error($justLocked, 429);
            } else {
                api_auth_error('E-mail ou senha inválidos.', 401);
            }
        }
        break;

    case 'logout':
        // POST: destrói a sessão e o cookie de sessão.
        if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
            api_auth_error('Método inválido.', 405);
            break;
        }
        if (session_status() !== PHP_SESSION_ACTIVE) session_start();
        // tudo51 (B5): apaga a linha desta sessão em user_sessions — sem
        // isso o token continuaria válido até o próximo login expulsá-lo.
        $loUserId = isset($_SESSION['user_id']) ? (int)$_SESSION['user_id'] : 0;
        $loToken = (string)($_SESSION['session_token'] ?? '');
        if ($loUserId > 0) revoke_session_token($pdo, $loUserId, $loToken);
        // tudo55: apaga o cookie lembrar-de-mim do navegador — o token no
        // banco já morreu em revoke_session_token(). Sem isso o próximo
        // `me` restauraria a sessão que o usuário acabou de encerrar.
        clear_remember_cookie();
        $_SESSION = [];
        if (ini_get('session.use_cookies')) {
            $params = session_get_cookie_params();
            setcookie(session_name(), '', time() - 42000, $params['path'], $params['domain'], $params['secure'], $params['httponly']);
        }
        session_destroy();
        echo json_encode(['ok' => true]);
        break;

    case 'plans':
        // GET, público: planos ativos ordenados por preço.
        $planStmt = $pdo->query("SELECT id, name, price, duration_days, screens, is_recommended FROM plans WHERE active = 1 ORDER BY price ASC");
        $planList = [];
        foreach ($planStmt->fetchAll() as $p) {
            $planList[] = [
                'id' => (int)$p['id'],
                'name' => $p['name'],
                'price' => (float)$p['price'],
                'duration_days' => (int)$p['duration_days'],
                'screens' => (int)($p['screens'] ?? 1),
                'is_recommended' => (bool)$p['is_recommended'],
            ];
        }
        echo json_encode(['plans' => $planList]);
        break;

    case 'register':
        // POST name + email + password (+ whatsapp opcional, ref opcional).
        // tudo37: cadastro NÃO dá acesso — status 'expired' e sem
        // validade (mesmo comportamento do cadastro de login.php). Só o
        // pagamento (pedido aprovado no admin) ou o admin ativam a conta
        // (status 'active' + expires_at). referral_code único ('MINE' +
        // 8 hex) e sessão iniciada em caso de sucesso.
        if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
            api_auth_error('Método inválido.', 405);
            break;
        }
        $regName = trim((string)api_post_field('name'));
        $regEmail = trim((string)api_post_field('email'));
        $regPass = (string)api_post_field('password');
        $regWa = trim((string)api_post_field('whatsapp'));
        $regRef = trim((string)api_post_field('ref'));
        if ($regName === '' || $regEmail === '' || strlen($regPass) < 6) {
            api_auth_error('Preencha nome, um e-mail válido e uma senha com no mínimo 6 caracteres.', 400);
            break;
        }
        if (!filter_var($regEmail, FILTER_VALIDATE_EMAIL)) {
            api_auth_error('E-mail inválido.', 400);
            break;
        }
        $stmt = $pdo->prepare("SELECT id FROM users WHERE email = ? LIMIT 1");
        $stmt->execute([$regEmail]);
        if ($stmt->fetch()) {
            api_auth_error('Este e-mail já está cadastrado. Faça login.', 400);
            break;
        }
        $referredBy = null;
        if ($regRef !== '') {
            $stmt = $pdo->prepare("SELECT id FROM users WHERE referral_code = ? LIMIT 1");
            $stmt->execute([$regRef]);
            $referredBy = $stmt->fetchColumn() ?: null;
        }
        do {
            $myRef = 'MINE' . strtoupper(substr(bin2hex(random_bytes(4)), 0, 8));
            $stmt = $pdo->prepare("SELECT id FROM users WHERE referral_code = ? LIMIT 1");
            $stmt->execute([$myRef]);
        } while ($stmt->fetch());
        $regHash = password_hash($regPass, PASSWORD_DEFAULT);
        $pdo->prepare("INSERT INTO users (name, email, password, whatsapp, role, status, expires_at, referral_code, referred_by) VALUES (?, ?, ?, ?, 'client', 'expired', ?, ?, ?)")->execute([$regName, $regEmail, $regHash, $regWa !== '' ? $regWa : null, null, $myRef, $referredBy]);
        $newId = (int)$pdo->lastInsertId();
        $stmt = $pdo->prepare("SELECT * FROM users WHERE id = ? LIMIT 1");
        $stmt->execute([$newId]);
        $newUser = $stmt->fetch();
        if (session_status() !== PHP_SESSION_ACTIVE) session_start();
        session_regenerate_id(true);
        $_SESSION['user_id'] = $newId;
        $_SESSION['user_name'] = $regName;
        $_SESSION['user_email'] = $regEmail;
        $_SESSION['user_role'] = 'client';
        $newToken = mint_session_token($pdo, (int)$newId);
        // Cadastro novo: não há sessões, o mint não bloqueia — a guarda
        // é só defensiva.
        $_SESSION['session_token'] = ($newToken === false) ? '' : $newToken;
        // tudo55: login persistente — emite o token lembrar-de-mim
        // (cookie de 30 dias) para esta sessão.
        mint_remember_token($pdo, (int)$newId, $_SESSION['session_token']);
        unset($_SESSION['profile_id'], $_SESSION['profile_name'], $_SESSION['profile_kids'], $_SESSION['adult_ok']);
        $regPayload = api_public_user($pdo, $newUser);
        $regCanWatch = user_can_watch($newUser);
        session_write_close();
        echo json_encode(['ok' => true, 'user' => $regPayload, 'canWatch' => $regCanWatch]);
        break;

    default:
        echo json_encode(['error' => true, 'message' => 'Ação não informada ou inválida.']);
        break;
}
?>
