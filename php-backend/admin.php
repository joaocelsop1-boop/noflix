<?php
/**
 * CinePlus - Painel Administrativo Completo
 */
require_once __DIR__ . '/config.php';

// CORRIGIDO: sem sessão demo automática — só entra quem logar em admin_login.php
require_admin();

// Testa um servidor de painel (player_api.php) e devolve o resultado.
// Usado pelo save_settings e pelo clear_cache: nunca trocar o servidor nem
// apagar o catálogo sem antes confirmar que o painel responde. O detalhe do
// erro distingue DNS/timeout (getaddrinfo) de HTTP 404 (sem painel instalado).
// $base já é a base pronta: o proxy (quando configurado) ou a URL do painel
// normalizada. O proxy preserva o caminho, então /player_api.php chega ao painel.
// $panelParam: "&panel=<url>" quando a base é o proxy — diz ao proxy QUAL
// painel testar. Sem ele, o proxy testaria o painel fixo dele (o antigo),
// e trocar a URL no campo não mudaria o resultado do teste.
function test_panel_server($base, $user, $pass, $panelParam = '') {
    $testUrl = rtrim($base, '/') . "/player_api.php?username=" . urlencode($user) . "&password=" . urlencode($pass) . $panelParam;
    $ch = curl_init();
    curl_setopt($ch, CURLOPT_URL, $testUrl);
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_USERAGENT, 'CinePlus-WebPlayer/1.0');
    curl_setopt($ch, CURLOPT_TIMEOUT, 10);
    curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 5);
    curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, false);
    curl_setopt($ch, CURLOPT_SSL_VERIFYHOST, false);
    $resp = curl_exec($ch);
    $http = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $cerr = curl_error($ch);
    curl_close($ch);
    $ok = false;
    if ($resp !== false && $http === 200) {
        $d = json_decode($resp, true);
        $ok = is_array($d) && !empty($d['user_info']['auth']);
    }
    if ($ok) return ['ok' => true, 'http' => $http, 'error' => ''];
    if ($http === 404) {
        $detail = 'Painel respondeu HTTP 404 — não há painel instalado nesse endereço (player_api.php não existe).';
    } elseif ($http > 0) {
        $detail = 'Painel respondeu HTTP ' . $http . '.';
    } elseif ($cerr !== '') {
        $detail = 'Falha ao conectar: ' . $cerr;
    } else {
        $detail = 'Sem conexão com o painel.';
    }
    return ['ok' => false, 'http' => $http, 'error' => $detail];
}

$msg = '';
$msgType = 'success';

$settings = get_settings($pdo);

// 1. Ações POST do Painel ADM
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    csrf_check();
    $action = $_POST['form_action'] ?? '';

    // Salvar configurações do Servidor Sigma
    if ($action === 'save_settings') {
        // A URL é normalizada: colar a URL completa do M3U (com /get.php?...),
        // com /player_api.php ou sem esquema não quebra mais as chamadas.
        $newUrl = normalize_panel_url(trim($_POST['sigma_url']));
        $newUser = trim($_POST['sigma_username']);
        $newPass = trim($_POST['sigma_password']);
        // Proxy do painel (opcional): quando o painel bloqueia o IP da Oracle,
        // as chamadas passam pelo proxy no cPanel (que o painel aceita).
        // A base do teste é o proxy (se preenchido) ou a URL do painel.
        $newProxy = trim($_POST['panel_proxy'] ?? '');
        $testBase = $newProxy !== '' ? rtrim($newProxy, '/') : $newUrl;
        // Garante a coluna panel_proxy no banco antigo (o CREATE TABLE novo já
        // a inclui; banco criado antes da coluna precisa deste ALTER).
        $col = $pdo->query("SHOW COLUMNS FROM settings LIKE 'panel_proxy'")->fetch();
        if (!$col) {
            $pdo->exec("ALTER TABLE settings ADD COLUMN panel_proxy VARCHAR(255) NOT NULL DEFAULT ''");
        }
        // Testa o servidor NOVO ANTES de salvar: se ele não responder, NADA
        // é salvo (nem a URL) e o catálogo antigo é mantido. Antes o UPDATE
        // rodava primeiro e a URL ruim sobrescrevia a boa — depois disso o
        // catálogo não tinha mais como reconstruir. Com proxy, o teste leva
        // ?panel=<URL nova> para o proxy testar o painel NOVO, não o antigo.
        $panelParam = $newProxy !== '' ? '&panel=' . urlencode($newUrl) : '';
        $test = test_panel_server($testBase, $newUser, $newPass, $panelParam);
        if ($test['ok']) {
            // Pagamentos (token/chave Pix) NÃO entram aqui: eles têm a aba
            // própria e o formulário próprio (save_payments), que salva
            // sempre — antes, o teste do painel descartava o token junto.
            $stmt = $pdo->prepare("UPDATE settings SET sigma_url = ?, sigma_username = ?, sigma_password = ?, panel_proxy = ?, affiliate_percent = ?, trial_hours = ? WHERE id = 1");
            $stmt->execute([
                $newUrl,
                $newUser,
                $newPass,
                $newProxy,
                intval($_POST['affiliate_percent']),
                intval($_POST['trial_hours']),
            ]);
            // Servidores do painel (tabela panel_servers): se existir uma
            // linha ativa, ela é a fonte do painel — espelha a URL/usuário/
            // senha nela também, senão o campo acima pareceria não salvar.
            try {
                $hasServers = $pdo->query("SHOW TABLES LIKE 'panel_servers'")->fetch();
                if ($hasServers) {
                    $active = $pdo->query("SELECT id FROM panel_servers WHERE is_active = 1 LIMIT 1")->fetch();
                    if ($active) {
                        $stmt = $pdo->prepare("UPDATE panel_servers SET url = ?, username = ?, password = ? WHERE id = ?");
                        $stmt->execute([$newUrl, $newUser, $newPass, (int)$active['id']]);
                    }
                }
            } catch (Throwable $e) {
                error_log('save_settings panel_servers: ' . $e->getMessage());
            }
            clear_catalog_cache(); // trocar de servidor invalida o catálogo em cache
            $msg = "Configurações do servidor Sigma atualizadas com sucesso!";
            if ($newUrl !== trim($_POST['sigma_url'])) {
                $msg .= ' (URL do painel corrigida para ' . $newUrl . '.)';
            }
        } else {
            $msgType = 'error';
            $msg = 'Servidor novo NÃO respondeu (' . $test['error'] . '). NADA foi salvo e o catálogo antigo foi mantido — confira a URL, o usuário e a senha do painel.';
        }
    }

    // Salvar pagamentos (aba Pagamentos) — SEMPRE salva, sem testar o painel
    // Sigma: o token do gateway não depende do painel, e era o teste do
    // painel que descartava o token quando o painel falhava ("coloquei os
    // dados mas o Pix não saiu para o cliente" — o token nunca tinha sido
    // salvo). Garante as colunas novas em bancos antigos.
    elseif ($action === 'save_payments') {
        $gw = $_POST['payment_gateway'] ?? 'mp';
        if ($gw === 'pagbank') $gw = 'picpay';
        if (!in_array($gw, ['mp', 'lynx', 'efi', 'asaas', 'manual', 'nupay', 'infinity', 'picpay'], true)) $gw = 'mp';
        $stmt = $pdo->prepare("UPDATE settings SET payment_gateway = ?, mp_access_token = ?, pix_key = ?, pix_fixed_code = ?, pix_fixed_qr = ?, pix_beneficiary = ?, lynx_api_key = ?, lynx_webhook_secret = ?, efi_client_id = ?, efi_client_secret = ?, efi_cert_path = ?, efi_cert_password = ?, efi_pix_description = ?, efi_sandbox = ?, asaas_api_key = ?, asaas_sandbox = ?, nupay_merchant_key = ?, nupay_merchant_token = ?, nupay_sandbox = ?, infinity_client_id = ?, infinity_client_secret = ?, picpay_token = ? WHERE id = 1");
        $stmt->execute([
            $gw,
            trim($_POST['mp_access_token'] ?? ''),
            trim($_POST['pix_key'] ?? ''),
            trim($_POST['pix_fixed_code'] ?? ''),
            trim($_POST['pix_fixed_qr'] ?? ''),
            trim($_POST['pix_beneficiary'] ?? ''),
            trim($_POST['lynx_api_key'] ?? ''),
            trim($_POST['lynx_webhook_secret'] ?? ''),
            trim($_POST['efi_client_id'] ?? ''),
            trim($_POST['efi_client_secret'] ?? ''),
            trim($_POST['efi_cert_path'] ?? ''),
            trim($_POST['efi_cert_password'] ?? ''),
            trim($_POST['efi_pix_description'] ?? '') !== '' ? mb_substr(trim($_POST['efi_pix_description']), 0, 140) : '',
            !empty($_POST['efi_sandbox']) ? 1 : 0,
            trim($_POST['asaas_api_key'] ?? ''),
            !empty($_POST['asaas_sandbox']) ? 1 : 0,
            trim($_POST['nupay_merchant_key'] ?? ''),
            trim($_POST['nupay_merchant_token'] ?? ''),
            !empty($_POST['nupay_sandbox']) ? 1 : 0,
            trim($_POST['infinity_client_id'] ?? ''),
            trim($_POST['infinity_client_secret'] ?? ''),
            trim($_POST['picpay_token'] ?? ''),
        ]);
        $msg = "Pagamentos salvos! Gateway ativo: " . strtoupper($gw) . ". Use o botão \"Testar\" para conferir a chave antes de mandar o cliente pagar.";
    }

    // Enviar certificado .p12 da Efí (aba Pagamentos, seção Efí) — o .p12
    // é convertido para PEM aqui mesmo (openssl_pkcs12_read) e SÓ o PEM
    // fica guardado, fora da raiz pública (efi_cert_dir(): /var/www/private,
    // com fallback no cache/ bloqueado pelo .htaccess). O .p12 original
    // nunca é salvo no servidor — ele só passa pela memória. O caminho do
    // PEM vai para settings.efi_cert_path e a senha para
    // settings.efi_cert_password. O upload NÃO troca o gateway ativo.
    elseif ($action === 'upload_efi_cert') {
        $up = $_FILES['efi_cert_file'] ?? null;
        $upPass = trim($_POST['efi_cert_password'] ?? '');
        if (!$up || ($up['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) {
            $msgType = 'error';
            $msg = 'Nenhum arquivo enviado. Escolha o arquivo .p12 baixado na Efí.';
        } elseif (strtolower(substr((string)($up['name'] ?? ''), -4)) !== '.p12' || (int)$up['size'] <= 0 || (int)$up['size'] > 2097152) {
            $msgType = 'error';
            $msg = 'Arquivo inválido: envie o certificado .p12 da Efí (até 2 MB).';
        } elseif (!function_exists('openssl_pkcs12_read')) {
            $msgType = 'error';
            $msg = 'O PHP do servidor não tem a extensão openssl — não dá para converter o certificado. Avise o suporte.';
        } else {
            $raw = file_get_contents((string)$up['tmp_name']);
            $certs = [];
            if ($raw === false || !openssl_pkcs12_read($raw, $certs, $upPass)) {
                $msgType = 'error';
                $msg = 'Não foi possível ler o .p12. Confira a senha do certificado (se ele tem senha, ela é obrigatória aqui) e envie o arquivo baixado na Efí.';
            } elseif (empty($certs['cert']) || empty($certs['pkey'])) {
                $msgType = 'error';
                $msg = 'O .p12 não trouxe o certificado e a chave privada. Gere um novo certificado na Efí e envie de novo.';
            } else {
                $pem = trim((string)$certs['cert']) . "\n" . trim((string)$certs['pkey']) . "\n";
                if (!empty($certs['extracerts']) && is_array($certs['extracerts'])) {
                    foreach ($certs['extracerts'] as $extra) $pem .= trim((string)$extra) . "\n";
                }
                $dir = efi_cert_dir();
                $pemPath = rtrim($dir, '/') . '/efi-cert.pem';
                if (file_put_contents($pemPath, $pem) === false) {
                    $msgType = 'error';
                    $msg = 'Não consegui gravar o certificado no servidor (sem permissão de escrita em ' . $dir . ').';
                } else {
                    @chmod($pemPath, 0600);
                    $stmt = $pdo->prepare("UPDATE settings SET efi_cert_path = ?, efi_cert_password = ? WHERE id = 1");
                    $stmt->execute([$pemPath, $upPass]);
                    $settings['efi_cert_path'] = $pemPath;
                    $settings['efi_cert_password'] = $upPass;
                    $msg = 'Certificado Efí enviado e convertido para PEM (guardado em ' . $pemPath . '). Já dá para testar e ativar a Efí como gateway — use o botão "Testar" antes de mandar o cliente pagar.';
                }
            }
        }
    }

    // Salvar suporte (seção Suporte na aba Servidor Sigma) — SEMPRE salva,
    // sem testar o painel: o contato não depende do painel, e o admin tem
    // que conseguir trocar o WhatsApp/Telegram mesmo com o painel fora do ar.
    // WhatsApp: só dígitos (com DDD). Telegram: sem "@" na frente.
    // Vazios = botão "Suporte" não aparece no app.
    elseif ($action === 'save_support') {
        $wa = preg_replace('/\D+/', '', trim($_POST['support_whatsapp'] ?? ''));
        $tg = ltrim(trim($_POST['support_telegram'] ?? ''), '@');
        $stmt = $pdo->prepare("UPDATE settings SET support_whatsapp = ?, support_telegram = ? WHERE id = 1");
        $stmt->execute([$wa, $tg]);
        $msg = "Suporte salvo! " . ($wa !== '' || $tg !== '' ? "O botão \"Suporte\" aparece no app (menu da conta e rodapé)." : "Sem contato preenchido, o botão \"Suporte\" não aparece no app.");
    }

    // Salvar notificação Telegram (seção Notificações Telegram na aba
    // Servidor Sigma) — SEMPRE salva, sem testar o painel: o token e o
    // chat ID não dependem do painel. Vazios = recurso desligado (o botão
    // "Avisar que não funcionou" não aparece no app). O token é segredo:
    // ele nunca é exibido em log nem devolvido em nenhuma resposta da API.
    elseif ($action === 'save_telegram_notify') {
        $ntToken = trim($_POST['telegram_notify_token'] ?? '');
        $ntChat = trim($_POST['telegram_notify_chat_id'] ?? '');
        $stmt = $pdo->prepare("UPDATE settings SET telegram_notify_token = ?, telegram_notify_chat_id = ? WHERE id = 1");
        $stmt->execute([$ntToken, $ntChat]);
        $msg = "Notificação Telegram salva! " . ($ntToken !== '' && $ntChat !== '' ? "Quando um título não tocar, o cliente vê o botão \"Avisar que não funcionou\" e você recebe a notificação no Telegram." : "Com token ou chat ID vazio, o botão não aparece no app.");
    }

    // Limpar cache do catálogo (força puxar tudo de novo do painel) — SÓ
    // apaga se o painel responder. Antes apagava sem checar: com o painel
    // fora do ar, o catálogo sumia e não tinha como reconstruir.
    elseif ($action === 'clear_cache') {
        $cur = get_settings($pdo);
        $curPanelParam = !empty($cur['panel_proxy']) ? '&panel=' . urlencode(normalize_panel_url($cur['sigma_url'] ?? '')) : '';
        $test = test_panel_server(panel_base_url($cur), $cur['sigma_username'], $cur['sigma_password'], $curPanelParam);
        if ($test['ok']) {
            clear_catalog_cache();
            $msg = "Cache do catálogo limpo! Recarregue o player para puxar tudo de novo do painel.";
        } else {
            $msgType = 'error';
            $msg = 'Painel não respondeu (' . $test['error'] . '). O cache antigo foi MANTIDO para o catálogo não sumir — verifique a URL/usuário/senha do painel e tente de novo.';
        }
    }

    // Criar novo cliente
    elseif ($action === 'create_client') {
        $name = trim($_POST['name']);
        $email = trim($_POST['email']);
        $pass = password_hash($_POST['password'], PASSWORD_DEFAULT);
        $whatsapp = trim($_POST['whatsapp']);
        $planId = !empty($_POST['plan_id']) ? intval($_POST['plan_id']) : null;
        $status = $_POST['status'] ?? 'active';
        if (!in_array($status, ['active', 'trial', 'blocked', 'expired'], true)) $status = 'active';
        // Duração do plano escolhido (o formulário não envia duration_days):
        // sem isso todo cliente criado aqui ganhava 30 dias, mesmo no Anual.
        $days = 30;
        if ($planId) {
            $pStmt = $pdo->prepare("SELECT duration_days FROM plans WHERE id = ? LIMIT 1");
            $pStmt->execute([$planId]);
            $planDays = $pStmt->fetchColumn();
            if ($planDays) $days = intval($planDays);
        }
        $expiresAt = date('Y-m-d H:i:s', strtotime("+$days days"));
        // código de indicação único (o rand() puro podia colidir com um existente)
        do {
            $refCode = 'MINE' . rand(1000, 9999);
            $chk = $pdo->prepare("SELECT id FROM users WHERE referral_code = ? LIMIT 1");
            $chk->execute([$refCode]);
        } while ($chk->fetch());

        try {
            $stmt = $pdo->prepare("INSERT INTO users (name, email, password, whatsapp, plan_id, expires_at, status, referral_code, role) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'client')");
            $stmt->execute([$name, $email, $pass, $whatsapp, $planId, $expiresAt, $status, $refCode]);
            $msg = "Cliente cadastrado com sucesso!";
        } catch (PDOException $e) {
            $msg = "Erro ao cadastrar cliente: e-mail já existente.";
            $msgType = "error";
        }
    }

    // Renovar cliente (+30 dias)
    elseif ($action === 'renew_client') {
        $id = intval($_POST['user_id']);
        $days = max(1, min(3650, intval($_POST['days'] ?? 30)));
        $stmt = $pdo->prepare("UPDATE users SET expires_at = DATE_ADD(GREATEST(NOW(), COALESCE(expires_at, NOW())), INTERVAL ? DAY), status = 'active' WHERE id = ?");
        $stmt->execute([$days, $id]);
        // Backfill: cliente aprovado antes do fix não tinha plan_id — completa
        // com o plano do pedido aprovado mais recente, para o menu mostrar
        // "Plano X · válido até ..." em vez de "Sem plano ativo".
        $bf = $pdo->prepare("SELECT plan_id FROM orders WHERE user_id = ? AND status = 'approved' ORDER BY approved_at DESC LIMIT 1");
        $bf->execute([$id]);
        $bfPlan = $bf->fetchColumn();
        if ($bfPlan) {
            $pdo->prepare("UPDATE users SET plan_id = ? WHERE id = ? AND plan_id IS NULL")->execute([(int)$bfPlan, $id]);
        }
        $msg = "Cliente renovado por mais $days dias com sucesso!";
    }

    // Bloquear / Desbloquear cliente
    elseif ($action === 'toggle_client_status') {
        $id = intval($_POST['user_id']);
        $current = $_POST['current_status'];
        $newStatus = ($current === 'blocked') ? 'active' : 'blocked';
        $stmt = $pdo->prepare("UPDATE users SET status = ? WHERE id = ?");
        $stmt->execute([$newStatus, $id]);
        $msg = "Status do cliente alterado para $newStatus!";
    }

    // Editar cliente (nome, e-mail, WhatsApp, plano, status, vencimento;
    // senha só muda se preencher uma nova)
    elseif ($action === 'edit_client') {
        $id = intval($_POST['user_id']);
        $name = trim($_POST['name']);
        $email = trim($_POST['email']);
        $whatsapp = trim($_POST['whatsapp']);
        $planId = !empty($_POST['plan_id']) ? intval($_POST['plan_id']) : null;
        $status = $_POST['status'] ?? 'active';
        if (!in_array($status, ['active', 'trial', 'blocked', 'expired'], true)) $status = 'active';
        $expiresAt = trim($_POST['expires_at'] ?? '');
        // Só edita cliente (nunca admin) e só aceita data válida.
        $role = $pdo->prepare("SELECT role FROM users WHERE id = ? LIMIT 1");
        $role->execute([$id]);
        if ($role->fetchColumn() !== 'client') {
            $msg = "Só é possível editar clientes.";
            $msgType = "error";
        } elseif ($expiresAt !== '' && strtotime($expiresAt) === false) {
            $msg = "Data de vencimento inválida.";
            $msgType = "error";
        } else {
            try {
                $sql = "UPDATE users SET name = ?, email = ?, whatsapp = ?, plan_id = ?, status = ?, expires_at = ? WHERE id = ? AND role = 'client'";
                $params = [$name, $email, $whatsapp, $planId, $status, ($expiresAt !== '' ? date('Y-m-d H:i:s', strtotime($expiresAt)) : null), $id];
                if (!empty($_POST['password'])) {
                    $sql = "UPDATE users SET name = ?, email = ?, whatsapp = ?, plan_id = ?, status = ?, expires_at = ?, password = ? WHERE id = ? AND role = 'client'";
                    $params = [$name, $email, $whatsapp, $planId, $status, ($expiresAt !== '' ? date('Y-m-d H:i:s', strtotime($expiresAt)) : null), password_hash($_POST['password'], PASSWORD_DEFAULT), $id];
                }
                $stmt = $pdo->prepare($sql);
                $stmt->execute($params);
                $msg = "Cliente atualizado com sucesso!";
            } catch (PDOException $e) {
                $msg = "Erro ao atualizar cliente: e-mail já existente.";
                $msgType = "error";
            }
        }
    }

    // Excluir cliente (pedidos, perfis, avaliações e comissões dele somem
    // junto pelo ON DELETE CASCADE do banco; admin nunca é excluído aqui)
    elseif ($action === 'delete_client') {
        $id = intval($_POST['user_id']);
        $stmt = $pdo->prepare("DELETE FROM users WHERE id = ? AND role = 'client'");
        $stmt->execute([$id]);
        if ($stmt->rowCount() > 0) {
            $msg = "Cliente excluído com sucesso!";
        } else {
            $msg = "Cliente não encontrado ou é um administrador.";
            $msgType = "error";
        }
    }

    // Liberar telas: apaga as sessões do cliente (site + APK/TV) para ele
    // poder entrar em outro aparelho na hora, sem esperar os 30 min de TTL
    // da trava de sessão. Não mexe no plano, no vencimento nem na senha.
    elseif ($action === 'clear_client_sessions') {
        $id = intval($_POST['user_id']);
        try {
            $stmt = $pdo->prepare("DELETE FROM user_sessions WHERE user_id = ?");
            $stmt->execute([$id]);
            $n = $stmt->rowCount();
            $msg = $n > 0 ? "Telas liberadas! $n sessão(ões) apagada(s) — o cliente já pode entrar em outro aparelho." : "Nenhuma sessão ativa para liberar.";
        } catch (PDOException $e) {
            $msg = "Não foi possível liberar as telas (tabela de sessões indisponível).";
            $msgType = "error";
        }
    }

    // Atualizar Plano
    elseif ($action === 'update_plan') {
        $planId = intval($_POST['plan_id']);
        $price = max(0, floatval($_POST['price']));
        $days = max(1, intval($_POST['duration_days']));
        $active = isset($_POST['active']) ? 1 : 0;
        $stmt = $pdo->prepare("UPDATE plans SET price = ?, duration_days = ?, active = ? WHERE id = ?");
        $stmt->execute([$price, $days, $active, $planId]);
        $msg = "Plano atualizado com sucesso!";
    }

    // Aprovar Pagamento Pix Manualmente
    elseif ($action === 'approve_order') {
        $orderId = intval($_POST['order_id']);
        $stmt = $pdo->prepare("SELECT o.*, p.duration_days FROM orders o JOIN plans p ON p.id = o.plan_id WHERE o.id = ?");
        $stmt->execute([$orderId]);
        $order = $stmt->fetch();

        if ($order && $order['status'] === 'pending') {
            // tudo51 (P2): ATÔMICO — igual ao approve_order_auto(): o UPDATE
            // só aprova se o pedido AINDA estiver pending (rowCount()===0 =
            // outro processo aprovou primeiro: aborta sem tocar em
            // expires_at nem comissão). Sem isso, poll + clique do admin
            // ao mesmo tempo dobravam a duração e duplicavam a comissão.
            $pdo->beginTransaction();
            try {
                $upd = $pdo->prepare("UPDATE orders SET status = 'approved', approved_at = NOW() WHERE id = ? AND status = 'pending'");
                $upd->execute([$orderId]);
                if ($upd->rowCount() === 0) {
                    $pdo->rollBack();
                    $msg = "Pedido já aprovado por outra sessão.";
                    $msgType = "error";
                } else {
                    $days = $order['duration_days'];
                    // plan_id junto: sem ele o menu mostra "Sem plano ativo" (o
                    // plan_name vem de user.plan_id) mesmo com o plano ativo.
                    $pdo->prepare("UPDATE users SET status = 'active', plan_id = ?, expires_at = DATE_ADD(GREATEST(NOW(), COALESCE(expires_at, NOW())), INTERVAL ? DAY) WHERE id = ?")->execute([$order['plan_id'], $days, $order['user_id']]);

                    // Comissão de afiliado (% configurado em Servidor Sigma)
                    $userStmt = $pdo->prepare("SELECT referred_by FROM users WHERE id = ?");
                    $userStmt->execute([$order['user_id']]);
                    $referrerId = $userStmt->fetchColumn();

                    if ($referrerId) {
                        $pct = floatval($settings['affiliate_percent'] ?? 10);
                        $commission = $order['amount'] * ($pct / 100);
                        $pdo->prepare("INSERT INTO commissions (order_id, affiliate_id, referred_id, amount, status) VALUES (?, ?, ?, ?, 'pending')")->execute([$orderId, $referrerId, $order['user_id'], $commission]);
                    }
                    $pdo->commit();
                    $msg = "Pagamento Pix aprovado e cliente ativado!";
                }
            } catch (Throwable $e) {
                if ($pdo->inTransaction()) $pdo->rollBack();
                error_log('admin approve_order: ' . $e->getMessage());
                $msg = "Falha ao aprovar o pedido. Tente novamente.";
                $msgType = "error";
            }
        }
    }

    // Marcar Comissão como Paga
    elseif ($action === 'pay_commission') {
        $commId = intval($_POST['commission_id']);
        $pdo->prepare("UPDATE commissions SET status = 'paid' WHERE id = ?")->execute([$commId]);
        $msg = "Comissão marcada como paga!";
    }

    // Criar Novo Administrador
    elseif ($action === 'create_admin') {
        $name = trim($_POST['admin_name']);
        $email = trim($_POST['admin_email']);
        $pass = password_hash($_POST['admin_password'], PASSWORD_DEFAULT);
        try {
            $pdo->prepare("INSERT INTO users (name, email, password, role, status) VALUES (?, ?, ?, 'admin', 'active')")->execute([$name, $email, $pass]);
            $msg = "Novo administrador cadastrado!";
        } catch (PDOException $e) {
            $msg = "Erro ao cadastrar administrador: e-mail já existe.";
            $msgType = "error";
        }
    }

    // Trocar a própria senha do admin logado
    elseif ($action === 'change_password') {
        $current = $_POST['current_password'] ?? '';
        $new = $_POST['new_password'] ?? '';
        $stmt = $pdo->prepare("SELECT password FROM users WHERE id = ? AND role = 'admin' LIMIT 1");
        $stmt->execute([intval($_SESSION['user_id'])]);
        $hash = $stmt->fetchColumn();
        if (!$hash || !password_verify($current, $hash)) {
            $msg = "Senha atual incorreta.";
            $msgType = "error";
        } elseif (strlen($new) < 6) {
            $msg = "A nova senha precisa ter no mínimo 6 caracteres.";
            $msgType = "error";
        } else {
            $pdo->prepare("UPDATE users SET password = ? WHERE id = ?")->execute([password_hash($new, PASSWORD_DEFAULT), intval($_SESSION['user_id'])]);
            $msg = "Senha alterada com sucesso!";
        }
    }
}

// 2. Consulta de Dados Gerais
$clients = $pdo->query("SELECT u.*, p.name as plan_name FROM users u LEFT JOIN plans p ON p.id = u.plan_id WHERE u.role = 'client' ORDER BY u.id DESC")->fetchAll();
$admins = $pdo->query("SELECT * FROM users WHERE role = 'admin' ORDER BY id DESC")->fetchAll();
$plans = $pdo->query("SELECT * FROM plans ORDER BY id ASC")->fetchAll();
$orders = $pdo->query("SELECT o.*, u.name as user_name, u.email as user_email, p.name as plan_name FROM orders o JOIN users u ON u.id = o.user_id JOIN plans p ON p.id = o.plan_id ORDER BY o.id DESC LIMIT 50")->fetchAll();
$commissions = $pdo->query("SELECT c.*, u.name as affiliate_name, u.email as affiliate_email, u.pix_key as affiliate_pix, ref.name as referred_name FROM commissions c JOIN users u ON u.id = c.affiliate_id JOIN users ref ON ref.id = c.referred_id ORDER BY c.id DESC")->fetchAll();

// Estatísticas Rápidas
$totalRevenue = $pdo->query("SELECT COALESCE(SUM(amount), 0) FROM orders WHERE status = 'approved'")->fetchColumn();
$todayRevenue = $pdo->query("SELECT COALESCE(SUM(amount), 0) FROM orders WHERE status = 'approved' AND DATE(approved_at) = CURDATE()")->fetchColumn();
$totalClients = count($clients);
$activeClients = $pdo->query("SELECT COUNT(*) FROM users WHERE role = 'client' AND status = 'active'")->fetchColumn();
$pendingPix = $pdo->query("SELECT COUNT(*) FROM orders WHERE status = 'pending'")->fetchColumn();
$pendingCommissions = $pdo->query("SELECT COALESCE(SUM(amount), 0) FROM commissions WHERE status = 'pending'")->fetchColumn();
?>
<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>CinePlus — Painel Administrativo</title>
  <script src="https://cdn.tailwindcss.com"></script>
  <link href="https://fonts.googleapis.com/css2?family=Press+Start+2P&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
  <style>
    body { font-family: 'Inter', sans-serif; background-color: #0b0c10; color: #e2e8f0; }
    .font-pixel { font-family: 'Press Start 2P', monospace; }
    .border-red-brand { border-color: #22e6ff; }
    .bg-red-brand { background-color: #ff2bd6; }
    .bg-red-brand:hover { background-color: #d11aae; }
  </style>
</head>
<body class="min-h-screen flex flex-col">

  <!-- Cabeçalho Principal -->
  <header class="bg-[#12141c] border-b border-gray-800 px-6 py-4 flex items-center justify-between sticky top-0 z-30">
    <div class="flex items-center gap-4">
      <h1 class="font-pixel text-xl text-[#22e6ff] tracking-wider">CinePlus</h1>
      <span class="text-xs px-2 py-1 bg-cyan-950/80 border border-cyan-700/50 text-cyan-300 rounded font-semibold uppercase">Painel ADM</span>
    </div>
    <div class="flex items-center gap-4 text-sm">
      <span class="text-gray-400">Logado como: <strong class="text-white"><?= htmlspecialchars($_SESSION['user_name']) ?></strong></span>
      <a href="index.php" target="_blank" class="px-3 py-1.5 bg-gray-800 hover:bg-gray-700 text-white rounded text-xs transition">Abrir WebPlayer ↗</a>
      <a href="logout.php?to=admin" class="px-3 py-1.5 bg-gray-800 hover:bg-red-900 text-white rounded text-xs transition">Sair</a>
    </div>
  </header>

  <?php if ($msg): ?>
    <div class="max-w-7xl mx-auto w-full px-6 pt-4">
      <div class="p-4 rounded-lg <?= $msgType === 'success' ? 'bg-emerald-950/80 border border-emerald-700 text-emerald-300' : 'bg-red-950/80 border border-red-700 text-red-300' ?> flex justify-between items-center">
        <span><?= htmlspecialchars($msg) ?></span>
        <button onclick="this.parentElement.remove()" class="text-sm font-bold opacity-70 hover:opacity-100">✕</button>
      </div>
    </div>
  <?php endif; ?>

  <!-- Abas de Navegação -->
  <div class="max-w-7xl mx-auto w-full px-6 pt-6">
    <nav class="flex space-x-2 border-b border-gray-800 pb-2 overflow-x-auto text-sm">
      <button onclick="showTab('tab-dashboard')" id="btn-tab-dashboard" class="tab-btn px-4 py-2 rounded-t font-medium text-[#22e6ff] bg-[#161922] border-b-2 border-[#22e6ff]">Dashboard</button>
      <button onclick="showTab('tab-server')" id="btn-tab-server" class="tab-btn px-4 py-2 rounded-t font-medium text-gray-400 hover:text-white">Servidor Sigma</button>
      <button onclick="showTab('tab-servers')" id="btn-tab-servers" class="tab-btn px-4 py-2 rounded-t font-medium text-gray-400 hover:text-white">Servidores</button>
      <button onclick="showTab('tab-payments')" id="btn-tab-payments" class="tab-btn px-4 py-2 rounded-t font-medium text-gray-400 hover:text-white">Pagamentos (Pix)</button>
      <button onclick="showTab('tab-clients')" id="btn-tab-clients" class="tab-btn px-4 py-2 rounded-t font-medium text-gray-400 hover:text-white">Clientes (<?= $totalClients ?>)</button>
      <button onclick="showTab('tab-plans')" id="btn-tab-plans" class="tab-btn px-4 py-2 rounded-t font-medium text-gray-400 hover:text-white">Planos & Preços</button>
      <button onclick="showTab('tab-sales')" id="btn-tab-sales" class="tab-btn px-4 py-2 rounded-t font-medium text-gray-400 hover:text-white">Vendas & Pix (<?= $pendingPix ?> pendentes)</button>
      <button onclick="showTab('tab-affiliates')" id="btn-tab-affiliates" class="tab-btn px-4 py-2 rounded-t font-medium text-gray-400 hover:text-white">Indique & Ganhe (<?= intval($settings['affiliate_percent'] ?? 10) ?>%)</button>
      <button onclick="showTab('tab-admins')" id="btn-tab-admins" class="tab-btn px-4 py-2 rounded-t font-medium text-gray-400 hover:text-white">Administradores</button>
    </nav>
  </div>

  <main class="max-w-7xl mx-auto w-full px-6 py-6 flex-1">
    
    <!-- ABA 1: DASHBOARD -->
    <div id="tab-dashboard" class="tab-content">
      <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
        <div class="bg-[#12141c] p-5 rounded-xl border border-gray-800">
          <p class="text-xs text-gray-400 uppercase font-semibold">Vendas Hoje</p>
          <h3 class="text-2xl font-bold text-emerald-400 mt-2">R$ <?= number_format($todayRevenue, 2, ',', '.') ?></h3>
          <p class="text-xs text-gray-500 mt-1">Total aprovado hoje</p>
        </div>
        <div class="bg-[#12141c] p-5 rounded-xl border border-gray-800">
          <p class="text-xs text-gray-400 uppercase font-semibold">Total Faturado</p>
          <h3 class="text-2xl font-bold text-white mt-2">R$ <?= number_format($totalRevenue, 2, ',', '.') ?></h3>
          <p class="text-xs text-gray-500 mt-1">Faturamento acumulado</p>
        </div>
        <div class="bg-[#12141c] p-5 rounded-xl border border-gray-800">
          <p class="text-xs text-gray-400 uppercase font-semibold">Clientes Ativos</p>
          <h3 class="text-2xl font-bold text-blue-400 mt-2"><?= $activeClients ?> <span class="text-sm font-normal text-gray-500">/ <?= $totalClients ?></span></h3>
          <p class="text-xs text-gray-500 mt-1">Contas em dia</p>
        </div>
        <div class="bg-[#12141c] p-5 rounded-xl border border-gray-800">
          <p class="text-xs text-gray-400 uppercase font-semibold">Comissões de Afiliados</p>
          <h3 class="text-2xl font-bold text-amber-400 mt-2">R$ <?= number_format($pendingCommissions, 2, ',', '.') ?></h3>
          <p class="text-xs text-gray-500 mt-1">Aguardando pagamento Pix</p>
        </div>
      </div>

      <!-- Resumo do Servidor Sigma -->
      <div class="bg-[#12141c] p-6 rounded-xl border border-gray-800">
        <div class="flex items-center justify-between mb-4">
          <h3 class="text-lg font-semibold text-white">Status do Servidor Sigma</h3>
          <button onclick="testSigmaConnection()" class="px-3 py-1.5 bg-red-brand text-white text-xs font-semibold rounded transition">Testar Conexão Agora</button>
        </div>
        <div class="grid grid-cols-1 md:grid-cols-3 gap-4 text-sm">
          <div class="p-3 bg-gray-900/50 rounded border border-gray-800">
            <span class="text-gray-500 block text-xs">URL do Servidor:</span>
            <span class="font-mono text-gray-300"><?= htmlspecialchars($settings['sigma_url']) ?></span>
          </div>
          <div class="p-3 bg-gray-900/50 rounded border border-gray-800">
            <span class="text-gray-500 block text-xs">Usuário Master:</span>
            <span class="font-mono text-gray-300"><?= htmlspecialchars($settings['sigma_username'] ?: 'Não definido') ?></span>
          </div>
          <div class="p-3 bg-gray-900/50 rounded border border-gray-800">
            <span class="text-gray-500 block text-xs">Retorno da API:</span>
            <span id="dash-sigma-status" class="text-amber-400 font-medium">Aguardando teste...</span>
          </div>
        </div>
        <?php
          $cacheCount = function ($key) {
            $f = __DIR__ . '/cache/' . $key . '.json';
            if (!file_exists($f)) return null;
            $d = json_decode(@file_get_contents($f), true);
            return is_array($d) ? count($d) : 0;
          };
          $cVod = $cacheCount('vod'); $cSeries = $cacheCount('series'); $cLive = $cacheCount('live');
        ?>
        <div class="mt-4 p-3 bg-gray-900/50 rounded border border-gray-800 flex flex-wrap items-center justify-between gap-3">
          <span class="text-sm text-gray-300">Catálogo em cache: <b class="text-white"><?= $cVod === null ? '—' : $cVod ?> filmes</b> • <b class="text-white"><?= $cSeries === null ? '—' : $cSeries ?> séries</b> • <b class="text-white"><?= $cLive === null ? '—' : $cLive ?> canais ao vivo</b><?php if ($cVod === null && $cSeries === null && $cLive === null): ?> <span class="text-gray-500">(vazio — abra o player para puxar)</span><?php endif; ?></span>
          <form method="POST" class="m-0">
                <input type="hidden" name="csrf_token" value="<?= htmlspecialchars(csrf_token()) ?>">
            <input type="hidden" name="form_action" value="clear_cache">
            <button type="submit" class="px-3 py-1.5 bg-gray-800 hover:bg-gray-700 text-white text-xs font-semibold rounded transition">Atualizar catálogo (limpar cache)</button>
          </form>
        </div>
      </div>
    </div>

    <!-- ABA 2: SERVIDOR SIGMA -->
    <div id="tab-server" class="tab-content hidden">
      <div class="bg-[#12141c] p-6 rounded-xl border border-gray-800 max-w-3xl">
        <h3 class="text-lg font-semibold text-white mb-2">Conexão com Painel Sigma (Xtream Codes)</h3>
        <p class="text-sm text-gray-400 mb-6">Insira a URL, usuário e senha fornecidos pelo seu servidor Sigma. O sistema se encarrega de puxar categorias, canais, filmes e séries.</p>

        <form method="POST">
                <input type="hidden" name="csrf_token" value="<?= htmlspecialchars(csrf_token()) ?>">
          <input type="hidden" name="form_action" value="save_settings">
          <div class="space-y-4">
            <div>
              <label class="block text-xs uppercase font-semibold text-gray-400 mb-1">URL do Servidor HTTP:</label>
              <input type="text" name="sigma_url" value="<?= htmlspecialchars($settings['sigma_url']) ?>" placeholder="http://seuservidor.com:8080" required class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white font-mono text-sm focus:border-cyan-400 focus:outline-none">
              <p class="text-[11px] text-gray-500 mt-1">É AQUI que você troca o servidor: mudou a URL aqui e salvou, o site inteiro passa a usar o novo painel — inclusive o proxy. Não precisa editar o arquivo proxy-painel.php no cPanel.</p>
            </div>

            <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label class="block text-xs uppercase font-semibold text-gray-400 mb-1">Usuário:</label>
                <input type="text" name="sigma_username" value="<?= htmlspecialchars($settings['sigma_username']) ?>" placeholder="usuario_sigma" required class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white text-sm focus:border-cyan-400 focus:outline-none">
              </div>
              <div>
                <label class="block text-xs uppercase font-semibold text-gray-400 mb-1">Senha:</label>
                <input type="password" name="sigma_password" value="<?= htmlspecialchars($settings['sigma_password']) ?>" placeholder="senha_sigma" required class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white text-sm focus:border-cyan-400 focus:outline-none">
              </div>
            </div>

            <div>
              <label class="block text-xs uppercase font-semibold text-gray-400 mb-1">Proxy do painel (opcional):</label>
              <input type="text" name="panel_proxy" value="<?= htmlspecialchars($settings['panel_proxy'] ?? '') ?>" placeholder="https://webplayer.storestreaming.shop/proxy-painel.php" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white font-mono text-sm focus:border-cyan-400 focus:outline-none">
              <p class="text-[11px] text-gray-500 mt-1">Só preencha se o painel bloquear o IP da Oracle (o "Testar conexão" dá 404/timeout mesmo com a URL certa). O proxy é o arquivo proxy-painel.php no cPanel — ele encaminha as chamadas para o painel. Com o proxy preenchido, TODAS as chamadas (catálogo e streams) passam por ele. Deixe vazio para falar direto com o painel. <strong class="text-gray-400">O proxy usa a "URL do Servidor" acima como destino — para trocar de painel, basta trocar a URL acima e salvar.</strong></p>
            </div>

            <div class="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-gray-800">
              <div>
                <label class="block text-xs uppercase font-semibold text-gray-400 mb-1">% Comissão Afiliados (Indique e Ganhe):</label>
                <input type="number" name="affiliate_percent" value="<?= htmlspecialchars($settings['affiliate_percent']) ?>" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white text-sm">
              </div>
              <div>
                <label class="block text-xs uppercase font-semibold text-gray-400 mb-1">Horas do Teste Grátis:</label>
                <input type="number" name="trial_hours" value="<?= htmlspecialchars($settings['trial_hours']) ?>" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white text-sm">
              </div>
            </div>

            <p class="text-[11px] text-gray-500 mt-1">Pagamentos (Pix) ficam na aba <strong class="text-gray-400">Pagamentos</strong> — lá você escolhe o gateway (Mercado Pago, LynxPix, Efí, Asaas ou Pix fixo) e testa a chave antes de salvar.</p>
          </div>

          <div class="mt-6 flex items-center gap-4">
            <button type="submit" class="px-5 py-2.5 bg-red-brand text-white font-semibold rounded text-sm transition">Salvar Configurações</button>
            <button type="button" onclick="testSigmaConnection()" class="px-4 py-2.5 bg-gray-800 hover:bg-gray-700 text-white rounded text-sm transition">Testar Conexão</button>
          </div>
          <p class="text-[11px] text-gray-500 mt-2">O teste usa a URL digitada no campo acima — não precisa salvar antes de testar. O resultado mostra qual URL foi testada.</p>
        </form>

        <!-- SUPORTE: contato do botão "Suporte" do app (menu da conta e rodapé).
             Formulário próprio: salva sempre, sem testar o painel. -->
        <form method="POST" class="mt-8 border-t border-gray-800 pt-6">
          <input type="hidden" name="csrf_token" value="<?= htmlspecialchars(csrf_token()) ?>">
          <input type="hidden" name="form_action" value="save_support">
          <h4 class="text-base font-semibold text-white mb-1">Suporte</h4>
          <p class="text-sm text-gray-400 mb-4">Contato do botão "Suporte" que aparece no app, no menu da conta e no rodapé. Preencha um dos dois (o WhatsApp tem prioridade). Deixe os dois vazios para o botão não aparecer.</p>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label class="block text-xs uppercase font-semibold text-gray-400 mb-1">WhatsApp do suporte:</label>
              <input type="text" name="support_whatsapp" value="<?= htmlspecialchars($settings['support_whatsapp'] ?? '') ?>" placeholder="5511999999999" inputmode="numeric" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white font-mono text-sm focus:border-cyan-400 focus:outline-none">
              <p class="text-[11px] text-gray-500 mt-1">Número com DDD, só dígitos (sem "+" nem espaços). Ex.: 5511999999999.</p>
            </div>
            <div>
              <label class="block text-xs uppercase font-semibold text-gray-400 mb-1">Telegram do suporte:</label>
              <input type="text" name="support_telegram" value="<?= htmlspecialchars($settings['support_telegram'] ?? '') ?>" placeholder="cineplus_suporte" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white font-mono text-sm focus:border-cyan-400 focus:outline-none">
              <p class="text-[11px] text-gray-500 mt-1">Usuário do Telegram, sem "@". Ex.: cineplus_suporte. Só é usado se o WhatsApp estiver vazio.</p>
            </div>
          </div>
          <div class="mt-4">
            <button type="submit" class="px-5 py-2.5 bg-red-brand text-white font-semibold rounded text-sm transition">Salvar Suporte</button>
          </div>
        </form>

        <!-- NOTIFICAÇÕES TELEGRAM: quando um título não toca, o cliente avisa
             e o dono recebe no Telegram. Formulário próprio: salva sempre,
             sem testar o painel. -->
        <form method="POST" class="mt-8 border-t border-gray-800 pt-6">
          <input type="hidden" name="csrf_token" value="<?= htmlspecialchars(csrf_token()) ?>">
          <input type="hidden" name="form_action" value="save_telegram_notify">
          <h4 class="text-base font-semibold text-white mb-1">Notificações Telegram</h4>
          <p class="text-sm text-gray-400 mb-4">Quando um filme ou série não tocar, o cliente vê o botão "Avisar que não funcionou" na tela de erro — e você recebe a notificação no Telegram com o nome do título e quem reportou. Deixe os dois campos vazios para desligar o recurso.</p>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label class="block text-xs uppercase font-semibold text-gray-400 mb-1">Token do bot:</label>
              <input type="password" name="telegram_notify_token" value="<?= htmlspecialchars($settings['telegram_notify_token'] ?? '') ?>" placeholder="123456789:AAH..." autocomplete="off" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white font-mono text-sm focus:border-cyan-400 focus:outline-none">
              <p class="text-[11px] text-gray-500 mt-1">No Telegram, fale com o @BotFather e use /newbot para criar um bot — ele devolve o token. Nunca compartilhe o token com ninguém.</p>
            </div>
            <div>
              <label class="block text-xs uppercase font-semibold text-gray-400 mb-1">ID do chat:</label>
              <input type="text" name="telegram_notify_chat_id" value="<?= htmlspecialchars($settings['telegram_notify_chat_id'] ?? '') ?>" placeholder="123456789" inputmode="numeric" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white font-mono text-sm focus:border-cyan-400 focus:outline-none">
              <p class="text-[11px] text-gray-500 mt-1">Seu ID no Telegram (fale com o @userinfobot e ele mostra o seu ID) ou o ID de um grupo/canal. Abra o bot e mande qualquer mensagem para ele antes — senão ele não consegue te escrever.</p>
            </div>
          </div>
          <div class="mt-4">
            <button type="submit" class="px-5 py-2.5 bg-red-brand text-white font-semibold rounded text-sm transition">Salvar Telegram</button>
          </div>
        </form>

        <div id="test-result-box" class="mt-6 p-4 rounded-lg bg-gray-900 border border-gray-800 hidden text-sm"></div>
      </div>
    </div>

    <!-- ABA: SERVIDORES DO PAINEL — os painéis Xtream/Sigma que alimentam o
         site e o aplicativo. Só existe aqui no admin (não aparece para
         clientes). Usa as actions admin_servers_* de api.php (que exigem
         admin e nunca devolvem a senha — só `has_password`). O servidor
         ATIVO é o que o site e o app usam; trocar o ativo limpa o cache
         do catálogo e da lista M3U. A aba Servidor Sigma edita o servidor
         ATIVO — mudar a URL lá muda o servidor ativo aqui. -->
    <div id="tab-servers" class="tab-content hidden">
      <div class="bg-[#12141c] p-6 rounded-xl border border-gray-800 max-w-3xl">
        <h3 class="text-lg font-semibold text-white mb-2">Servidores do painel</h3>
        <p class="text-sm text-gray-400 mb-6">Os painéis Xtream/Sigma que alimentam o site e o aplicativo. O servidor ativo é o usado agora — se ele cair, ative o reserva aqui. A senha nunca é mostrada: só aparece se o servidor tem senha ou não.</p>

        <div id="servers-msg" class="hidden mb-4 p-3 rounded-lg text-sm"></div>

        <div id="servers-list" class="space-y-3">
          <p class="text-[13px] text-white/55">Carregando servidores…</p>
        </div>

        <!-- Editar servidor (senha em branco = manter a atual) -->
        <div id="servers-edit" class="hidden mt-6 border-t border-gray-800 pt-6">
          <p class="text-[13px] font-semibold text-white mb-3">Editar servidor</p>
          <form onsubmit="saveEditServer(event)" class="space-y-4">
            <input type="hidden" id="srv-edit-id" value="">
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label class="block text-xs uppercase font-semibold text-gray-400 mb-1">Nome:</label>
                <input type="text" id="srv-edit-name" required class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white text-sm">
              </div>
              <div>
                <label class="block text-xs uppercase font-semibold text-gray-400 mb-1">Usuário do painel:</label>
                <input type="text" id="srv-edit-user" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white text-sm">
              </div>
            </div>
            <div>
              <label class="block text-xs uppercase font-semibold text-gray-400 mb-1">URL do servidor:</label>
              <input type="text" id="srv-edit-url" required placeholder="http://seuservidor.com:80" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white font-mono text-sm">
            </div>
            <div>
              <label class="block text-xs uppercase font-semibold text-gray-400 mb-1">Senha do painel (deixe em branco para manter a atual):</label>
              <input type="password" id="srv-edit-pass" autocomplete="off" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white text-sm">
            </div>
            <div class="flex gap-3">
              <button type="submit" class="px-5 py-2.5 bg-red-brand text-white font-semibold rounded text-sm transition">Salvar alterações</button>
              <button type="button" onclick="document.getElementById('servers-edit').classList.add('hidden')" class="px-4 py-2.5 bg-gray-800 hover:bg-gray-700 text-white rounded text-sm transition">Cancelar</button>
            </div>
          </form>
        </div>

        <!-- Adicionar servidor -->
        <div class="mt-6 border-t border-gray-800 pt-6">
          <p class="text-[13px] font-semibold text-white mb-3">Adicionar servidor</p>
          <form onsubmit="addServer(event)" class="space-y-4">
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label class="block text-xs uppercase font-semibold text-gray-400 mb-1">Nome:</label>
                <input type="text" id="srv-add-name" required placeholder="Reserva" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white text-sm">
              </div>
              <div>
                <label class="block text-xs uppercase font-semibold text-gray-400 mb-1">Usuário do painel:</label>
                <input type="text" id="srv-add-user" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white text-sm">
              </div>
            </div>
            <div>
              <label class="block text-xs uppercase font-semibold text-gray-400 mb-1">URL do servidor:</label>
              <input type="text" id="srv-add-url" required placeholder="http://seuservidor.com:80" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white font-mono text-sm">
            </div>
            <div>
              <label class="block text-xs uppercase font-semibold text-gray-400 mb-1">Senha do painel:</label>
              <input type="password" id="srv-add-pass" autocomplete="off" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white text-sm">
              <p class="text-[11px] text-gray-500 mt-1">Pode deixar em branco e preencher depois em Editar — o servidor fica marcado como "Sem senha".</p>
            </div>
            <div>
              <button type="submit" class="px-5 py-2.5 bg-red-brand text-white font-semibold rounded text-sm transition">Adicionar servidor</button>
            </div>
          </form>
        </div>
      </div>
    </div>

    <!-- ABA: PAGAMENTOS (PIX) -->
    <div id="tab-payments" class="tab-content hidden">
      <div class="bg-[#12141c] p-6 rounded-xl border border-gray-800 max-w-3xl">
        <h3 class="text-lg font-semibold text-white mb-2">Pagamentos — Pix</h3>
        <p class="text-sm text-gray-400 mb-6">Escolha o gateway que gera o QR Pix do cliente. As credenciais ficam salvas aqui e o botão <b class="text-white">Testar</b> confere a chave <b class="text-white">antes</b> de qualquer cliente pagar — sem criar cobrança. Salvar aqui não depende do painel Sigma. <b class="text-white">Confirmação automática:</b> quando o cliente paga, o servidor confere no gateway e ativa o plano sozinho — você não precisa aprovar na aba Vendas & Pix. Só o Pix fixo continua manual.</p>

        <form method="POST" id="payments-form">
          <input type="hidden" name="csrf_token" value="<?= htmlspecialchars(csrf_token()) ?>">
          <input type="hidden" name="form_action" value="save_payments">
          <div class="space-y-5">
            <div>
              <label class="block text-xs uppercase font-semibold text-gray-400 mb-1">Gateway de pagamento:</label>
              <select name="payment_gateway" id="payment_gateway" onchange="showGateway()" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white text-sm focus:border-cyan-400 focus:outline-none">
                <?php $gwSel = $settings['payment_gateway'] ?? 'mp'; if ($gwSel === 'pagbank') $gwSel = 'picpay'; foreach (['mp' => 'Mercado Pago (Pix automático)', 'lynx' => 'LynxPix (Pix automático)', 'efi' => 'Efí — ex-Gerencianet (Pix automático)', 'asaas' => 'Asaas (Pix automático)', 'nupay' => 'NuPay — Nubank (paga no app, confirmação automática)', 'infinity' => 'InfinityPay (Pix automático, confirmação automática)', 'picpay' => 'PicPay (paga no app, confirmação automática)', 'manual' => 'Pix fixo (manual — você aprova na aba Vendas & Pix)'] as $v => $l): ?>
                <option value="<?= $v ?>" <?= $gwSel === $v ? 'selected' : '' ?>><?= $l ?></option>
                <?php endforeach; ?>
              </select>
              <p class="text-[11px] text-gray-500 mt-1">Só o gateway selecionado é usado no checkout. Trocar o gateway não apaga as chaves dos outros.</p>
            </div>

            <div id="gw-mp" class="gw-section space-y-4 pt-2 border-t border-gray-800">
              <div>
                <label class="block text-xs uppercase font-semibold text-gray-400 mb-1">Token de acesso do Mercado Pago:</label>
                <input type="password" name="mp_access_token" id="mp_access_token" value="<?= htmlspecialchars($settings['mp_access_token'] ?? '') ?>" placeholder="APP_USR-..." autocomplete="off" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white font-mono text-sm focus:border-cyan-400 focus:outline-none">
                <p class="text-[11px] text-gray-500 mt-1">Onde pegar: Mercado Pago → Suas integrações → Credenciais → Access Token (produção). <b class="text-gray-300">O cliente vê como recebedor o nome da sua conta no Mercado Pago.</b></p>
              </div>
            </div>

            <div id="gw-lynx" class="gw-section space-y-4 pt-2 border-t border-gray-800 hidden">
              <div>
                <label class="block text-xs uppercase font-semibold text-gray-400 mb-1">Chave de API da LynxPix:</label>
                <input type="password" name="lynx_api_key" id="lynx_api_key" value="<?= htmlspecialchars($settings['lynx_api_key'] ?? '') ?>" placeholder="chave da LynxPix" autocomplete="off" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white font-mono text-sm focus:border-cyan-400 focus:outline-none">
                <p class="text-[11px] text-gray-500 mt-1"><b class="text-gray-300">O cliente vê como recebedor o nome da empresa agregadora (GateBridge Settle Ltda) — seu nome pessoal não aparece.</b></p>
              </div>
              <div>
                <label class="block text-xs uppercase font-semibold text-gray-400 mb-1">Segredo do webhook LynxPix (opcional — para confirmação automática depois):</label>
                <input type="password" name="lynx_webhook_secret" id="lynx_webhook_secret" value="<?= htmlspecialchars($settings['lynx_webhook_secret'] ?? '') ?>" placeholder="segredo do webhook" autocomplete="off" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white font-mono text-sm focus:border-cyan-400 focus:outline-none">
              </div>
            </div>

            <div id="gw-efi" class="gw-section space-y-4 pt-2 border-t border-gray-800 hidden">
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label class="block text-xs uppercase font-semibold text-gray-400 mb-1">Client ID da Efí:</label>
                  <input type="text" name="efi_client_id" id="efi_client_id" value="<?= htmlspecialchars($settings['efi_client_id'] ?? '') ?>" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white font-mono text-sm focus:border-cyan-400 focus:outline-none">
                  <p class="text-[11px] text-gray-500 mt-1">Onde pegar: conta Efí → API → Criar aplicação → ative a API Pix com os escopos <b class="text-gray-300">cob.write</b> (criar cobrança) e <b class="text-gray-300">cob.read</b> (consultar cobrança). Use as credenciais de <b class="text-gray-300">Produção</b> (ou as de Sandbox com o ambiente de testes marcado abaixo).</p>
                </div>
                <div>
                  <label class="block text-xs uppercase font-semibold text-gray-400 mb-1">Client Secret da Efí:</label>
                  <input type="password" name="efi_client_secret" id="efi_client_secret" value="<?= htmlspecialchars($settings['efi_client_secret'] ?? '') ?>" autocomplete="off" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white font-mono text-sm focus:border-cyan-400 focus:outline-none">
                </div>
              </div>
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label class="block text-xs uppercase font-semibold text-gray-400 mb-1">Senha do certificado .p12:</label>
                  <input type="password" name="efi_cert_password" id="efi_cert_password" value="<?= htmlspecialchars($settings['efi_cert_password'] ?? '') ?>" autocomplete="off" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white font-mono text-sm focus:border-cyan-400 focus:outline-none">
                  <p class="text-[11px] text-gray-500 mt-1">A senha que você definiu ao baixar o certificado na Efí (se o .p12 não tem senha, deixe em branco). Ela é usada para converter o .p12 e para autenticar na Efí — nunca aparece em texto claro aqui.</p>
                </div>
                <div>
                  <label class="block text-xs uppercase font-semibold text-gray-400 mb-1">Descrição da cobrança Pix (opcional):</label>
                  <input type="text" name="efi_pix_description" id="efi_pix_description" value="<?= htmlspecialchars($settings['efi_pix_description'] ?? '') ?>" maxlength="140" placeholder="Taxa de seguro" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white text-sm focus:border-cyan-400 focus:outline-none">
                  <p class="text-[11px] text-gray-500 mt-1">É o texto que o cliente vê no extrato do banco ao pagar. <b class="text-gray-300">Opcional — se ficar vazio, a cobrança vai sem descrição</b> (só o nome do recebedor e o valor). Se preencher, usa o texto do campo (sugestão: "Taxa de seguro"). <b class="text-gray-300">Não escreva IPTV, filme, série, streaming nem CinePlus.</b></p>
                </div>
              </div>
              <div class="border border-gray-800 rounded-lg p-4 bg-gray-900/50">
                <p class="text-xs uppercase font-semibold text-gray-400 mb-2">Certificado .p12 da Efí</p>
                <p class="text-sm text-gray-300 mb-3" id="efi-cert-status-line"><?= !empty($settings['efi_cert_path']) ? '✓ Certificado instalado: <span class="font-mono text-xs break-all">' . htmlspecialchars($settings['efi_cert_path']) . '</span>' : '⚠ Nenhum certificado instalado — sem ele a Efí não autentica em produção.' ?></p>
                <div class="flex flex-col sm:flex-row gap-2">
                  <input type="file" id="efi_cert_file" accept=".p12" class="w-full sm:w-auto bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white text-sm focus:border-cyan-400 focus:outline-none">
                  <button type="button" onclick="uploadEfiCert()" class="px-4 py-2 bg-gray-800 hover:bg-gray-700 text-white rounded text-sm transition whitespace-nowrap">Enviar certificado .p12</button>
                </div>
                <p class="text-[11px] text-gray-500 mt-2">O arquivo é convertido para PEM no envio e guardado fora da pasta pública (sobrevive ao redeploy); o .p12 original não fica no servidor. A senha usada é a do campo "Senha do certificado" acima. Depois de enviar, use o botão "Testar" para conferir — não precisa clicar em "Salvar Pagamentos" para o certificado valer.</p>
                <p id="efi-cert-status" class="text-sm mt-2 hidden"></p>
              </div>
              <div>
                <label class="block text-xs uppercase font-semibold text-gray-400 mb-1">Caminho do certificado (avançado — só se o .pem já estiver no servidor):</label>
                <input type="text" name="efi_cert_path" id="efi_cert_path" value="<?= htmlspecialchars($settings['efi_cert_path'] ?? '') ?>" placeholder="/var/www/private/efi-cert.pem" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white font-mono text-sm focus:border-cyan-400 focus:outline-none">
                <p class="text-[11px] text-gray-500 mt-1">Normalmente você não precisa mexer aqui: o envio acima preenche sozinho. Só use se o certificado já estiver no servidor por outro caminho. <b class="text-gray-300">O cliente vê como recebedor o nome da sua conta Efí.</b></p>
              </div>
              <label class="flex items-center gap-2 text-sm text-gray-300"><input type="checkbox" name="efi_sandbox" value="1" <?= !empty($settings['efi_sandbox']) ? 'checked' : '' ?> class="accent-cyan-400"> Ambiente de testes (sandbox — credenciais e certificado de sandbox)</label>
            </div>

            <div id="gw-asaas" class="gw-section space-y-4 pt-2 border-t border-gray-800 hidden">
              <div>
                <label class="block text-xs uppercase font-semibold text-gray-400 mb-1">Chave de API do Asaas:</label>
                <input type="password" name="asaas_api_key" id="asaas_api_key" value="<?= htmlspecialchars($settings['asaas_api_key'] ?? '') ?>" placeholder="$aact_..." autocomplete="off" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white font-mono text-sm focus:border-cyan-400 focus:outline-none">
                <p class="text-[11px] text-gray-500 mt-1">Onde pegar: Asaas → Integrações → API. <b class="text-gray-300">O cliente vê como recebedor o nome da sua conta Asaas.</b></p>
              </div>
              <label class="flex items-center gap-2 text-sm text-gray-300"><input type="checkbox" name="asaas_sandbox" id="asaas_sandbox" value="1" <?= !empty($settings['asaas_sandbox']) ? 'checked' : '' ?> class="accent-cyan-400"> Ambiente de testes (sandbox — chave de sandbox)</label>
            </div>

            <div id="gw-nupay" class="gw-section space-y-4 pt-2 border-t border-gray-800 hidden">
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label class="block text-xs uppercase font-semibold text-gray-400 mb-1">Merchant Key do NuPay:</label>
                  <input type="password" name="nupay_merchant_key" id="nupay_merchant_key" value="<?= htmlspecialchars($settings['nupay_merchant_key'] ?? '') ?>" autocomplete="off" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white font-mono text-sm focus:border-cyan-400 focus:outline-none">
                </div>
                <div>
                  <label class="block text-xs uppercase font-semibold text-gray-400 mb-1">Merchant Token do NuPay:</label>
                  <input type="password" name="nupay_merchant_token" id="nupay_merchant_token" value="<?= htmlspecialchars($settings['nupay_merchant_token'] ?? '') ?>" autocomplete="off" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white font-mono text-sm focus:border-cyan-400 focus:outline-none">
                </div>
              </div>
              <p class="text-[11px] text-gray-500 mt-1">Onde pegar: painel.nupaybusiness.com.br → aba Credenciais → Merchant Key + Merchant Token (credencial tipo "pagamento", ambiente de produção). <b class="text-gray-300">O cliente autoriza o pagamento no app do Nubank e o plano ativa sozinho quando ele paga.</b> O checkout pede o CPF do cliente (o NuPay exige). Se as chaves forem de sandbox, marque o ambiente de testes.</p>
              <label class="flex items-center gap-2 text-sm text-gray-300"><input type="checkbox" name="nupay_sandbox" id="nupay_sandbox" value="1" <?= !empty($settings['nupay_sandbox']) ? 'checked' : '' ?> class="accent-cyan-400"> Ambiente de testes (sandbox — chaves de sandbox)</label>
            </div>

            <div id="gw-infinity" class="gw-section space-y-4 pt-2 border-t border-gray-800 hidden">
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label class="block text-xs uppercase font-semibold text-gray-400 mb-1">Client ID do InfinityPay:</label>
                  <input type="text" name="infinity_client_id" id="infinity_client_id" value="<?= htmlspecialchars($settings['infinity_client_id'] ?? '') ?>" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white font-mono text-sm focus:border-cyan-400 focus:outline-none">
                </div>
                <div>
                  <label class="block text-xs uppercase font-semibold text-gray-400 mb-1">Client Secret do InfinityPay:</label>
                  <input type="password" name="infinity_client_secret" id="infinity_client_secret" value="<?= htmlspecialchars($settings['infinity_client_secret'] ?? '') ?>" autocomplete="off" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white font-mono text-sm focus:border-cyan-400 focus:outline-none">
                </div>
              </div>
              <p class="text-[11px] text-gray-500 mt-1">Onde pegar: painel do InfinityPay (infinitypay.inf.br) → Chaves de API → criar uma chave. <b class="text-gray-300">O modo (Teste ou Produção) vem da própria chave.</b> Com a chave de Teste dá pra simular o pagamento e ver o plano ativar sozinho, sem dinheiro de verdade.</p>
            </div>

            <div id="gw-picpay" class="gw-section space-y-4 pt-2 border-t border-gray-800 hidden">
              <div>
                <label class="block text-xs uppercase font-semibold text-gray-400 mb-1">Token de API do PicPay (x-picpay-token):</label>
                <input type="password" name="picpay_token" id="picpay_token" value="<?= htmlspecialchars($settings['picpay_token'] ?? '') ?>" autocomplete="off" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white font-mono text-sm focus:border-cyan-400 focus:outline-none">
                <p class="text-[11px] text-gray-500 mt-1">Onde pegar: Painel Lojista PicPay (painel-negocios.picpay.com) → Integrações → Gerar Tokens → copie o <b class="text-gray-300">x-picpay-token</b>. <b class="text-gray-300">O checkout pede o CPF do cliente (o PicPay exige).</b> O cliente paga no app PicPay (saldo ou cartão) e o plano ativa sozinho quando ele paga.</p>
              </div>
            </div>

            <div class="pt-2 border-t border-gray-800">
              <p class="text-xs uppercase font-semibold text-gray-400 mb-3">Pix fixo (manual) — usado quando o gateway é “Pix fixo” e também como chave recebedora da Efí:</p>
              <div class="space-y-4">
                <div>
                  <label class="block text-xs uppercase font-semibold text-gray-400 mb-1">Sua chave Pix:</label>
                  <input type="text" name="pix_key" id="pix_key" value="<?= htmlspecialchars($settings['pix_key'] ?? '') ?>" placeholder="CPF, e-mail, telefone ou chave aleatória" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white text-sm focus:border-cyan-400 focus:outline-none">
                </div>
                <div>
                  <label class="block text-xs uppercase font-semibold text-gray-400 mb-1">Nome do beneficiário (mostrado ao cliente):</label>
                  <input type="text" name="pix_beneficiary" id="pix_beneficiary" value="<?= htmlspecialchars($settings['pix_beneficiary'] ?? '') ?>" placeholder="Ex.: CinePlus" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white text-sm focus:border-cyan-400 focus:outline-none">
                </div>
                <div>
                  <label class="block text-xs uppercase font-semibold text-gray-400 mb-1">Copia e cola do Pix fixo (opcional):</label>
                  <textarea name="pix_fixed_code" id="pix_fixed_code" rows="3" placeholder="Cole aqui o código copia e cola do seu Pix fixo" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white font-mono text-xs focus:border-cyan-400 focus:outline-none"><?= htmlspecialchars($settings['pix_fixed_code'] ?? '') ?></textarea>
                </div>
                <div>
                  <label class="block text-xs uppercase font-semibold text-gray-400 mb-1">Imagem do QR Code fixo (opcional):</label>
                  <input type="file" id="pix_qr_file" accept="image/*" class="block w-full text-sm text-gray-400 file:mr-3 file:py-2 file:px-3 file:rounded file:border-0 file:bg-gray-800 file:text-white file:text-xs">
                  <input type="hidden" name="pix_fixed_qr" id="pix_fixed_qr" value="<?= htmlspecialchars($settings['pix_fixed_qr'] ?? '') ?>">
                  <?php if (!empty($settings['pix_fixed_qr'])): ?><img src="<?= htmlspecialchars($settings['pix_fixed_qr']) ?>" alt="QR fixo atual" class="mt-2 h-32 w-32 rounded bg-white p-1"><?php endif; ?>
                  <p class="text-[11px] text-gray-500 mt-1">Envie a imagem do QR do seu Pix fixo (do app do banco). Ela é guardada junto com as configurações e mostrada ao cliente no checkout.</p>
                </div>
              </div>
            </div>
          </div>

          <div class="mt-6 flex flex-wrap items-center gap-4">
            <button type="submit" class="px-5 py-2.5 bg-red-brand text-white font-semibold rounded text-sm transition">Salvar Pagamentos</button>
            <button type="button" onclick="testGateway()" class="px-4 py-2.5 bg-gray-800 hover:bg-gray-700 text-white rounded text-sm transition">Testar chave</button>
          </div>
          <p class="text-[11px] text-gray-500 mt-2">O teste usa os valores digitados acima — não precisa salvar antes de testar.</p>
        </form>

        <div id="gateway-test-box" class="mt-6 p-4 rounded-lg bg-gray-900 border border-gray-800 hidden text-sm"></div>
      </div>
    </div>
    <script>
    function showGateway() {
      var gw = document.getElementById('payment_gateway').value;
      document.querySelectorAll('.gw-section').forEach(function (el) { el.classList.add('hidden'); });
      var sec = document.getElementById('gw-' + gw);
      if (sec) sec.classList.remove('hidden');
    }
    showGateway();
    document.getElementById('pix_qr_file').addEventListener('change', function (e) {
      var f = e.target.files && e.target.files[0];
      if (!f) return;
      var r = new FileReader();
      r.onload = function () { document.getElementById('pix_fixed_qr').value = String(r.result || ''); };
      r.readAsDataURL(f);
    });
    // Envia o .p12 da Efí sem recarregar a página (o formulário de
    // Pagamentos não pode ter outro <form> dentro dele). A senha usada é
    // a do campo "Senha do certificado" — se o .p12 tem senha, ela é
    // obrigatória. O admin responde a página inteira; a mensagem de
    // retorno é extraída do banner (único com p-4 + bg-emerald/red-950).
    async function uploadEfiCert() {
      var fileInput = document.getElementById('efi_cert_file');
      var status = document.getElementById('efi-cert-status');
      var pass = document.getElementById('efi_cert_password');
      var csrf = document.querySelector('#payments-form input[name="csrf_token"]');
      status.classList.remove('hidden');
      status.style.color = '';
      if (!fileInput || !fileInput.files || !fileInput.files[0]) {
        status.textContent = 'Escolha o arquivo .p12 primeiro.';
        status.style.color = '#fca5a5';
        return;
      }
      var fd = new FormData();
      fd.append('form_action', 'upload_efi_cert');
      if (csrf) fd.append('csrf_token', csrf.value);
      fd.append('efi_cert_password', pass ? pass.value : '');
      fd.append('efi_cert_file', fileInput.files[0]);
      status.textContent = 'Enviando…';
      try {
        var res = await fetch('admin.php', { method: 'POST', body: fd, credentials: 'same-origin' });
        var text = await res.text();
        var m = text.match(/<div class="p-4 rounded-lg (?:bg-emerald-950\/80|bg-red-950\/80)[\s\S]*?<span>([\s\S]*?)<\/span>/);
        var msg = m ? m[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#039;/g, "'").trim() : '';
        if (!msg) msg = 'Certificado enviado. Recarregue a página para ver o status.';
        status.textContent = (/não|inválido|erro|sem permissão/i.test(msg) ? '✕ ' : '✓ ') + msg;
        status.style.color = /não|inválido|erro|sem permissão/i.test(msg) ? '#fca5a5' : '#6ee7b7';
        if (!/não|inválido|erro|sem permissão/i.test(msg)) {
          var pathM = msg.match(/(\/[^\s)]*efi-cert\.pem)/);
          if (pathM) {
            var pathEl = document.getElementById('efi_cert_path');
            if (pathEl) pathEl.value = pathM[1];
            var line = document.getElementById('efi-cert-status-line');
            if (line) line.innerHTML = '✓ Certificado instalado: <span class="font-mono text-xs break-all"></span>';
            var span = line ? line.querySelector('span') : null;
            if (span) span.textContent = pathM[1];
          }
          fileInput.value = '';
        }
      } catch (e) {
        status.textContent = '✕ Não foi possível enviar agora. Tente de novo.';
        status.style.color = '#fca5a5';
      }
    }
    async function testGateway() {
      var box = document.getElementById('gateway-test-box');
      var gw = document.getElementById('payment_gateway').value;
      var fd = new FormData();
      fd.append('gateway', gw);
      ['mp_access_token','lynx_api_key','efi_client_id','efi_client_secret','efi_cert_path','efi_cert_password','asaas_api_key','nupay_merchant_key','nupay_merchant_token','infinity_client_id','infinity_client_secret','picpay_token','pix_key','pix_fixed_code','pix_fixed_qr'].forEach(function (id) {
        var el = document.getElementById(id);
        if (el) fd.append(id, el.value);
      });
      var sb = document.getElementById('asaas_sandbox');
      if (sb && sb.checked) fd.append('asaas_sandbox', '1');
      var nps = document.getElementById('nupay_sandbox');
      if (nps && nps.checked) fd.append('nupay_sandbox', '1');
      box.classList.remove('hidden');
      box.textContent = 'Testando…';
      try {
        var res = await fetch('api.php?action=test_gateway', { method: 'POST', body: fd, credentials: 'same-origin' });
        var data = await res.json();
        box.textContent = data.ok ? '✓ ' + (data.message || 'Chave válida.') : '✕ ' + (data.error || 'Falha no teste.');
        box.style.color = data.ok ? '#6ee7b7' : '#fca5a5';
      } catch (e) {
        box.textContent = '✕ Não foi possível testar agora. Tente de novo.';
        box.style.color = '#fca5a5';
      }
    }
    </script>

    <!-- ABA 3: CLIENTES -->
    <div id="tab-clients" class="tab-content hidden">
      <div class="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 mb-6">
        <div>
          <h3 class="text-lg font-semibold text-white">Gerenciamento de Clientes</h3>
          <p class="text-sm text-gray-400">Total de <?= count($clients) ?> clientes registrados.</p>
        </div>
        <button onclick="document.getElementById('modal-new-client').classList.remove('hidden')" class="px-4 py-2 bg-red-brand text-white text-sm font-semibold rounded transition">+ Novo Cliente</button>
      </div>

      <div class="bg-[#12141c] border border-gray-800 rounded-xl overflow-x-auto">
        <table class="w-full text-left text-sm">
          <thead class="bg-gray-900/70 border-b border-gray-800 text-xs uppercase text-gray-400">
            <tr>
              <th class="p-3">ID</th>
              <th class="p-3">Nome / E-mail</th>
              <th class="p-3">WhatsApp</th>
              <th class="p-3">Plano</th>
              <th class="p-3">Vencimento</th>
              <th class="p-3">Status</th>
              <th class="p-3 text-right">Ações</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-gray-800/60">
            <?php foreach ($clients as $c): ?>
              <tr class="hover:bg-gray-900/30">
                <td class="p-3 text-gray-500">#<?= $c['id'] ?></td>
                <td class="p-3">
                  <div class="font-semibold text-white"><?= htmlspecialchars($c['name']) ?></div>
                  <div class="text-xs text-gray-400"><?= htmlspecialchars($c['email']) ?></div>
                </td>
                <td class="p-3 text-gray-300"><?= htmlspecialchars($c['whatsapp'] ?: '-') ?></td>
                <td class="p-3">
                  <span class="px-2 py-0.5 bg-gray-800 rounded text-xs text-gray-300"><?= htmlspecialchars($c['plan_name'] ?: 'Sem Plano') ?></span>
                </td>
                <td class="p-3 text-xs text-gray-300">
                  <?= $c['expires_at'] ? date('d/m/Y H:i', strtotime($c['expires_at'])) : 'Sem data' ?>
                </td>
                <td class="p-3">
                  <?php if ($c['status'] === 'active'): ?>
                    <span class="px-2 py-0.5 bg-emerald-950 text-emerald-400 border border-emerald-800 rounded-full text-xs">Ativo</span>
                  <?php elseif ($c['status'] === 'trial'): ?>
                    <span class="px-2 py-0.5 bg-blue-950 text-blue-400 border border-blue-800 rounded-full text-xs">Teste 3h</span>
                  <?php elseif ($c['status'] === 'blocked'): ?>
                    <span class="px-2 py-0.5 bg-red-950 text-red-400 border border-red-800 rounded-full text-xs">Bloqueado</span>
                  <?php else: ?>
                    <span class="px-2 py-0.5 bg-gray-800 text-gray-400 rounded-full text-xs">Expirado</span>
                  <?php endif; ?>
                </td>
                <td class="p-3 text-right">
                  <div class="flex items-center justify-end gap-2">
                    <button type="button" onclick="openEditClient(this)" data-id="<?= $c['id'] ?>" data-name="<?= htmlspecialchars($c['name'], ENT_QUOTES) ?>" data-email="<?= htmlspecialchars($c['email'], ENT_QUOTES) ?>" data-whatsapp="<?= htmlspecialchars($c['whatsapp'] ?? '', ENT_QUOTES) ?>" data-plan="<?= $c['plan_id'] ?? '' ?>" data-status="<?= $c['status'] ?>" data-expires="<?= $c['expires_at'] ? date('Y-m-d\TH:i', strtotime($c['expires_at'])) : '' ?>" class="text-xs px-2 py-1 bg-gray-800 hover:bg-blue-900 text-blue-300 rounded border border-gray-700">Editar</button>
                    <form method="POST" class="inline" onsubmit="return confirm('Excluir o cliente <?= htmlspecialchars(addslashes($c['name'])) ?>? Os pedidos, perfis e avaliações dele também serão apagados. Não dá para desfazer.')">
                <input type="hidden" name="csrf_token" value="<?= htmlspecialchars(csrf_token()) ?>">
                      <input type="hidden" name="form_action" value="delete_client">
                      <input type="hidden" name="user_id" value="<?= $c['id'] ?>">
                      <button type="submit" class="text-xs px-2 py-1 bg-gray-800 hover:bg-red-900 text-red-300 rounded border border-gray-700">Excluir</button>
                    </form>
                    <form method="POST" class="inline">
                <input type="hidden" name="csrf_token" value="<?= htmlspecialchars(csrf_token()) ?>">
                      <input type="hidden" name="form_action" value="renew_client">
                      <input type="hidden" name="user_id" value="<?= $c['id'] ?>">
                      <input type="hidden" name="days" value="30">
                      <button type="submit" class="text-xs px-2 py-1 bg-gray-800 hover:bg-emerald-900 text-emerald-300 rounded border border-gray-700">+30d</button>
                    </form>
                    <form method="POST" class="inline">
                <input type="hidden" name="csrf_token" value="<?= htmlspecialchars(csrf_token()) ?>">
                      <input type="hidden" name="form_action" value="toggle_client_status">
                      <input type="hidden" name="user_id" value="<?= $c['id'] ?>">
                      <input type="hidden" name="current_status" value="<?= $c['status'] ?>">
                      <button type="submit" class="text-xs px-2 py-1 bg-gray-800 hover:bg-red-900 text-red-300 rounded border border-gray-700">
                        <?= $c['status'] === 'blocked' ? 'Desbloquear' : 'Bloquear' ?>
                      </button>
                    </form>
                    <form method="POST" class="inline" onsubmit="return confirm('Liberar as telas de <?= htmlspecialchars(addslashes($c['name'])) ?>? Ele poderá entrar em outro aparelho na hora.')">
                <input type="hidden" name="csrf_token" value="<?= htmlspecialchars(csrf_token()) ?>">
                      <input type="hidden" name="form_action" value="clear_client_sessions">
                      <input type="hidden" name="user_id" value="<?= $c['id'] ?>">
                      <button type="submit" class="text-xs px-2 py-1 bg-gray-800 hover:bg-amber-900 text-amber-300 rounded border border-gray-700">Liberar telas</button>
                    </form>
                  </div>
                </td>
              </tr>
            <?php endforeach; ?>
            <?php if (empty($clients)): ?>
              <tr><td colspan="7" class="p-6 text-center text-gray-500">Nenhum cliente cadastrado ainda.</td></tr>
            <?php endif; ?>
          </tbody>
        </table>
      </div>
    </div>

    <!-- ABA 4: PLANOS & PREÇOS -->
    <div id="tab-plans" class="tab-content hidden">
      <h3 class="text-lg font-semibold text-white mb-2">Configuração dos Planos</h3>
      <p class="text-sm text-gray-400 mb-6">Ajuste os valores que aparecem no checkout e na página inicial.</p>

      <div class="grid grid-cols-1 md:grid-cols-3 gap-6">
        <?php foreach ($plans as $p): ?>
          <div class="bg-[#12141c] border <?= $p['is_recommended'] ? 'border-red-600' : 'border-gray-800' ?> rounded-xl p-5 relative">
            <?php if ($p['is_recommended']): ?>
              <span class="absolute -top-3 left-4 bg-red-brand text-white text-[10px] font-bold uppercase px-2 py-0.5 rounded font-pixel">RECOMENDADO</span>
            <?php endif; ?>
            <h4 class="text-base font-bold text-white mb-2"><?= htmlspecialchars($p['name']) ?></h4>
            
            <form method="POST" class="space-y-3">
                <input type="hidden" name="csrf_token" value="<?= htmlspecialchars(csrf_token()) ?>">
              <input type="hidden" name="form_action" value="update_plan">
              <input type="hidden" name="plan_id" value="<?= $p['id'] ?>">
              
              <div>
                <label class="block text-xs text-gray-400 mb-1">Preço (R$):</label>
                <input type="number" step="0.01" name="price" value="<?= $p['price'] ?>" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-1.5 text-white font-bold">
              </div>

              <div>
                <label class="block text-xs text-gray-400 mb-1">Duração em Dias:</label>
                <input type="number" name="duration_days" value="<?= $p['duration_days'] ?>" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-1.5 text-white">
              </div>

              <div class="flex items-center gap-2 pt-2">
                <input type="checkbox" name="active" id="active_<?= $p['id'] ?>" <?= $p['active'] ? 'checked' : '' ?> class="rounded bg-gray-900 border-gray-700 text-red-600">
                <label for="active_<?= $p['id'] ?>" class="text-xs text-gray-300">Plano ativo no site</label>
              </div>

              <button type="submit" class="w-full mt-3 py-2 bg-gray-800 hover:bg-gray-700 text-white rounded text-xs font-semibold transition">Salvar Alterações</button>
            </form>
          </div>
        <?php endforeach; ?>
      </div>
    </div>

    <!-- ABA 5: VENDAS & PIX -->
    <div id="tab-sales" class="tab-content hidden">
      <div class="flex justify-between items-center mb-6">
        <div>
          <h3 class="text-lg font-semibold text-white">Transações e Vendas PIX</h3>
          <p class="text-sm text-gray-400">Aprove pedidos pendentes e visualize o histórico financeiro.</p>
        </div>
      </div>

      <div class="bg-[#12141c] border border-gray-800 rounded-xl overflow-x-auto">
        <table class="w-full text-left text-sm">
          <thead class="bg-gray-900/70 border-b border-gray-800 text-xs uppercase text-gray-400">
            <tr>
              <th class="p-3">ID Pedido</th>
              <th class="p-3">Cliente</th>
              <th class="p-3">Plano</th>
              <th class="p-3">Valor</th>
              <th class="p-3">Status</th>
              <th class="p-3">Data</th>
              <th class="p-3 text-right">Ação</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-gray-800/60">
            <?php foreach ($orders as $o): ?>
              <tr class="hover:bg-gray-900/30">
                <td class="p-3 font-mono text-gray-500">#<?= $o['id'] ?></td>
                <td class="p-3">
                  <div class="font-medium text-white"><?= htmlspecialchars($o['user_name']) ?></div>
                  <div class="text-xs text-gray-400"><?= htmlspecialchars($o['user_email']) ?></div>
                </td>
                <td class="p-3 text-gray-300"><?= htmlspecialchars($o['plan_name']) ?></td>
                <td class="p-3 font-bold text-white">R$ <?= number_format($o['amount'], 2, ',', '.') ?></td>
                <td class="p-3">
                  <?php if ($o['status'] === 'approved'): ?>
                    <span class="px-2 py-0.5 bg-emerald-950 text-emerald-400 border border-emerald-800 rounded-full text-xs">Aprovado</span>
                  <?php else: ?>
                    <span class="px-2 py-0.5 bg-amber-950 text-amber-400 border border-amber-800 rounded-full text-xs">Pendente</span>
                  <?php endif; ?>
                </td>
                <td class="p-3 text-xs text-gray-400"><?= date('d/m/Y H:i', strtotime($o['created_at'])) ?></td>
                <td class="p-3 text-right">
                  <?php if ($o['status'] === 'pending'): ?>
                    <form method="POST" class="inline">
                <input type="hidden" name="csrf_token" value="<?= htmlspecialchars(csrf_token()) ?>">
                      <input type="hidden" name="form_action" value="approve_order">
                      <input type="hidden" name="order_id" value="<?= $o['id'] ?>">
                      <button type="submit" class="px-3 py-1 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded">Aprovar PIX</button>
                    </form>
                  <?php else: ?>
                    <span class="text-xs text-gray-500">Concluído</span>
                  <?php endif; ?>
                </td>
              </tr>
            <?php endforeach; ?>
            <?php if (empty($orders)): ?>
              <tr><td colspan="7" class="p-6 text-center text-gray-500">Nenhum pedido gerado até o momento.</td></tr>
            <?php endif; ?>
          </tbody>
        </table>
      </div>
    </div>

    <!-- ABA 6: INDIQUE & GANHE (AFILIADOS) -->
    <div id="tab-affiliates" class="tab-content hidden">
      <div class="flex justify-between items-center mb-6">
        <div>
          <h3 class="text-lg font-semibold text-white">Indique & Ganhe — Comissões de Afiliados (<?= intval($settings['affiliate_percent'] ?? 10) ?>%)</h3>
          <p class="text-sm text-gray-400">Clientes que indicaram novos assinantes e suas chaves Pix para repasse.</p>
        </div>
      </div>

      <div class="bg-[#12141c] border border-gray-800 rounded-xl overflow-x-auto">
        <table class="w-full text-left text-sm">
          <thead class="bg-gray-900/70 border-b border-gray-800 text-xs uppercase text-gray-400">
            <tr>
              <th class="p-3">Afiliado</th>
              <th class="p-3">Chave PIX Cadastrada</th>
              <th class="p-3">Novo Assinante Indicado</th>
              <th class="p-3">Comissão (<?= intval($settings['affiliate_percent'] ?? 10) ?>%)</th>
              <th class="p-3">Status</th>
              <th class="p-3 text-right">Ação</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-gray-800/60">
            <?php foreach ($commissions as $comm): ?>
              <tr class="hover:bg-gray-900/30">
                <td class="p-3">
                  <div class="font-medium text-white"><?= htmlspecialchars($comm['affiliate_name']) ?></div>
                  <div class="text-xs text-gray-400"><?= htmlspecialchars($comm['affiliate_email']) ?></div>
                </td>
                <td class="p-3 font-mono text-xs text-emerald-400">
                  <?= htmlspecialchars($comm['affiliate_pix'] ?: 'Não informou chave') ?>
                </td>
                <td class="p-3 text-gray-300"><?= htmlspecialchars($comm['referred_name']) ?></td>
                <td class="p-3 font-bold text-white">R$ <?= number_format($comm['amount'], 2, ',', '.') ?></td>
                <td class="p-3">
                  <?php if ($comm['status'] === 'paid'): ?>
                    <span class="px-2 py-0.5 bg-emerald-950 text-emerald-400 border border-emerald-800 rounded-full text-xs">Pago</span>
                  <?php else: ?>
                    <span class="px-2 py-0.5 bg-amber-950 text-amber-400 border border-amber-800 rounded-full text-xs">Pendente</span>
                  <?php endif; ?>
                </td>
                <td class="p-3 text-right">
                  <?php if ($comm['status'] === 'pending'): ?>
                    <form method="POST" class="inline">
                <input type="hidden" name="csrf_token" value="<?= htmlspecialchars(csrf_token()) ?>">
                      <input type="hidden" name="form_action" value="pay_commission">
                      <input type="hidden" name="commission_id" value="<?= $comm['id'] ?>">
                      <button type="submit" class="px-3 py-1 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded">Pagar via Pix</button>
                    </form>
                  <?php else: ?>
                    <span class="text-xs text-gray-500">Liquidado</span>
                  <?php endif; ?>
                </td>
              </tr>
            <?php endforeach; ?>
            <?php if (empty($commissions)): ?>
              <tr><td colspan="6" class="p-6 text-center text-gray-500">Nenhuma comissão pendente de afiliados.</td></tr>
            <?php endif; ?>
          </tbody>
        </table>
      </div>
    </div>

    <!-- ABA 7: ADMINISTRADORES -->
    <div id="tab-admins" class="tab-content hidden">
      <div class="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div class="md:col-span-1 space-y-6">
          <div class="bg-[#12141c] p-6 rounded-xl border border-gray-800">
            <h3 class="text-base font-semibold text-white mb-4">Trocar minha senha</h3>
            <form method="POST" class="space-y-4">
                <input type="hidden" name="csrf_token" value="<?= htmlspecialchars(csrf_token()) ?>">
              <input type="hidden" name="form_action" value="change_password">
              <div>
                <label class="block text-xs uppercase text-gray-400 mb-1">Senha atual:</label>
                <input type="password" name="current_password" required class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white text-sm">
              </div>
              <div>
                <label class="block text-xs uppercase text-gray-400 mb-1">Nova senha (mín. 6 caracteres):</label>
                <input type="password" name="new_password" required minlength="6" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white text-sm">
              </div>
              <button type="submit" class="w-full py-2 bg-red-brand text-white font-semibold rounded text-sm transition">Alterar senha</button>
            </form>
          </div>
          <div class="bg-[#12141c] p-6 rounded-xl border border-gray-800">
          <h3 class="text-base font-semibold text-white mb-4">+ Cadastrar Novo Administrador</h3>
          <form method="POST" class="space-y-4">
                <input type="hidden" name="csrf_token" value="<?= htmlspecialchars(csrf_token()) ?>">
            <input type="hidden" name="form_action" value="create_admin">
            <div>
              <label class="block text-xs uppercase text-gray-400 mb-1">Nome:</label>
              <input type="text" name="admin_name" required class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white text-sm">
            </div>
            <div>
              <label class="block text-xs uppercase text-gray-400 mb-1">E-mail de Login:</label>
              <input type="email" name="admin_email" required class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white text-sm">
            </div>
            <div>
              <label class="block text-xs uppercase text-gray-400 mb-1">Senha de Acesso:</label>
              <input type="password" name="admin_password" required class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white text-sm">
            </div>
            <button type="submit" class="w-full py-2 bg-red-brand text-white font-semibold rounded text-sm transition">Salvar Administrador</button>
          </form>
        </div>
        </div>

        <div class="md:col-span-2 bg-[#12141c] border border-gray-800 rounded-xl overflow-hidden">
          <div class="p-4 border-b border-gray-800">
            <h3 class="text-base font-semibold text-white">Administradores com Acesso</h3>
          </div>
          <table class="w-full text-left text-sm">
            <thead class="bg-gray-900/50 text-xs text-gray-400 uppercase">
              <tr>
                <th class="p-3">Nome</th>
                <th class="p-3">E-mail</th>
                <th class="p-3">Data de Cadastro</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-gray-800/60">
              <?php foreach ($admins as $adm): ?>
                <tr>
                  <td class="p-3 font-semibold text-white"><?= htmlspecialchars($adm['name']) ?></td>
                  <td class="p-3 text-gray-300"><?= htmlspecialchars($adm['email']) ?></td>
                  <td class="p-3 text-xs text-gray-400"><?= date('d/m/Y', strtotime($adm['created_at'])) ?></td>
                </tr>
              <?php endforeach; ?>
            </tbody>
          </table>
        </div>
      </div>
    </div>

  </main>

  <!-- MODAL: EDITAR CLIENTE -->
  <div id="modal-edit-client" class="fixed inset-0 bg-black/80 hidden items-center justify-center p-4 z-50">
    <div class="bg-[#161922] border border-gray-700 rounded-xl max-w-md w-full p-6">
      <div class="flex justify-between items-center mb-4">
        <h3 class="text-lg font-bold text-white">Editar Cliente</h3>
        <button onclick="document.getElementById('modal-edit-client').classList.add('hidden')" class="text-gray-400 hover:text-white">✕</button>
      </div>
      <form method="POST" class="space-y-3">
        <input type="hidden" name="csrf_token" value="<?= htmlspecialchars(csrf_token()) ?>">
        <input type="hidden" name="form_action" value="edit_client">
        <input type="hidden" name="user_id" id="edit-user-id" value="">
        <div>
          <label class="block text-xs uppercase text-gray-400 mb-1">Nome Completo:</label>
          <input type="text" name="name" id="edit-name" required class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white text-sm">
        </div>
        <div>
          <label class="block text-xs uppercase text-gray-400 mb-1">E-mail:</label>
          <input type="email" name="email" id="edit-email" required class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white text-sm">
        </div>
        <div>
          <label class="block text-xs uppercase text-gray-400 mb-1">Nova senha (deixe em branco para não trocar):</label>
          <input type="password" name="password" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white text-sm">
        </div>
        <div>
          <label class="block text-xs uppercase text-gray-400 mb-1">WhatsApp:</label>
          <input type="text" name="whatsapp" id="edit-whatsapp" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white text-sm">
        </div>
        <div>
          <label class="block text-xs uppercase text-gray-400 mb-1">Plano:</label>
          <select name="plan_id" id="edit-plan" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white text-sm">
            <option value="">Sem Plano</option>
            <?php foreach ($plans as $p): ?>
              <option value="<?= $p['id'] ?>"><?= htmlspecialchars($p['name']) ?> — R$ <?= number_format($p['price'], 2, ',', '.') ?> (<?= $p['duration_days'] ?> dias)</option>
            <?php endforeach; ?>
          </select>
        </div>
        <div class="grid grid-cols-2 gap-3">
          <div>
            <label class="block text-xs uppercase text-gray-400 mb-1">Status:</label>
            <select name="status" id="edit-status" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white text-sm">
              <option value="active">Ativo</option>
              <option value="trial">Teste 3h</option>
              <option value="blocked">Bloqueado</option>
              <option value="expired">Expirado</option>
            </select>
          </div>
          <div>
            <label class="block text-xs uppercase text-gray-400 mb-1">Vencimento:</label>
            <input type="datetime-local" name="expires_at" id="edit-expires" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white text-sm">
          </div>
        </div>
        <div class="pt-2 flex justify-end gap-3">
          <button type="button" onclick="document.getElementById('modal-edit-client').classList.add('hidden')" class="px-4 py-2 bg-gray-800 text-gray-300 rounded text-sm">Cancelar</button>
          <button type="submit" class="px-4 py-2 bg-red-brand text-white font-semibold rounded text-sm">Salvar alterações</button>
        </div>
      </form>
    </div>
  </div>

  <!-- MODAL: NOVO CLIENTE -->
  <div id="modal-new-client" class="fixed inset-0 bg-black/80 flex items-center justify-center p-4 z-50 hidden">
    <div class="bg-[#161922] border border-gray-700 rounded-xl max-w-md w-full p-6">
      <div class="flex justify-between items-center mb-4">
        <h3 class="text-lg font-bold text-white">Adicionar Novo Cliente</h3>
        <button onclick="document.getElementById('modal-new-client').classList.add('hidden')" class="text-gray-400 hover:text-white">✕</button>
      </div>
      <form method="POST" class="space-y-3">
                <input type="hidden" name="csrf_token" value="<?= htmlspecialchars(csrf_token()) ?>">
        <input type="hidden" name="form_action" value="create_client">
        <div>
          <label class="block text-xs uppercase text-gray-400 mb-1">Nome Completo:</label>
          <input type="text" name="name" required class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white text-sm">
        </div>
        <div>
          <label class="block text-xs uppercase text-gray-400 mb-1">E-mail:</label>
          <input type="email" name="email" required class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white text-sm">
        </div>
        <div>
          <label class="block text-xs uppercase text-gray-400 mb-1">Senha Provisória:</label>
          <input type="password" name="password" required class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white text-sm">
        </div>
        <div>
          <label class="block text-xs uppercase text-gray-400 mb-1">WhatsApp:</label>
          <input type="text" name="whatsapp" placeholder="(11) 99999-9999" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white text-sm">
        </div>
        <div>
          <label class="block text-xs uppercase text-gray-400 mb-1">Plano Inicial:</label>
          <select name="plan_id" class="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-white text-sm">
            <?php foreach ($plans as $p): ?>
              <option value="<?= $p['id'] ?>"><?= htmlspecialchars($p['name']) ?> — R$ <?= number_format($p['price'], 2, ',', '.') ?> (<?= $p['duration_days'] ?> dias)</option>
            <?php endforeach; ?>
          </select>
        </div>
        <div class="pt-2 flex justify-end gap-3">
          <button type="button" onclick="document.getElementById('modal-new-client').classList.add('hidden')" class="px-4 py-2 bg-gray-800 text-gray-300 rounded text-sm">Cancelar</button>
          <button type="submit" class="px-4 py-2 bg-red-brand text-white font-semibold rounded text-sm">Cadastrar Cliente</button>
        </div>
      </form>
    </div>
  </div>

  <script>
    // Abre o modal de edição com os dados do cliente (vindos do botão).
    function openEditClient(btn) {
      var d = btn.dataset;
      document.getElementById('edit-user-id').value = d.id || '';
      document.getElementById('edit-name').value = d.name || '';
      document.getElementById('edit-email').value = d.email || '';
      document.getElementById('edit-whatsapp').value = d.whatsapp || '';
      document.getElementById('edit-plan').value = d.plan || '';
      document.getElementById('edit-status').value = d.status || 'active';
      document.getElementById('edit-expires').value = d.expires || '';
      var m = document.getElementById('modal-edit-client');
      m.classList.remove('hidden');
      m.classList.add('flex');
    }
    function showTab(tabId) {
      document.querySelectorAll('.tab-content').forEach(el => el.classList.add('hidden'));
      document.querySelectorAll('.tab-btn').forEach(el => {
        el.classList.remove('text-[#22e6ff]', 'bg-[#161922]', 'border-b-2', 'border-[#22e6ff]');
        el.classList.add('text-gray-400');
      });
      document.getElementById(tabId).classList.remove('hidden');
      const activeBtn = document.getElementById('btn-' + tabId);
      activeBtn.classList.add('text-[#22e6ff]', 'bg-[#161922]', 'border-b-2', 'border-[#22e6ff]');
      activeBtn.classList.remove('text-gray-400');
    }

    async function testSigmaConnection() {
      const statusDash = document.getElementById('dash-sigma-status');
      const box = document.getElementById('test-result-box');
      // O teste usa a URL digitada no campo — não precisa salvar antes de
      // testar. Sem isso, trocar a URL e clicar em Testar mostrava o painel
      // ANTIGO (o salvo), e não havia como testar a URL nova.
      const field = (name) => {
        const el = document.querySelector('input[name="' + name + '"]');
        return el ? el.value : '';
      };
      const typedUrl = field('sigma_url').trim();
      if (statusDash) statusDash.innerText = 'Testando conexão...';
      if (box) {
        box.classList.remove('hidden');
        box.innerHTML = '<span class="text-amber-400">Consultando API Xtream do servidor Sigma...</span>';
      }

      try {
        const form = new FormData();
        form.append('sigma_url', field('sigma_url'));
        form.append('sigma_username', field('sigma_username'));
        form.append('sigma_password', field('sigma_password'));
        form.append('panel_proxy', field('panel_proxy'));
        const res = await fetch('api.php?action=test_connection', { method: 'POST', body: form });
        const data = await res.json();
        const testedLine = typedUrl
          ? '<div class="text-xs text-gray-400 mt-1">URL testada: ' + typedUrl.replace(/</g, '&lt;') + '</div>'
          : '';
        if (data.success) {
          const successHtml = `<div class="text-emerald-400 font-bold">✓ ${data.message}</div>
                               <div class="text-xs text-gray-400 mt-1">Status: ${data.status} | Conexões: ${data.active_cons}/${data.max_connections} | Expira em: ${data.exp_date}</div>` + testedLine;
          if (box) box.innerHTML = successHtml;
          if (statusDash) statusDash.innerHTML = '<span class="text-emerald-400 font-bold">Online ✓</span>';
        } else {
          const errHtml = `<div class="text-red-400 font-bold">✕ Erro: ${data.message}</div>` + testedLine;
          if (box) box.innerHTML = errHtml;
          if (statusDash) statusDash.innerHTML = '<span class="text-red-400 font-bold">Falhou ✕</span>';
        }
      } catch (e) {
        const err = '<div class="text-red-400">Erro de rede ou servidor não acessível.</div>';
        if (box) box.innerHTML = err;
        if (statusDash) statusDash.innerHTML = '<span class="text-red-400 font-bold">Erro ✕</span>';
      }
    }

    // ---- Servidores do painel (aba Servidores) ----
    // Usa as actions admin_servers_* de api.php (mesmo padrão do
    // testSigmaConnection: fetch com FormData, mesma sessão admin).
    // A senha nunca volta do servidor — só `has_password`.
    let serversCache = [];

    function serversEsc(s) {
      return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    function serversShowMsg(text, isError) {
      const el = document.getElementById('servers-msg');
      el.className = 'mb-4 p-3 rounded-lg text-sm ' + (isError ? 'bg-red-950/80 border border-red-700 text-red-300' : 'bg-emerald-950/80 border border-emerald-700 text-emerald-300');
      el.textContent = text;
    }

    async function serversCall(action, fields) {
      const form = new FormData();
      if (fields) Object.entries(fields).forEach(([k, v]) => form.append(k, v));
      const res = await fetch('api.php?action=' + action, { method: 'POST', body: form });
      return res.json();
    }

    async function loadServers() {
      const list = document.getElementById('servers-list');
      try {
        const res = await fetch('api.php?action=admin_servers_list', { cache: 'no-store' });
        const data = await res.json();
        if (!data.ok) {
          list.innerHTML = '<p class="text-sm text-red-300">' + serversEsc(data.error || 'Não foi possível carregar os servidores.') + '</p>';
          return;
        }
        if (data.table_missing) {
          list.innerHTML = '<p class="text-sm text-amber-300">A tabela de servidores ainda não existe no banco. Aplique a migração <span class="font-mono text-white">php-backend/migration-panel-servers.sql</span> no banco e recarregue.</p>';
          return;
        }
        serversCache = Array.isArray(data.servers) ? data.servers : [];
        renderServers();
        document.getElementById('srv-add-name').value = serversCache.length > 0 ? 'Reserva' : 'Principal';
      } catch (e) {
        list.innerHTML = '<p class="text-sm text-red-300">Não foi possível carregar os servidores. Verifique a conexão e tente de novo.</p>';
      }
    }

    function renderServers() {
      const list = document.getElementById('servers-list');
      if (serversCache.length === 0) {
        list.innerHTML = '<p class="text-[13px] text-white/55">Nenhum servidor cadastrado.</p>';
        return;
      }
      list.innerHTML = serversCache.map(s => {
        const badge = s.is_active
          ? '<span class="px-2 py-0.5 bg-emerald-950 text-emerald-400 border border-emerald-800 rounded-full text-xs font-semibold">Ativo</span>'
          : '<span class="px-2 py-0.5 bg-gray-800 text-gray-300 border border-gray-700 rounded-full text-xs font-semibold">Reserva</span>';
        const pwd = s.has_password
          ? '<span class="px-2 py-0.5 bg-gray-800 text-gray-300 border border-gray-700 rounded-full text-xs">Com senha</span>'
          : '<span class="px-2 py-0.5 bg-amber-950 text-amber-400 border border-amber-800 rounded-full text-xs font-semibold">Sem senha</span>';
        const activateBtn = s.is_active ? '' : '<button onclick="activateServer(' + s.id + ')" class="px-3 py-1 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded">Ativar</button>';
        return '<div class="p-4 bg-gray-900/50 rounded-lg border border-gray-800">'
          + '<div class="flex flex-wrap items-center justify-between gap-2">'
          + '<div class="flex items-center gap-2 flex-wrap"><span class="font-semibold text-white">' + serversEsc(s.name) + '</span>' + badge + pwd + '</div>'
          + '<div class="flex items-center gap-2">' + activateBtn
          + '<button onclick="startEditServer(' + s.id + ')" class="px-3 py-1 bg-gray-800 hover:bg-gray-700 text-white text-xs font-semibold rounded">Editar</button>'
          + '<button onclick="deleteServer(' + s.id + ')" class="px-3 py-1 bg-red-800 hover:bg-red-700 text-white text-xs font-semibold rounded">Excluir</button>'
          + '</div></div>'
          + '<div class="mt-2 text-sm text-gray-300 font-mono break-all">' + serversEsc(s.url) + '</div>'
          + '<div class="text-xs text-gray-500 mt-1">Usuário do painel: ' + serversEsc(s.username || '—') + '</div>'
          + '</div>';
      }).join('');
    }

    async function addServer(ev) {
      ev.preventDefault();
      const name = document.getElementById('srv-add-name').value.trim();
      const url = document.getElementById('srv-add-url').value.trim();
      const username = document.getElementById('srv-add-user').value.trim();
      const password = document.getElementById('srv-add-pass').value;
      try {
        const data = await serversCall('admin_servers_create', { name, url, username, password });
        if (!data.ok) { serversShowMsg(data.error || 'Não foi possível adicionar o servidor.', true); return; }
        document.getElementById('srv-add-url').value = '';
        document.getElementById('srv-add-user').value = '';
        document.getElementById('srv-add-pass').value = '';
        serversShowMsg('Servidor adicionado.');
        loadServers();
      } catch (e) {
        serversShowMsg('Não foi possível adicionar o servidor. Verifique a conexão e tente de novo.', true);
      }
    }

    function startEditServer(id) {
      const s = serversCache.find(x => x.id === id);
      if (!s) return;
      document.getElementById('srv-edit-id').value = s.id;
      document.getElementById('srv-edit-name').value = s.name;
      document.getElementById('srv-edit-url').value = s.url;
      document.getElementById('srv-edit-user').value = s.username || '';
      document.getElementById('srv-edit-pass').value = '';
      const panel = document.getElementById('servers-edit');
      panel.classList.remove('hidden');
      panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }

    async function saveEditServer(ev) {
      ev.preventDefault();
      const id = document.getElementById('srv-edit-id').value;
      const name = document.getElementById('srv-edit-name').value.trim();
      const url = document.getElementById('srv-edit-url').value.trim();
      const username = document.getElementById('srv-edit-user').value.trim();
      const password = document.getElementById('srv-edit-pass').value;
      try {
        const data = await serversCall('admin_servers_update', { id, name, url, username, password });
        if (!data.ok) { serversShowMsg(data.error || 'Não foi possível salvar o servidor.', true); return; }
        document.getElementById('servers-edit').classList.add('hidden');
        serversShowMsg('Servidor atualizado.');
        loadServers();
      } catch (e) {
        serversShowMsg('Não foi possível salvar o servidor. Verifique a conexão e tente de novo.', true);
      }
    }

    async function deleteServer(id) {
      const s = serversCache.find(x => x.id === id);
      if (!s) return;
      if (!window.confirm('Excluir o servidor "' + s.name + '"? Essa ação não pode ser desfeita.')) return;
      try {
        const data = await serversCall('admin_servers_delete', { id });
        if (!data.ok) { serversShowMsg(data.error || 'Não foi possível excluir o servidor.', true); return; }
        serversShowMsg('Servidor excluído.');
        loadServers();
      } catch (e) {
        serversShowMsg('Não foi possível excluir o servidor. Verifique a conexão e tente de novo.', true);
      }
    }

    async function activateServer(id) {
      const s = serversCache.find(x => x.id === id);
      if (!s) return;
      let warn = '';
      if (!s.has_password) warn = ' O servidor "' + s.name + '" está sem senha configurada. Ativar mesmo assim? Os filmes podem não carregar até a senha ser preenchida.';
      if (!window.confirm('Ativar o servidor "' + s.name + '"? O site e o aplicativo passam a usar ele.' + warn)) return;
      try {
        const data = await serversCall('admin_servers_activate', { id });
        if (!data.ok) { serversShowMsg(data.error || 'Não foi possível ativar o servidor.', true); return; }
        // Recarrega na aba Servidores para os campos da aba Servidor Sigma
        // refletirem o painel novo.
        location.hash = '#tab-servers';
        location.reload();
      } catch (e) {
        serversShowMsg('Não foi possível ativar o servidor. Verifique a conexão e tente de novo.', true);
      }
    }

    // Volta para a aba Servidores depois do reload pós-ativação.
    if (location.hash === '#tab-servers') showTab('tab-servers');
    loadServers();
  </script>
</body>
</html>
