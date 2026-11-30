<?php
/**
 * CinePlus — ponte "Ativar minha TV" (ativação automática de MAC no painel IBO).
 *
 * GET  /php/ibo-shim/activate.php
 *   → status da conta: { ok, loggedIn, canWatch, planName, expiresAt,
 *     screensLimit, screensUsed, macs: [{ mac, expireDate, active }] }
 * POST /php/ibo-shim/activate.php  { "mac": "AA:BB:CC:DD:EE:FF" }
 *   → ativa o MAC no painel IBO com uma linha do pool `ibo_lines` e
 *     registra em `ibo_activations`. Exige login + plano ativo
 *     (user_can_watch — mesma regra do site e do shim).
 *
 * Regras:
 * - limite de MACs ativos = telas do plano (plans.screens: Quinzenal 1,
 *   Mensal 1, Anual 2 — lido do banco, nunca fixo no código)
 * - mesmo MAC pelo mesmo usuário = REATIVAÇÃO: reutiliza a linha já
 *   entregue e só atualiza a validade no painel (não consome linha nova)
 * - MAC de outro usuário = 409 mac-taken (não sobrescreve)
 * - pool vazio = 503 pool-empty (o dono adiciona linhas — ver ACTIVATE.md)
 * - se o painel falhar depois de reservar uma linha nova, a linha é
 *   devolvida ao pool (não queima linha à toa)
 * - a validade do MAC no painel = validade do plano do cliente; quando o
 *   plano renova, o cliente reativa na página e a validade atualiza
 *
 * Env (Coolify, serviço PHP do NOFLIX):
 * - IBO_ACTIVATE_SECRET (obrigatória, mesmo valor do painel IBO)
 * - IBO_PANEL_BASE_URL (opcional, padrão https://paineis.cineplus.shop)
 *
 * NUNCA registra senha (da linha Xtream) nem o segredo em log.
 */
require_once __DIR__ . '/../config.php';

header('Content-Type: application/json; charset=utf-8');

function ibo_act_fail($code, $error) {
    http_response_code($code);
    echo json_encode(['ok' => false, 'error' => $error]);
    exit;
}

function ibo_act_normalize_mac($raw) {
    $hex = preg_replace('/[^0-9A-Fa-f]/', '', (string)$raw);
    if ($hex === null || !ctype_xdigit($hex)) return null;
    $len = strlen($hex);
    // 12 hex = MAC tradicional (6 pares); 16 hex = MAC que o app mostra
    // (derivado do Android ID, 8 pares). O getappuser do painel deriva o
    // MAC do Android ID e é esse formato que aparece na tela do app —
    // aceitar só 12 rejeitaria todo aparelho real. Aceita 12–16 (15 =
    // Android ID com zero à esquerda cortado). A formatação replica a do
    // getappuser (":" a cada 2 caracteres).
    if ($len < 12 || $len > 16) return null;
    $hex = strtoupper($hex);
    return implode(':', str_split($hex, 2));
}

function ibo_act_ensure_schema($pdo) {
    $pdo->exec("CREATE TABLE IF NOT EXISTS ibo_lines ("
        . "id INT AUTO_INCREMENT PRIMARY KEY,"
        . "server_url VARCHAR(255) NOT NULL DEFAULT '',"
        . "username VARCHAR(100) NOT NULL,"
        . "password VARCHAR(100) NOT NULL,"
        . "status VARCHAR(10) NOT NULL DEFAULT 'free',"
        . "assigned_mac VARCHAR(23) NULL,"
        . "assigned_email VARCHAR(255) NULL,"
        . "assigned_at DATETIME NULL,"
        . "created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,"
        . "UNIQUE KEY uq_ibo_lines_username (username),"
        . "INDEX idx_ibo_lines_status (status)"
        . ") ENGINE=InnoDB");
    $pdo->exec("CREATE TABLE IF NOT EXISTS ibo_activations ("
        . "id INT AUTO_INCREMENT PRIMARY KEY,"
        . "user_id INT NOT NULL,"
        . "email VARCHAR(255) NOT NULL,"
        . "mac VARCHAR(23) NOT NULL,"
        . "line_id INT NULL,"
        . "expire_date DATE NOT NULL,"
        . "created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,"
        . "updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,"
        . "UNIQUE KEY uq_ibo_activations_mac (mac),"
        . "INDEX idx_ibo_activations_user (user_id)"
        . ") ENGINE=InnoDB");
    // Tabelas criadas antes da correção tinham VARCHAR(17) (só 6 pares);
    // o MAC do app tem 8 pares (23 caracteres). Alarga sem recriar.
    $pdo->exec("ALTER TABLE ibo_lines MODIFY COLUMN assigned_mac VARCHAR(23) NULL");
    $pdo->exec("ALTER TABLE ibo_activations MODIFY COLUMN mac VARCHAR(23) NOT NULL");
}

function ibo_act_panel_base() {
    $base = getenv('IBO_PANEL_BASE_URL');
    if ($base === false || trim((string)$base) === '') $base = 'https://paineis.cineplus.shop';
    return rtrim(trim((string)$base), '/');
}

function ibo_act_panel_secret() {
    $s = getenv('IBO_ACTIVATE_SECRET');
    if ($s === false || $s === '') $s = isset($_SERVER['IBO_ACTIVATE_SECRET']) ? (string)$_SERVER['IBO_ACTIVATE_SECRET'] : '';
    return $s;
}

// Chama a/activate.php no painel IBO. Devolve ['ok'=>true] ou
// ['ok'=>false, 'error'=><codigo>]. Nunca loga senha nem segredo.
function ibo_act_panel_activate($mac, $line, $serverUrl, $expireDate) {
    $secret = ibo_act_panel_secret();
    if ($secret === '') return ['ok' => false, 'error' => 'activate-secret-missing'];
    $url = ibo_act_panel_base() . '/a/activate.php';
    $payload = json_encode([
        'mac' => $mac,
        'username' => $line['username'],
        'password' => $line['password'],
        'server_url' => $serverUrl,
        'expire_date' => $expireDate,
        'title' => 'CinePlus',
    ]);
    $ch = curl_init();
    curl_setopt($ch, CURLOPT_URL, $url);
    curl_setopt($ch, CURLOPT_POST, true);
    curl_setopt($ch, CURLOPT_POSTFIELDS, $payload);
    curl_setopt($ch, CURLOPT_HTTPHEADER, ['Content-Type: application/json', 'X-Ibo-Activate-Secret: ' . $secret]);
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 5);
    curl_setopt($ch, CURLOPT_TIMEOUT, 15);
    curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, false);
    curl_setopt($ch, CURLOPT_SSL_VERIFYHOST, false);
    $body = curl_exec($ch);
    $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $err = curl_error($ch);
    curl_close($ch);
    if ($body === false || $err !== '') return ['ok' => false, 'error' => 'panel-error'];
    $data = json_decode((string)$body, true);
    if (!is_array($data) || empty($data['ok'])) {
        return ['ok' => false, 'error' => isset($data['error']) ? (string)$data['error'] : 'panel-error'];
    }
    return ['ok' => true];
}

function ibo_act_active_macs($pdo, $userId) {
    $macs = [];
    try {
        $ms = $pdo->prepare("SELECT mac, expire_date FROM ibo_activations WHERE user_id = ? ORDER BY created_at DESC");
        $ms->execute([intval($userId)]);
        $today = date('Y-m-d');
        foreach ($ms->fetchAll() as $r) {
            $macs[] = ['mac' => $r['mac'], 'expireDate' => $r['expire_date'], 'active' => ($r['expire_date'] >= $today)];
        }
    } catch (Throwable $e) {
        $macs = [];
    }
    return $macs;
}

// ---- auth: sessão do site (mesmo padrão do stream.php) ----
$user = current_user($pdo);
// Libera a trava da sessão: sem isso, enquanto esta requisição roda, outros
// cliques do usuário ficam esperando.
session_write_close();

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

if ($method === 'GET') {
    if (!$user) ibo_act_fail(401, 'not-logged-in');
    ibo_act_ensure_schema($pdo);
    $canWatch = user_can_watch($user);
    $limit = user_screens_limit($pdo, (int)$user['id']);
    $planName = null;
    try {
        $ps = $pdo->prepare("SELECT name FROM plans WHERE id = ? LIMIT 1");
        $ps->execute([intval($user['plan_id'] ?? 0)]);
        $planName = $ps->fetchColumn() ?: null;
    } catch (Throwable $e) {
        $planName = null;
    }
    $macs = ibo_act_active_macs($pdo, (int)$user['id']);
    $used = 0;
    foreach ($macs as $m) { if ($m['active']) $used++; }
    echo json_encode([
        'ok' => true,
        'loggedIn' => true,
        'canWatch' => $canWatch,
        'planName' => $planName,
        'expiresAt' => $user['expires_at'] ?? null,
        'screensLimit' => $limit,
        'screensUsed' => $used,
        'macs' => $macs,
    ]);
    exit;
}

if ($method !== 'POST') ibo_act_fail(405, 'method-not-allowed');

if (!$user) ibo_act_fail(401, 'not-logged-in');
if (!user_can_watch($user)) ibo_act_fail(403, 'plan-inactive');

$body = json_decode((string)file_get_contents('php://input'), true);
if (!is_array($body)) ibo_act_fail(400, 'invalid-body');
$mac = ibo_act_normalize_mac(isset($body['mac']) ? $body['mac'] : '');
if ($mac === null) ibo_act_fail(400, 'invalid-mac');

$expireDate = date('Y-m-d', strtotime((string)($user['expires_at'] ?? '')));
if ($expireDate === '1970-01-01' || $expireDate < date('Y-m-d')) ibo_act_fail(403, 'plan-inactive');

ibo_act_ensure_schema($pdo);
$limit = user_screens_limit($pdo, (int)$user['id']);

// MAC já ativado por alguém?
$existing = null;
try {
    $es = $pdo->prepare("SELECT * FROM ibo_activations WHERE mac = ? LIMIT 1");
    $es->execute([$mac]);
    $existing = $es->fetch() ?: null;
} catch (Throwable $e) {
    ibo_act_fail(500, 'db-error');
}

$line = null;
$lineId = null;
$claimedNew = false;
if ($existing) {
    if ((int)$existing['user_id'] !== (int)$user['id']) ibo_act_fail(409, 'mac-taken');
    $lineId = (int)$existing['line_id'];
    $ls = $pdo->prepare("SELECT * FROM ibo_lines WHERE id = ? LIMIT 1");
    $ls->execute([$lineId]);
    $line = $ls->fetch() ?: null;
    if (!$line) {
        error_log('ibo-activate: linha sumiu id=' . $lineId . ' mac=' . $mac);
        ibo_act_fail(500, 'line-missing');
    }
} else {
    // Limite de telas: só MACs com validade vigente contam.
    $cs = $pdo->prepare("SELECT COUNT(*) FROM ibo_activations WHERE user_id = ? AND expire_date >= CURDATE()");
    $cs->execute([(int)$user['id']]);
    if ((int)$cs->fetchColumn() >= $limit) ibo_act_fail(409, 'limit-reached');
    // Reserva a próxima linha livre (atômico: FOR UPDATE + UPDATE condicional).
    try {
        $pdo->beginTransaction();
        $fs = $pdo->prepare("SELECT id, server_url, username, password FROM ibo_lines WHERE status = 'free' ORDER BY id ASC LIMIT 1 FOR UPDATE");
        $fs->execute();
        $free = $fs->fetch() ?: null;
        if (!$free) {
            $pdo->rollBack();
            ibo_act_fail(503, 'pool-empty');
        }
        $us = $pdo->prepare("UPDATE ibo_lines SET status = 'used', assigned_mac = ?, assigned_email = ?, assigned_at = NOW() WHERE id = ? AND status = 'free'");
        $us->execute([$mac, $user['email'], (int)$free['id']]);
        if ($us->rowCount() !== 1) {
            $pdo->rollBack();
            ibo_act_fail(503, 'pool-empty');
        }
        $pdo->commit();
        $line = $free;
        $lineId = (int)$free['id'];
        $claimedNew = true;
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        error_log('ibo-activate: erro ao reservar linha mac=' . $mac);
        ibo_act_fail(503, 'pool-empty');
    }
}

// Servidor da linha (vazio = usa o sigma_url das settings).
$serverUrl = trim((string)($line['server_url'] ?? ''));
if ($serverUrl === '') {
    try {
        $settings = get_settings($pdo);
        $serverUrl = trim((string)($settings['sigma_url'] ?? ''));
    } catch (Throwable $e) {
        $serverUrl = '';
    }
}
if ($serverUrl === '') {
    if ($claimedNew) {
        try { $pdo->prepare("UPDATE ibo_lines SET status = 'free', assigned_mac = NULL, assigned_email = NULL, assigned_at = NULL WHERE id = ?")->execute([$lineId]); } catch (Throwable $e) {}
    }
    ibo_act_fail(503, 'no-server-url');
}

$res = ibo_act_panel_activate($mac, $line, $serverUrl, $expireDate);
if (empty($res['ok'])) {
    if ($claimedNew) {
        try { $pdo->prepare("UPDATE ibo_lines SET status = 'free', assigned_mac = NULL, assigned_email = NULL, assigned_at = NULL WHERE id = ?")->execute([$lineId]); } catch (Throwable $e) {}
    }
    error_log('ibo-activate: painel falhou mac=' . $mac . ' err=' . (isset($res['error']) ? $res['error'] : 'panel-error'));
    if (($res['error'] ?? '') === 'activate-secret-missing') ibo_act_fail(500, 'activate-secret-missing');
    ibo_act_fail(502, 'panel-error');
}

try {
    $pdo->prepare("INSERT INTO ibo_activations (user_id, email, mac, line_id, expire_date) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE line_id = VALUES(line_id), expire_date = VALUES(expire_date), updated_at = NOW()")
        ->execute([(int)$user['id'], $user['email'], $mac, $lineId, $expireDate]);
} catch (Throwable $e) {
    error_log('ibo-activate: erro ao gravar ativacao mac=' . $mac);
    ibo_act_fail(500, 'db-error');
}

$macs = ibo_act_active_macs($pdo, (int)$user['id']);
$used = 0;
foreach ($macs as $m) { if ($m['active']) $used++; }
error_log('ibo-activate: ok user=' . (int)$user['id'] . ' mac=' . $mac . ' expire=' . $expireDate . ' reused=' . ($claimedNew ? '0' : '1'));
echo json_encode([
    'ok' => true,
    'mac' => $mac,
    'expireDate' => $expireDate,
    'reused' => !$claimedNew,
    'screensUsed' => $used,
    'screensLimit' => $limit,
]);
