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
$_SESSION = [];
if (ini_get('session.use_cookies')) {
    $params = session_get_cookie_params();
    setcookie(session_name(), '', time() - 42000, $params['path'], $params['domain'], $params['secure'], $params['httponly']);
}
session_destroy();
$to = ($_GET['to'] ?? '') === 'admin' ? 'admin_login.php' : 'login.php';
header('Location: ' . $to);
exit;
