<?php
/**
 * CinePlus - Cron de aprovação de pedidos pendentes (tudo51/B3)
 *
 * POR QUE EXISTE: o polling de confirmação do pagamento só roda enquanto
 * a tela de planos está aberta no navegador do cliente. Se ele paga no app
 * do banco e fecha a aba antes de o polling ver o `approved`, o pedido
 * fica `pending` para sempre — cobrança paga órfã, sem acesso liberado.
 * Este cron pergunta ao gateway (gateway_paid_status) por todo pedido
 * pending com referência das últimas 24h e aprova os pagos
 * (approve_order_auto) — o mesmo caminho do order_status.
 *
 * USO (crontab — a cada 5 min):
 *   */5 * * * * php /caminho/para/php-backend/cron-approve-pending.php
 *
 * O container PHP NÃO roda cron sozinho: o agendamento é passo de deploy —
 * cron no host (docker exec no container php) ou um serviço próprio no
 * docker-compose. Sem o agendamento, nada muda: o polling da tela de
 * planos e a action my_pending_order continuam sendo a retomada.
 *
 * SÓ CLI: chamado por HTTP devolve 403.
 */

// Trava CLI — nunca roda pelo navegador.
if (php_sapi_name() !== 'cli') {
    http_response_code(403);
    die('Somente via CLI (cron).');
}

// Reaproveita gateway_paid_status() + approve_order_auto() de api.php.
// O require roda o switch de api.php com ação vazia (default = só um JSON
// de "ação inválida"); o output buffer engole essa saída para o log do
// cron ficar limpo.
ob_start();
require_once __DIR__ . '/api.php';
ob_end_clean();

$settings = get_settings($pdo);
$gateways = ['mp', 'lynx', 'efi', 'asaas', 'nupay', 'infinity', 'picpay'];
$stmt = $pdo->prepare("SELECT * FROM orders WHERE status = 'pending' AND gateway_ref <> '' AND created_at >= DATE_SUB(NOW(), INTERVAL 24 HOUR) ORDER BY created_at ASC");
$stmt->execute();
$orders = $stmt->fetchAll();
$checked = 0;
$approved = 0;
foreach ($orders as $ord) {
    if (!in_array($ord['gateway'], $gateways, true)) continue;
    $checked++;
    try {
        $paid = gateway_paid_status($ord['gateway'], $settings, (string)$ord['gateway_ref']);
        $pdo->prepare("UPDATE orders SET gateway_checked_at = NOW() WHERE id = ?")->execute([(int)$ord['id']]);
        if ($paid && approve_order_auto($pdo, $ord, $settings)) {
            $approved++;
            error_log('cron-approve-pending: pedido ' . (int)$ord['id'] . ' aprovado (gateway ' . $ord['gateway'] . ').');
        }
    } catch (Throwable $e) {
        error_log('cron-approve-pending: pedido ' . (int)$ord['id'] . ' erro: ' . $e->getMessage());
    }
}
error_log('cron-approve-pending: verificados=' . $checked . ' aprovados=' . $approved . ' (janela 24h).');
