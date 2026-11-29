<?php
/**
 * CinePlus - Sair (logout)
 */
session_start();
// tudo51 (B5): revoga a linha da sessão em user_sessions antes de destruir
// a sessão PHP — sem isso o token continuaria contando no limite de telas
// até ser podado no próximo login. O logout nunca falha por causa disso.
$logoutUserId = $_SESSION['user_id'] ?? null;
$logoutToken = $_SESSION['session_token'] ?? null;
if ($logoutUserId && $logoutToken) {
    try {
        require_once __DIR__ . '/config.php';
        if (isset($pdo)) revoke_session_token($pdo, (int)$logoutUserId, (string)$logoutToken);
    } catch (Throwable $e) { /* logout não pode falhar por causa da revogação */ }
}
// tudo55: apaga o cookie lembrar-de-mim do navegador (a revogação no banco
// já aconteceu em revoke_session_token). O setcookie vai direto — este
// arquivo só inclui o config.php quando há sessão, e o logout não pode
// depender do banco. Os parâmetros são os mesmos do cookie emitido em
// config.php (REMEMBER_COOKIE_NAME): path '/', Secure, HttpOnly, SameSite=Lax.
setcookie('nf_remember', '', ['expires' => time() - 3600, 'path' => '/', 'secure' => true, 'httponly' => true, 'samesite' => 'Lax']);
$_SESSION = [];
if (ini_get('session.use_cookies')) {
    $params = session_get_cookie_params();
    setcookie(session_name(), '', time() - 42000, $params['path'], $params['domain'], $params['secure'], $params['httponly']);
}
session_destroy();
$to = ($_GET['to'] ?? '') === 'admin' ? 'admin_login.php' : 'login.php';
header('Location: ' . $to);
exit;
