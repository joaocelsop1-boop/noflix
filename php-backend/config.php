<?php
/**
 * CinePlus - Configurações Gerais e Conexão com Banco de Dados
 * CORRIGIDO: helpers de login, plano ativo e limpeza do cache do catálogo.
 */
if (session_status() === PHP_SESSION_NONE) {
    // Cookie de sessão endurecido: HttpOnly (o JS não lê o cookie) e
    // SameSite=Lax (o navegador não envia o cookie em POST de outro site —
    // isso protege as ações AJAX de api.php, que não carregam token CSRF).
    // Sem flag Secure DE PROPÓSITO (tudo51): o app é servido por HTTPS no
    // público, mas o admin/PHP também é acessado por HTTP interno
    // (Coolify direto no IP:8000) — com Secure o cookie não seria enviado
    // por HTTP e o login quebraria nesse acesso. Só ligue Secure se todo
    // acesso ao PHP passar a ser HTTPS.
    ini_set('session.cookie_httponly', '1');
    ini_set('session.cookie_samesite', 'Lax');
    session_start();
}

// Configurações do Banco de Dados MySQL
// NOFLIX/Docker: lidas de variáveis de ambiente (docker-compose.yml),
// com fallback para os valores locais originais quando não definidas.
// No compose o serviço de banco se chama `db` — defina DB_HOST=db lá.
define('DB_HOST', getenv('DB_HOST') ?: 'localhost');
define('DB_NAME', getenv('DB_NAME') ?: 'minetv');
define('DB_USER', getenv('DB_USER') ?: 'root');
define('DB_PASS', getenv('DB_PASS') !== false ? getenv('DB_PASS') : '');

try {
    $pdo = new PDO("mysql:host=" . DB_HOST . ";dbname=" . DB_NAME . ";charset=utf8mb4", DB_USER, DB_PASS, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_EMULATE_PREPARES => false
    ]);
} catch (PDOException $e) {
    error_log('DB connect failed: ' . $e->getMessage());
    die("Erro de conexão com o banco de dados. Verifique as credenciais no config.php.");
}

// Servidores do painel (tabela panel_servers, gerenciada no admin
// "Servidores"): se existir uma linha ativa, o painel usado pelo app e
// pelo shim é ELA — url, usuário e senha vêm da linha ativa. Sem a tabela
// ou sem linha ativa, vale o settings id=1 como sempre (fallback exato).
// Nunca quebra: qualquer erro aqui só ignora a tabela e usa o settings.
function apply_active_panel_server($pdo, $merged) {
    try {
        $has = $pdo->query("SHOW TABLES LIKE 'panel_servers'")->fetch();
        if (!$has) return $merged;
        $row = $pdo->query("SELECT * FROM panel_servers WHERE is_active = 1 LIMIT 1")->fetch();
        if (!$row) return $merged;
        if (trim((string)($row['url'] ?? '')) !== '') $merged['sigma_url'] = $row['url'];
        $merged['sigma_username'] = (string)($row['username'] ?? '');
        $merged['sigma_password'] = (string)($row['password'] ?? '');
    } catch (Throwable $e) {
        error_log('apply_active_panel_server: ' . $e->getMessage());
    }
    return $merged;
}

// Função para buscar configurações do Sigma e gerais
// (mescla com os padrões: se o banco ainda for o antigo, sem as colunas
// mp_access_token/pix_key, elas voltam vazias em vez de quebrar)
function get_settings($pdo) {
    $defaults = [
        'sigma_url' => 'http://seuservidor.com:8080',
        'sigma_username' => '',
        'sigma_password' => '',
        'panel_proxy' => '',
        'site_name' => 'CinePlus',
        'affiliate_percent' => 10,
        'trial_hours' => 3,
        // Pagamentos: gateway selecionado + credenciais (todas vazias por
        // padrão; o admin preenche na aba Pagamentos).
        'payment_gateway' => 'mp',
        'mp_access_token' => '',
        'pix_key' => '',
        'pix_fixed_code' => '',
        'pix_fixed_qr' => '',
        'pix_beneficiary' => '',
        'lynx_api_key' => '',
        'lynx_webhook_secret' => '',
        'efi_client_id' => '',
        'efi_client_secret' => '',
        'efi_cert_path' => '',
        // Senha do certificado .p12 (o dono cola no admin; nunca aparece
        // em texto claro no painel — campo type=password, como os outros
        // segredos). Sem ela o mTLS falha quando o .p12 tem senha.
        'efi_cert_password' => '',
        // Descrição da cobrança Pix que o pagador vê no extrato.
        // OPCIONAL: vazio por padrão — vazio = a cobrança vai sem
        // descrição (só recebedor + valor). Preenchido = envia o texto.
        // NUNCA pode dizer que é IPTV, filme, série, streaming nem
        // CinePlus (camuflagem, pedido do dono). Sugestão: "Taxa de seguro".
        'efi_pix_description' => '',
        'efi_sandbox' => 0,
        'asaas_api_key' => '',
        'asaas_sandbox' => 0,
        // tudo42: NuPay (Nubank) + InfinityPay. As chaves são coladas pelo
        // dono na aba Pagamentos. nupay_sandbox: 1 = sandbox (chaves de
        // teste), 0 = produção. InfinityPay não tem toggle: o modo (Teste
        // ou Produção) vem da própria chave criada no painel deles.
        'nupay_merchant_key' => '',
        'nupay_merchant_token' => '',
        'nupay_sandbox' => 0,
        'infinity_client_id' => '',
        'infinity_client_secret' => '',
        // tudo43: PicPay — token de API (x-picpay-token). Não tem sandbox;
        // o token é o de produção do Painel Lojista.
        'picpay_token' => '',
        // Suporte: contato mostrado no botão "Suporte" do app (menu da
        // conta e rodapé). Vazios = botão não aparece. O admin preenche
        // na aba Servidor Sigma, seção Suporte.
        'support_whatsapp' => '',
        'support_telegram' => '',
        // Notificações Telegram (tudo29): quando um título não toca, o
        // cliente avisa e o dono recebe no Telegram. Vazios = recurso
        // desligado (o botão "Avisar que não funcionou" não aparece no
        // app). O admin preenche na aba Servidor Sigma, seção
        // Notificações Telegram. O token é segredo: nunca sai do servidor.
        'telegram_notify_token' => '',
        'telegram_notify_chat_id' => '',
    ];
    ensure_payment_columns($pdo);
    ensure_user_columns($pdo);
    ensure_sessions_schema($pdo);
    ensure_remember_schema($pdo);
    ensure_catalog_schema($pdo);
    $stmt = $pdo->query("SELECT * FROM settings WHERE id = 1 LIMIT 1");
    $row = $stmt->fetch();
    if (!$row) return $defaults;
    $merged = array_merge($defaults, $row);
    // tudo51 (P4): ponto ÚNICO de normalização do gateway — o 'pagbank'
    // legado vira 'picpay' aqui, então `me`, `create_order` e `test_gateway`
    // nunca veem o valor cru. (O admin já salva normalizado; os `if`s
    // locais em create_order/test_gateway ficam como defesa.)
    if (($merged['payment_gateway'] ?? '') === 'pagbank') $merged['payment_gateway'] = 'picpay';
    // Servidor do painel: a linha ativa de panel_servers (quando existir)
    // vence sobre o sigma_url/username/password do settings id=1.
    $merged = apply_active_panel_server($pdo, $merged);
    return $merged;
}

// Garante as colunas de pagamento em bancos criados antes delas (mesmo
// padrão do panel_proxy no admin): sem isso, o UPDATE do admin quebra com
// "Unknown column" e NADA é salvo. Roda a cada get_settings — SHOW COLUMNS
// é só metadado, barato. A tabela orders também ganha `gateway` (qual
// gateway gerou o QR), usado para reaproveitar o pedido certo.
function ensure_payment_columns($pdo) {
    static $done = false;
    if ($done) return;
    $done = true;
    $settingsCols = [
        'payment_gateway' => "VARCHAR(20) NOT NULL DEFAULT 'mp'",
        'pix_fixed_code' => "TEXT NULL",
        'pix_fixed_qr' => "TEXT NULL",
        'pix_beneficiary' => "VARCHAR(120) NOT NULL DEFAULT ''",
        'lynx_api_key' => "VARCHAR(255) NOT NULL DEFAULT ''",
        'lynx_webhook_secret' => "VARCHAR(255) NOT NULL DEFAULT ''",
        'efi_client_id' => "VARCHAR(255) NOT NULL DEFAULT ''",
        'efi_client_secret' => "VARCHAR(255) NOT NULL DEFAULT ''",
        'efi_cert_path' => "VARCHAR(255) NOT NULL DEFAULT ''",
        'efi_cert_password' => "VARCHAR(255) NOT NULL DEFAULT ''",
        'efi_pix_description' => "VARCHAR(140) NOT NULL DEFAULT ''",
        'efi_sandbox' => "TINYINT(1) NOT NULL DEFAULT 0",
        'asaas_api_key' => "VARCHAR(255) NOT NULL DEFAULT ''",
        'asaas_sandbox' => "TINYINT(1) NOT NULL DEFAULT 0",
        // tudo42: NuPay + InfinityPay.
        'nupay_merchant_key' => "VARCHAR(255) NOT NULL DEFAULT ''",
        'nupay_merchant_token' => "VARCHAR(255) NOT NULL DEFAULT ''",
        'nupay_sandbox' => "TINYINT(1) NOT NULL DEFAULT 0",
        'infinity_client_id' => "VARCHAR(255) NOT NULL DEFAULT ''",
        'infinity_client_secret' => "VARCHAR(255) NOT NULL DEFAULT ''",
        // tudo43: PicPay.
        'picpay_token' => "VARCHAR(255) NOT NULL DEFAULT ''",
        'support_whatsapp' => "VARCHAR(30) NOT NULL DEFAULT ''",
        'support_telegram' => "VARCHAR(100) NOT NULL DEFAULT ''",
        // tudo29: bot do Telegram que avisa o dono quando um título não
        // toca + o chat que recebe a notificação (ID do usuário/grupo).
        'telegram_notify_token' => "VARCHAR(255) NOT NULL DEFAULT ''",
        'telegram_notify_chat_id' => "VARCHAR(100) NOT NULL DEFAULT ''",
    ];
    try {
        foreach ($settingsCols as $col => $def) {
            $exists = $pdo->query("SHOW COLUMNS FROM settings LIKE '" . $col . "'")->fetch();
            if (!$exists) $pdo->exec("ALTER TABLE settings ADD COLUMN " . $col . " " . $def);
        }
        $gw = $pdo->query("SHOW COLUMNS FROM orders LIKE 'gateway'")->fetch();
        if (!$gw) $pdo->exec("ALTER TABLE orders ADD COLUMN gateway VARCHAR(20) NOT NULL DEFAULT ''");
        // tudo42: confirmação automática — gateway_ref é o id da cobrança
        // no gateway (p/ consultar se foi pago); payment_url é o link do
        // NuPay; gateway_checked_at limita a checagem a 1x a cada 15s.
        $ordCols = [
            'gateway_ref' => "VARCHAR(100) NOT NULL DEFAULT ''",
            'payment_url' => "TEXT NULL",
            'gateway_checked_at' => "DATETIME NULL",
        ];
        foreach ($ordCols as $col => $def) {
            $exists = $pdo->query("SHOW COLUMNS FROM orders LIKE '" . $col . "'")->fetch();
            if (!$exists) $pdo->exec("ALTER TABLE orders ADD COLUMN " . $col . " " . $def);
        }
    } catch (Throwable $e) {
        error_log('ensure_payment_columns: ' . $e->getMessage());
    }
}

// Efí: onde o certificado .pem (convertido do .p12 no upload) fica
// guardado. FORA da raiz pública (/var/www/html): o Apache nunca serve
// daqui. O volume efi-certs do docker-compose faz o arquivo sobreviver
// ao redeploy; sem o volume (deploy antigo), cai no cache/ — que persiste
// no volume php-cache e é bloqueado pelo .htaccess (403 direto).
// EFI_CERT_DIR (env) permite apontar outro lugar. Nunca devolve um
// caminho dentro de pasta servida sem proteção.
function efi_cert_dir() {
    $dir = trim((string)(getenv('EFI_CERT_DIR') ?: ''));
    if ($dir === '') $dir = '/var/www/private';
    if (!is_dir($dir)) @mkdir($dir, 0700, true);
    if (is_dir($dir) && is_writable($dir)) return rtrim($dir, '/');
    $fb = __DIR__ . '/cache';
    if (!is_dir($fb)) @mkdir($fb, 0755, true);
    return $fb;
}

// Garante a coluna legada users.session_token em bancos antigos (ela
// continua existindo: guarda o token MAIS RECENTE, usado na migração
// graciosa de current_user()). Mesmo padrão do ensure_payment_columns.
function ensure_user_columns($pdo) {
    static $done = false;
    if ($done) return;
    $done = true;
    try {
        $exists = $pdo->query("SHOW COLUMNS FROM users LIKE 'session_token'")->fetch();
        if (!$exists) $pdo->exec("ALTER TABLE users ADD COLUMN session_token VARCHAR(64) NOT NULL DEFAULT ''");
    } catch (Throwable $e) {
        error_log('ensure_user_columns: ' . $e->getMessage());
    }
}

// Sessões por plano (tudo51/B5 — substitui a sessão ÚNICA do tudo20):
// a tabela user_sessions guarda UM token por aparelho logado; o limite é
// plans.screens do plano do usuário (Quinzenal 1, Mensal 1, Anual 2).
// A coluna legada users.session_token continua guardando só o token MAIS
// RECENTE — ela só serve para a migração graciosa em current_user().
// Mesmo padrão de auto-ALTER do ensure_payment_columns.
function ensure_sessions_schema($pdo) {
    static $done = false;
    if ($done) return;
    $done = true;
    try {
        $pdo->exec("CREATE TABLE IF NOT EXISTS user_sessions (id BIGINT AUTO_INCREMENT PRIMARY KEY, user_id INT NOT NULL, token VARCHAR(255) NOT NULL UNIQUE, device_label VARCHAR(100) NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, last_seen_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, INDEX(user_id)) ENGINE=InnoDB");
        $exists = $pdo->query("SHOW COLUMNS FROM plans LIKE 'screens'")->fetch();
        if (!$exists) $pdo->exec("ALTER TABLE plans ADD COLUMN screens INT NOT NULL DEFAULT 1");
    } catch (Throwable $e) {
        error_log('ensure_sessions_schema: ' . $e->getMessage());
    }
}

// Catálogo em cache no MySQL (tudo52 — cache do catálogo):
// o cache em arquivo (api.php, cache/*.json) some a cada rebuild do
// container e o Next perde o cache em memória a cada restart — depois de
// cada deploy a primeira navegação esperava o painel gerar 41 mil filmes
// ao vivo (30-60s). Estas tabelas sobrevivem ao deploy (o banco é um
// serviço separado com volume) e são a fonte do `catalog_snapshot`:
//   catalog_items — um registro por título do painel (filme/série), com
//     o meta mínimo para alimentar os cards sem chamada ao vivo (nome,
//     ano, nota, pôster/backdrop, id do painel, tipo, categoria).
//   catalog_meta  — chave/valor do sync (synced_at, contagens, categorias
//     em JSON na ordem do painel).
// Criadas AUTOMATICAMENTE (mesmo padrão do ensure_sessions_schema): não
// há migração manual — na primeira requisição após o deploy as tabelas
// já existem (vazias); o `catalog_snapshot` cai para o painel ao vivo
// até o primeiro sync (refresh em 2º plano ou cron-sync-catalog.php).
// Adulto NÃO é filtrado aqui: o sync guarda tudo e o filtro por sessão
// (filter_adult_items) acontece na hora de servir, como no cache em
// arquivo. NADA de TV ao vivo: só kind 'movie' | 'series'.
function ensure_catalog_schema($pdo) {
    static $done = false;
    if ($done) return;
    $done = true;
    try {
        $pdo->exec("CREATE TABLE IF NOT EXISTS catalog_items (kind VARCHAR(10) NOT NULL, panel_id INT NOT NULL, name VARCHAR(500) NOT NULL, clean_name VARCHAR(500) NOT NULL DEFAULT '', year SMALLINT NULL, rating DECIMAL(3,1) NULL, poster TEXT NULL, backdrop TEXT NULL, plot TEXT NULL, category_id VARCHAR(20) NULL, category_name VARCHAR(150) NULL, ext VARCHAR(10) NULL, sort_order INT NOT NULL DEFAULT 0, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (kind, panel_id), INDEX idx_catalog_cat (category_id), INDEX idx_catalog_updated (updated_at)) ENGINE=InnoDB");
        $pdo->exec("CREATE TABLE IF NOT EXISTS catalog_meta (meta_key VARCHAR(50) NOT NULL PRIMARY KEY, meta_value TEXT NULL, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP) ENGINE=InnoDB");
    } catch (Throwable $e) {
        error_log('ensure_catalog_schema: ' . $e->getMessage());
    }
}

// Quantas sessões simultâneas o plano do usuário permite (default 1:
// sem plano, plano sem screens, ou qualquer erro de leitura).
function user_screens_limit($pdo, $userId) {
    try {
        $stmt = $pdo->prepare("SELECT p.screens FROM users u LEFT JOIN plans p ON p.id = u.plan_id WHERE u.id = ? LIMIT 1");
        $stmt->execute([intval($userId)]);
        $s = (int)($stmt->fetchColumn() ?: 0);
        return $s > 0 ? $s : 1;
    } catch (Throwable $e) {
        return 1;
    }
}

// Apaga a linha da sessão (logout): sem ela o token continuaria válido
// até o próximo login expulsá-lo. Chamado pela action `logout` de api.php.
// tudo55: apaga JUNTO os tokens lembrar-de-mim vinculados a esta sessão —
// sem isso o cookie persistente restauraria uma sessão que já morreu.
function revoke_session_token($pdo, $userId, $token) {
    if ($token === '' || $token === null) return;
    try {
        ensure_sessions_schema($pdo);
        $pdo->prepare("DELETE FROM user_sessions WHERE user_id = ? AND token = ?")->execute([intval($userId), (string)$token]);
        revoke_remember_tokens_for_session($pdo, (string)$token);
    } catch (Throwable $e) {
        error_log('revoke_session_token: ' . $e->getMessage());
    }
}

// Gera um token novo, registra como sessão do usuário e devolve. Chamado
// no login. Devolve false quando o login é BLOQUEADO pela trava de telas
// (as telas do plano estão ocupadas por aplicativo — ver abaixo); quem
// chama tem que tratar o false e recusar o login.
// TRAVA UNIFICADA (01/12): o limite do plano vale para site + aplicativo
// JUNTOS — conta TODAS as sessões ativas. Se as telas estão cheias e há
// uma sessão DO SITE ativa, o login novo expulsa a mais antiga DO SITE
// (sessão única do site mantida); se as telas estão ocupadas só por
// aplicativo, BLOQUEIA (devolve false) sem expulsar ninguém.
// As linhas de aparelho do shim (device_label 'apk:...') NUNCA são
// apagadas aqui: elas pertencem à trava de telas do aplicativo/TV.
function mint_session_token($pdo, $userId, $deviceLabel = null) {
    $token = bin2hex(random_bytes(32));
    try {
        ensure_sessions_schema($pdo);
        $limit = user_screens_limit($pdo, $userId);
        // Admin passa direto (mesma regra do shim): a trava de telas não
        // bloqueia o administrador — ele precisa entrar para testar e
        // administrar mesmo com telas ocupadas.
        $isAdmin = false;
        try {
            $roleStmt = $pdo->prepare("SELECT role FROM users WHERE id = ? LIMIT 1");
            $roleStmt->execute([intval($userId)]);
            $isAdmin = (($roleStmt->fetchColumn() ?: '') === 'admin');
        } catch (Throwable $e) {
            $isAdmin = false;
        }
        // TRAVA DE TELAS UNIFICADA (01/12): o limite do plano vale para
        // site + aplicativo JUNTOS. Conta TODAS as sessões ativas
        // (last_seen_at nos últimos 30 min — mesmo TTL do shim,
        // IBO_DEVICE_SESSION_TTL_MIN). Antes, aqui só contava as
        // sessões DO SITE: com os apps logados primeiro (linhas
        // 'apk:') e 0 linhas de site, o site achava que tinha tela
        // livre e entrava — os 3 ficavam assistindo ao mesmo tempo.
        // Se as telas estão cheias, tenta liberar uma expulsando a
        // sessão DO SITE mais antiga (o comportamento de sessão única
        // do site é mantido: um login novo no site continua expulsando
        // a sessão antiga DO SITE). Linhas de aparelho ('apk:...')
        // NUNCA são apagadas aqui — se as telas estão ocupadas só por
        // aplicativo, o login do site é BLOQUEADO (devolve false) e
        // não expulsa o aparelho.
        $ttlMin = 30; // mesmo TTL do shim (IBO_DEVICE_SESSION_TTL_MIN)
        if ($isAdmin) {
            // Admin: comportamento antigo — conta e expulsa SÓ as
            // sessões do site, nunca bloqueia.
            $countStmt = $pdo->prepare("SELECT COUNT(*) FROM user_sessions WHERE user_id = ? AND (device_label IS NULL OR device_label NOT LIKE 'apk:%')");
            $countStmt->execute([intval($userId)]);
            $count = (int)$countStmt->fetchColumn();
            if ($count >= $limit) {
                $excess = $count - $limit + 1;
                $oldStmt = $pdo->prepare("SELECT id, token FROM user_sessions WHERE user_id = ? AND (device_label IS NULL OR device_label NOT LIKE 'apk:%') ORDER BY last_seen_at ASC, id ASC LIMIT " . intval($excess));
                $oldStmt->execute([intval($userId)]);
                foreach ($oldStmt->fetchAll() as $oldRow) {
                    $pdo->prepare("DELETE FROM user_sessions WHERE id = ?")->execute([(int)$oldRow['id']]);
                    // tudo55: a sessão expulsa leva junto o seu token
                    // lembrar-de-mim — sem isso o aparelho antigo restauraria
                    // sozinho a sessão que o novo login acabou de encerrar.
                    revoke_remember_tokens_for_session($pdo, (string)$oldRow['token']);
                }
            }
        } else {
            $activeStmt = $pdo->prepare("SELECT id, token, device_label FROM user_sessions WHERE user_id = ? AND last_seen_at >= (NOW() - INTERVAL " . $ttlMin . " MINUTE) ORDER BY last_seen_at ASC, id ASC");
            $activeStmt->execute([intval($userId)]);
            $active = $activeStmt->fetchAll();
            if (count($active) >= $limit) {
                $siteRow = null;
                foreach ($active as $row) {
                    $dl = (string)($row['device_label'] ?? '');
                    if ($dl === '' || strpos($dl, 'apk:') !== 0) { $siteRow = $row; break; }
                }
                if ($siteRow === null) {
                    error_log('mint_session_token: login BLOQUEADO user_id=' . intval($userId) . ' ativas=' . count($active) . ' limite=' . $limit . ' (telas ocupadas por aplicativo).');
                    return false;
                }
                $pdo->prepare("DELETE FROM user_sessions WHERE id = ?")->execute([(int)$siteRow['id']]);
                // tudo55: a sessão expulsa leva junto o seu token
                // lembrar-de-mim — sem isso o aparelho antigo restauraria
                // sozinho a sessão que o novo login acabou de encerrar.
                revoke_remember_tokens_for_session($pdo, (string)$siteRow['token']);
            }
            // Limpeza: apaga as sessões DO SITE vencidas (paradas há mais
            // de 30 min) para manter a sessão única do site — senão uma
            // sessão velha poderia reviver pelo lembrar-de-mim depois.
            // Linhas de aparelho ('apk:...') NUNCA são tocadas aqui.
            $staleStmt = $pdo->prepare("SELECT id, token FROM user_sessions WHERE user_id = ? AND (device_label IS NULL OR device_label NOT LIKE 'apk:%') AND last_seen_at < (NOW() - INTERVAL " . $ttlMin . " MINUTE)");
            $staleStmt->execute([intval($userId)]);
            foreach ($staleStmt->fetchAll() as $staleRow) {
                $pdo->prepare("DELETE FROM user_sessions WHERE id = ?")->execute([(int)$staleRow['id']]);
                revoke_remember_tokens_for_session($pdo, (string)$staleRow['token']);
            }
        }
        $pdo->prepare("INSERT INTO user_sessions (user_id, token, device_label) VALUES (?, ?, ?)")->execute([intval($userId), $token, $deviceLabel]);
        $pdo->prepare("UPDATE users SET session_token = ? WHERE id = ?")->execute([$token, intval($userId)]);
    } catch (Throwable $e) {
        error_log('mint_session_token: ' . $e->getMessage());
        // Reserva: mantém o comportamento antigo (só a coluna legada),
        // para o login não quebrar se a tabela de sessões falhar.
        try {
            $pdo->prepare("UPDATE users SET session_token = ? WHERE id = ?")->execute([$token, intval($userId)]);
        } catch (Throwable $e2) {
            error_log('mint_session_token fallback: ' . $e2->getMessage());
        }
    }
    return $token;
}

// ---------- login persistente (tudo55): token "lembrar de mim" ----------
// CAUSA RAIZ: a sessão PHP é curta por desenho — este arquivo nunca definiu
// session.cookie_lifetime (default 0: o PHPSESSID é cookie de sessão, morre
// ao fechar o navegador/app) nem session.gc_maxlifetime (default 1440s: os
// dados da sessão no servidor podem ser coletados após 24 min parado). O
// login só gravava $_SESSION + o token em user_sessions — não havia NENHUM
// cookie persistente. Fechou o app/site = login de novo (a sessão do junior
// não estava ativa no início do teste do tudo54 por isso). O Next.js só
// repassa o cookie PHP verbatim, então herdava a vida curta. O FIX É NO
// SERVIDOR: o APK é um WebView puro com cookies aceitos por padrão
// (MainActivity não mexe no CookieManager) — um cookie com Expires
// sobrevive ao fechamento do app sem mudar nada no APK.
// Como funciona: no login, além da sessão, é emitido um token lembrar-de-
// mim (selector público + validator secreto de 32 bytes aleatórios). O
// validator NUNCA é guardado cru: só o hash SHA-256 vai para a tabela
// remember_tokens. O cookie `nf_remember` (HttpOnly + Secure + SameSite=Lax,
// 30 dias) carrega "selector:validator". Sem sessão PHP válida, o
// current_user() tenta restaurar a sessão por esse token — e SÓ restaura se
// a sessão user_sessions que ele referencia AINDA EXISTIR (outro aparelho
// logando com o limite de telas, ou logout, apaga a sessão E o token junto
// — a regra de sessão única do tudo20/tudo51 continua valendo). O token
// restaura só a SESSÃO (identidade); o check de plano (canWatch) continua
// sendo feito normalmente depois.
// O validator NÃO gira na restauração DE PROPÓSITO: o middleware do Next
// chama `me` a cada navegação e NÃO repassa Set-Cookie ao navegador — se o
// validator mudasse ali, o cookie do navegador ficaria inválido e o usuário
// cairia no login na navegação seguinte. O que desliza é a validade: a cada
// uso o expires_at no banco vai para +30 dias e o cookie é reemitido com o
// MESMO valor e Expires novo — a reemissão chega ao navegador pela rota
// /api/panel/me (que repassa Set-Cookie); se ela se perder no caminho, o
// cookie antigo continua válido até o Expires original (30 dias do login).
define('REMEMBER_COOKIE_NAME', 'nf_remember');
define('REMEMBER_TOKEN_TTL', 30 * 24 * 3600); // 30 dias, em segundos

// Tabela do token lembrar-de-mim (auto-criação, mesmo padrão do
// ensure_catalog_schema do tudo52): NENHUMA migração manual no banco vivo.
//   selector — identificador público da linha (24 hex), usado no lookup.
//   token_hash — SHA-256 do validator (o validator cru nunca é guardado).
//   session_token — a sessão user_sessions que este token restaura; quando
//     ela morre (logout / expulsa por outro aparelho), o token morre junto.
//   expires_at — validade deslizante (renovada a cada uso, +30 dias).
function ensure_remember_schema($pdo) {
    static $done = false;
    if ($done) return;
    $done = true;
    try {
        $pdo->exec("CREATE TABLE IF NOT EXISTS remember_tokens (id BIGINT AUTO_INCREMENT PRIMARY KEY, user_id INT NOT NULL, selector VARCHAR(32) NOT NULL UNIQUE, token_hash CHAR(64) NOT NULL, session_token VARCHAR(255) NOT NULL, device_label VARCHAR(100) NULL, expires_at DATETIME NOT NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, last_used_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, INDEX(user_id), INDEX(expires_at), INDEX(session_token)) ENGINE=InnoDB");
    } catch (Throwable $e) {
        error_log('ensure_remember_schema: ' . $e->getMessage());
    }
}

function remember_cookie_options($expires) {
    return [
        'expires' => (int)$expires,
        'path' => '/',
        'domain' => '',
        'secure' => true,
        'httponly' => true,
        'samesite' => 'Lax',
    ];
}

// Emite o token lembrar-de-mim para ESTA sessão e grava o cookie. Chamado
// no login/cadastro, logo após mint_session_token(). Se o banco falhar, só
// loga — o login continua valendo (só não persiste por 30 dias).
function mint_remember_token($pdo, $userId, $sessionToken, $deviceLabel = null) {
    if ($sessionToken === '' || $sessionToken === null) return;
    try {
        ensure_remember_schema($pdo);
        $selector = bin2hex(random_bytes(12));  // 24 hex — identifica a linha
        $validator = bin2hex(random_bytes(32)); // 64 hex — o segredo (nunca guardado cru)
        $hash = hash('sha256', $validator);
        $pdo->prepare("INSERT INTO remember_tokens (user_id, selector, token_hash, session_token, device_label, expires_at) VALUES (?, ?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL 30 DAY))")->execute([intval($userId), $selector, $hash, (string)$sessionToken, $deviceLabel]);
        setcookie(REMEMBER_COOKIE_NAME, $selector . ':' . $validator, remember_cookie_options(time() + REMEMBER_TOKEN_TTL));
    } catch (Throwable $e) {
        error_log('mint_remember_token: ' . $e->getMessage());
    }
}

// Apaga o cookie lembrar-de-mim do navegador (logout). A revogação no banco
// é feita por revoke_remember_tokens_for_session().
function clear_remember_cookie() {
    setcookie(REMEMBER_COOKIE_NAME, '', remember_cookie_options(time() - 3600));
}

// Apaga os tokens lembrar-de-mim vinculados a UMA sessão (logout, ou a
// sessão expulsa por outro aparelho). Sem isso o token restauraria uma
// sessão que já morreu.
function revoke_remember_tokens_for_session($pdo, $sessionToken) {
    if ($sessionToken === '' || $sessionToken === null) return;
    try {
        ensure_remember_schema($pdo);
        $pdo->prepare("DELETE FROM remember_tokens WHERE session_token = ?")->execute([(string)$sessionToken]);
    } catch (Throwable $e) {
        error_log('revoke_remember_tokens_for_session: ' . $e->getMessage());
    }
}

// Restaura a sessão a partir do cookie lembrar-de-mim. Chamado por
// current_user() quando não há sessão PHP ativa. Devolve true se restaurou.
// Regras: token expirado, validator errado ou sessão vinculada morta =
// token apagado + cookie limpo. Se a sessão morreu porque outro aparelho
// entrou, o flag session_token_mismatch é setado para o `me` devolver
// sessionEnded e o app mostrar o motivo certo em vez de só cair no login.
function restore_remember_session($pdo) {
    $raw = (string)($_COOKIE[REMEMBER_COOKIE_NAME] ?? '');
    if ($raw === '') return false;
    $parts = explode(':', $raw, 2);
    if (count($parts) !== 2 || !preg_match('/^[0-9a-f]{24}$/', $parts[0]) || !preg_match('/^[0-9a-f]{64}$/', $parts[1])) {
        clear_remember_cookie();
        return false;
    }
    [$selector, $validator] = $parts;
    try {
        ensure_remember_schema($pdo);
        $stmt = $pdo->prepare("SELECT * FROM remember_tokens WHERE selector = ? LIMIT 1");
        $stmt->execute([$selector]);
        $row = $stmt->fetch() ?: null;
        if (!$row) {
            clear_remember_cookie();
            return false;
        }
        if (!hash_equals((string)$row['token_hash'], hash('sha256', $validator))) {
            // Validator errado: possível roubo/tentativa — apaga a linha.
            $pdo->prepare("DELETE FROM remember_tokens WHERE id = ?")->execute([(int)$row['id']]);
            clear_remember_cookie();
            return false;
        }
        if (strtotime((string)$row['expires_at']) <= time()) {
            $pdo->prepare("DELETE FROM remember_tokens WHERE id = ?")->execute([(int)$row['id']]);
            clear_remember_cookie();
            return false;
        }
        // A sessão vinculada ainda existe? Se outro aparelho entrou e a
        // expulsou (limite de telas) ou houve logout, ela não existe mais
        // — o token morre junto e o usuário volta ao login com o motivo.
        $sStmt = $pdo->prepare("SELECT id FROM user_sessions WHERE user_id = ? AND token = ? LIMIT 1");
        $sStmt->execute([(int)$row['user_id'], (string)$row['session_token']]);
        if (!$sStmt->fetch()) {
            $pdo->prepare("DELETE FROM remember_tokens WHERE id = ?")->execute([(int)$row['id']]);
            $GLOBALS['session_token_mismatch'] = true;
            clear_remember_cookie();
            return false;
        }
        $uStmt = $pdo->prepare("SELECT * FROM users WHERE id = ? LIMIT 1");
        $uStmt->execute([(int)$row['user_id']]);
        $user = $uStmt->fetch() ?: null;
        if (!$user) {
            $pdo->prepare("DELETE FROM remember_tokens WHERE id = ?")->execute([(int)$row['id']]);
            clear_remember_cookie();
            return false;
        }
        // Desliza a validade: +30 dias a cada uso, e reemite o cookie com
        // o MESMO valor e Expires novo (sem girar o validator — ver o
        // comentário no topo do bloco).
        $pdo->prepare("UPDATE remember_tokens SET expires_at = DATE_ADD(NOW(), INTERVAL 30 DAY), last_used_at = NOW() WHERE id = ?")->execute([(int)$row['id']]);
        setcookie(REMEMBER_COOKIE_NAME, $selector . ':' . $validator, remember_cookie_options(time() + REMEMBER_TOKEN_TTL));
        $reopened = false;
        if (session_status() !== PHP_SESSION_ACTIVE) {
            session_start();
            $reopened = true;
        }
        session_regenerate_id(true);
        $_SESSION['user_id'] = (int)$user['id'];
        $_SESSION['user_name'] = $user['name'];
        $_SESSION['user_email'] = $user['email'];
        $_SESSION['user_role'] = $user['role'];
        $_SESSION['session_token'] = (string)$row['session_token'];
        unset($_SESSION['profile_id'], $_SESSION['profile_name'], $_SESSION['profile_kids'], $_SESSION['adult_ok']);
        if ($reopened) session_write_close();
        return true;
    } catch (Throwable $e) {
        error_log('restore_remember_session: ' . $e->getMessage());
        return false;
    }
}

// Normaliza a URL do painel: aceita o que o usuário colar (URL completa do
// M3U, URL com /player_api.php, sem esquema, com barra no fim) e devolve só
// esquema://host:porta — que é o que o player_api.php e o stream precisam.
// Sem isso, colar a URL completa do M3U quebra TODAS as chamadas (404),
// enquanto outros painéis cadastrados como URL limpa funcionam.
function normalize_panel_url($url) {
    $url = trim((string)$url);
    if ($url === '') return '';
    $url = trim($url, " \t\n\r\0\x0B\"'");
    if (!preg_match('#^https?://#i', $url)) {
        $url = 'http://' . $url;
    }
    $parsed = parse_url($url);
    if (empty($parsed['host'])) return $url;
    $scheme = strtolower($parsed['scheme'] ?? 'http');
    if (!in_array($scheme, ['http', 'https'], true)) $scheme = 'http';
    $host = $parsed['host'];
    $port = isset($parsed['port']) ? ':' . intval($parsed['port']) : '';
    return $scheme . '://' . $host . $port;
}

// Base usada para falar com o painel: se houver um proxy configurado
// (panel_proxy), TODAS as chamadas (API e streams) passam por ele, com o
// caminho preservado. Sem proxy, usa a URL do painel normalizada.
// O proxy existe porque alguns painéis só respondem à API para IPs
// liberados (o cPanel está liberado, a Oracle não). O proxy fica no cPanel
// e encaminha para o painel — ver proxy-painel.php na raiz do projeto.
function panel_base_url($settings) {
    $proxy = trim((string)($settings['panel_proxy'] ?? ''));
    if ($proxy !== '') {
        return rtrim($proxy, '/');
    }
    return normalize_panel_url($settings['sigma_url'] ?? '');
}

// ---- Failover AUTOMÁTICO do servidor do painel ----
// Quando o servidor ativo cai, o sistema troca SOZINHO para o reserva,
// sem ninguém clicar em nada. Funciona por tentativa: cada chamada ao
// painel tenta os servidores da tabela panel_servers na ordem (ativo
// primeiro, depois os demais na ordem de cadastro); o primeiro que
// responder HTTP 200 com corpo válido vence — e, se não for o ativo
// atual, ele é PROMOVIDO a ativo (is_active=1) na hora, com limpeza do
// cache do catálogo + da lista M3U e aviso no Telegram do dono.
// Com 1 servidor só (o caso de hoje), o comportamento é o de antes: tenta
// ele e, se falhar, falha como antes. Sem a tabela ou sem linhas, o
// settings id=1 é o único candidato (fallback exato de hoje).
// O shim (ibo-shim/common.php) tem o mesmo motor (ibo_*), porque ele roda
// independente deste app; os dois leem a mesma tabela panel_servers, então
// a promoção feita por um lado vale para o outro na requisição seguinte.

// Lista os servidores candidatos, ativo primeiro, depois os demais na
// ordem de cadastro. Cada item: id, name, url, username, password,
// is_active, panel_proxy (o proxy é global, vem do settings id=1).
function panel_failover_candidates($pdo) {
    $fallback = null;
    try {
        $row = $pdo->query("SELECT * FROM settings WHERE id = 1 LIMIT 1")->fetch();
        if ($row) $fallback = $row;
    } catch (Throwable $e) {
        // sem settings: os candidatos ficam vazios e a chamada falha
    }
    $proxy = trim((string)($fallback['panel_proxy'] ?? ''));
    // Sem proxy, as chamadas vão direto da Oracle — e o painel devolve
    // 404 p/ IP fora da whitelist (só o cPanel é liberado). Avisa uma vez
    // por requisição (static); o 404 direto NÃO é tratado como queda (ver
    // panel_request_with_failover) — o aviso é só p/ diagnosticar.
    static $warnedDirect = false;
    if ($proxy === '' && !$warnedDirect) {
        $warnedDirect = true;
        error_log('panel_failover: panel_proxy vazio — chamadas ao painel vao direto da Oracle; o painel devolve 404 p/ IP fora da whitelist. Configure o proxy (cPanel) p/ o failover nao ver 404 indevido.');
    }
    try {
        $has = $pdo->query("SHOW TABLES LIKE 'panel_servers'")->fetch();
        if ($has) {
            $rows = $pdo->query("SELECT * FROM panel_servers ORDER BY is_active DESC, id ASC")->fetchAll();
            if (!empty($rows)) {
                $out = [];
                foreach ($rows as $r) {
                    $out[] = [
                        'id' => (int)$r['id'],
                        'name' => (string)$r['name'],
                        'url' => (string)$r['url'],
                        'username' => (string)($r['username'] ?? ''),
                        'password' => (string)($r['password'] ?? ''),
                        'is_active' => (int)$r['is_active'] === 1,
                        'panel_proxy' => $proxy,
                    ];
                }
                return $out;
            }
        }
    } catch (Throwable $e) {
        error_log('panel_failover_candidates: ' . $e->getMessage());
    }
    // Sem tabela ou sem linhas: o settings id=1 é o único candidato.
    // (O default 'http://seuservidor.com:8080' é o mesmo do get_settings
    // quando não há linha id=1 — nunca acontece na prática.)
    return [[
        'id' => null,
        'name' => 'Principal',
        'url' => (string)($fallback['sigma_url'] ?? 'http://seuservidor.com:8080'),
        'username' => (string)($fallback['sigma_username'] ?? ''),
        'password' => (string)($fallback['sigma_password'] ?? ''),
        'is_active' => true,
        'panel_proxy' => $proxy,
    ]];
}

// Monta a URL da chamada para UM candidato.
// $path: '/player_api.php', '/get.php' ou o caminho do stream
// ('/movie/{USER}/{PASS}/123.mp4' — {USER}/{PASS} viram as credenciais
// DO SERVIDOR candidato). $params: query (ex.: ['action' => 'get_series']).
// player_api.php / get.php recebem username/password do candidato na query;
// com proxy, o parâmetro panel= diz ao proxy QUAL painel usar.
function panel_failover_build_url($cand, $path, $params) {
    $proxy = trim((string)($cand['panel_proxy'] ?? ''));
    $base = $proxy !== '' ? rtrim($proxy, '/') : normalize_panel_url($cand['url']);
    $path = str_replace(
        ['{USER}', '{PASS}'],
        [rawurlencode($cand['username']), rawurlencode($cand['password'])],
        (string)$path
    );
    $q = is_array($params) ? $params : [];
    if (!isset($q['username']) && (strpos($path, 'player_api.php') !== false || strpos($path, 'get.php') !== false)) {
        $q = array_merge(['username' => $cand['username'], 'password' => $cand['password']], $q);
    }
    if ($proxy !== '' && !isset($q['panel'])) {
        $q['panel'] = normalize_panel_url($cand['url']);
    }
    $qs = http_build_query($q);
    if ($qs === '') return $base . $path;
    $sep = strpos($path, '?') !== false ? '&' : '?';
    return $base . $path . $sep . $qs;
}

// Aviso no Telegram quando há promoção automática. Usa as credenciais que
// já existem nas settings (telegram_notify_token / telegram_notify_chat_id
// — as mesmas do botão "Avisar que não funcionou"). Sem elas, NÃO quebra
// o failover: só registra no error_log. Nunca joga exceção e nunca registra
// o token no log (só o código HTTP / erro cURL, como o report_broken).
function panel_failover_notify($pdo, $failed, $promoted, $when) {
    try {
        $row = $pdo->query("SELECT telegram_notify_token, telegram_notify_chat_id FROM settings WHERE id = 1 LIMIT 1")->fetch();
    } catch (Throwable $e) {
        $row = false;
    }
    $token = trim((string)($row['telegram_notify_token'] ?? ''));
    $chat = trim((string)($row['telegram_notify_chat_id'] ?? ''));
    if ($token === '' || $chat === '') {
        error_log('panel_failover: alerta Telegram nao enviado — telegram_notify_token/chat_id nao configurados nas settings.');
        return false;
    }
    $text = "⚠️ CinePlus — failover automático do servidor do painel\n"
        . "Ativo caiu: " . $failed['name'] . " (" . $failed['url'] . ")\n"
        . "Reserva assumiu: " . $promoted['name'] . " (" . $promoted['url'] . ")\n"
        . "Hora: " . $when;
    try {
        $ch = curl_init();
        curl_setopt($ch, CURLOPT_URL, 'https://api.telegram.org/bot' . $token . '/sendMessage');
        curl_setopt($ch, CURLOPT_POST, true);
        curl_setopt($ch, CURLOPT_POSTFIELDS, http_build_query(['chat_id' => $chat, 'text' => $text, 'disable_web_page_preview' => 'true']));
        curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
        curl_setopt($ch, CURLOPT_TIMEOUT, 10);
        curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 5);
        $resp = curl_exec($ch);
        $http = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        $err = curl_error($ch);
        curl_close($ch);
        $dec = is_string($resp) ? json_decode($resp, true) : null;
        $sent = $resp !== false && $http === 200 && is_array($dec) && !empty($dec['ok']);
        if (!$sent) {
            error_log('panel_failover: alerta Telegram falhou (HTTP ' . $http . ($err !== '' ? ', cURL: ' . $err : '') . ') — token/chat nao registrados no log.');
        }
        return $sent;
    } catch (Throwable $e) {
        error_log('panel_failover: alerta Telegram falhou (' . $e->getMessage() . ')');
        return false;
    }
}

// Promove $newServer a ativo (is_active=1) e invalida os caches — o mesmo
// que a troca manual (admin_servers_activate) faz. Trava anti-corrida:
// se outra requisição já promoveu outro servidor desde a leitura, não faz
// nada (nem manda outro alerta). Devolve true só quando promoveu.
// $failedServer: o servidor que caiu (name/url, para o log e o alerta).
function panel_failover_promote($pdo, $newServer, $failedServer) {
    if (empty($newServer['id'])) return false; // fallback settings: nada a promover
    $failedId = isset($failedServer['id']) ? (int)$failedServer['id'] : null;
    try {
        $pdo->beginTransaction();
        $current = $pdo->query("SELECT id FROM panel_servers WHERE is_active = 1 LIMIT 1 FOR UPDATE")->fetch();
        $currentId = $current ? (int)$current['id'] : null;
        if ($currentId !== $failedId) {
            // O ativo mudou desde a leitura (outra requisição já promoveu).
            $pdo->rollBack();
            return false;
        }
        $pdo->exec("UPDATE panel_servers SET is_active = 0");
        $stmt = $pdo->prepare("UPDATE panel_servers SET is_active = 1 WHERE id = ?");
        $stmt->execute([(int)$newServer['id']]);
        $pdo->commit();
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        error_log('panel_failover_promote: ' . $e->getMessage());
        return false;
    }
    // Mesmo que a troca manual: catálogo em cache (arquivo + MySQL) e lista
    // M3U do shim são invalidados — o próximo acesso busca no painel novo.
    clear_catalog_cache();
    @unlink(__DIR__ . '/cache/m3u-plus.txt');
    $now = date('d/m/Y H:i:s');
    error_log('panel_failover: servidor ativo "' . $failedServer['name'] . '" (' . $failedServer['url'] . ') caiu; reserva "' . $newServer['name'] . '" (' . $newServer['url'] . ') assumiu em ' . $now . '.');
    panel_failover_notify($pdo, $failedServer, $newServer, $now);
    return true;
}

// Chamada ao painel com failover automático.
// $path / $params: ver panel_failover_build_url(). $timeoutSegs: timeout
// total por tentativa (o de conexão é 10 s, igual ao call_sigma).
// $expect: 'json' (o corpo tem que ser JSON válido), 'm3u' (tem que começar
// com #EXTM3U) ou 'any' (só precisa ser não-vazio, p/ playlists/streams).
// FALHA DE SERVIDOR (tenta o próximo): erro de curl/conexão, timeout,
// HTTP 5xx, corpo vazio ou corpo inválido para o $expect. HTTP 4xx (404
// incluído) NÃO é queda: o servidor respondeu, só o conteúdo/endpoint não
// foi achado — devolve ao chamador como "não achado" sem tentar o próximo
// e sem promover ninguém. Tratar 404 como queda fazia o failover oscilar
// (diagnóstico 01/12 02:56–03:00 UTC: os dois servidores davam 404 e o
// ativo trocava sem parar). SUCESSO: HTTP 200 + corpo válido.
// No primeiro sucesso, se quem respondeu NÃO é o ativo atual, promove ele.
// Devolve ['error'=>false,'code'=>200,'body'=>...,'url'=>...,'server'=>cand]
// ou ['error'=>true,'message'=>...,'server'=>null].
function panel_request_with_failover($pdo, $path, $params = [], $timeoutSegs = 30, $expect = 'json') {
    $candidates = panel_failover_candidates($pdo);
    $activeId = null;
    foreach ($candidates as $c) {
        if (!empty($c['is_active'])) { $activeId = $c['id']; break; }
    }
    $lastError = 'Nenhum servidor do painel respondeu.';
    foreach ($candidates as $cand) {
        $url = panel_failover_build_url($cand, $path, $params);
        $ch = curl_init();
        curl_setopt($ch, CURLOPT_URL, $url);
        curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
        curl_setopt($ch, CURLOPT_USERAGENT, 'CinePlus-WebPlayer/1.0');
        curl_setopt($ch, CURLOPT_TIMEOUT, (int)$timeoutSegs);
        curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 10);
        curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, false);
        curl_setopt($ch, CURLOPT_SSL_VERIFYHOST, false);
        $body = curl_exec($ch);
        $err = curl_error($ch);
        $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $finalUrl = (string)curl_getinfo($ch, CURLINFO_EFFECTIVE_URL);
        curl_close($ch);
        // HTTP 4xx (404 incluído) = o servidor RESPONDEU (está no ar), mas
        // o conteúdo/endpoint não foi achado. NÃO é queda de servidor: não
        // tenta o próximo servidor e não promove ninguém — devolve ao
        // chamador como "não achado". Atenção: o painel também devolve 404
        // p/ IP fora da whitelist — sem panel_proxy, a chamada direta da
        // Oracle dá 404 com o painel no ar; o caminho certo é o proxy.
        if ($body !== false && $err === '' && $code >= 400 && $code < 500) {
            $direct = trim((string)($cand['panel_proxy'] ?? '')) === '';
            error_log('panel_failover: servidor "' . $cand['name'] . '" (' . $cand['url'] . ') respondeu HTTP ' . $code . ' — servidor no ar, conteudo/endpoint nao achado; sem trocar de servidor.' . ($direct ? ' Chamada direta (sem panel_proxy); o painel devolve 404 p/ IP fora da whitelist — configure o proxy.' : ''));
            return ['error' => true, 'code' => $code, 'message' => 'Conteúdo não encontrado no painel (HTTP ' . $code . '). O servidor "' . $cand['name'] . '" respondeu — está no ar, não é queda; nenhum servidor foi trocado.', 'server' => $cand, 'not_found' => ($code === 404)];
        }
        $ok = false;
        $why = '';
        if ($body === false || $err !== '') { $why = $err !== '' ? $err : 'falha de conexao'; }
        elseif ($code !== 200) { $why = 'HTTP ' . $code; }
        elseif (trim((string)$body) === '') { $why = 'resposta vazia'; }
        elseif ($expect === 'json' && json_decode((string)$body, true) === null) { $why = 'JSON invalido'; }
        elseif ($expect === 'm3u' && substr(ltrim((string)$body), 0, 7) !== '#EXTM3U') { $why = 'nao e M3U'; }
        else { $ok = true; }
        if (!$ok) {
            $lastError = 'Servidor "' . $cand['name'] . '" (' . $cand['url'] . ') falhou: ' . $why;
            error_log('panel_failover: tentativa em "' . $cand['name'] . '" (' . $cand['url'] . ') falhou (' . $why . ').');
            continue;
        }
        // Sucesso: se quem respondeu não é o ativo atual, promove ele.
        if ($cand['id'] !== null && ($activeId === null || (int)$cand['id'] !== (int)$activeId)) {
            $failed = ['id' => $activeId, 'name' => 'nenhum ativo', 'url' => ''];
            if ($activeId !== null) {
                foreach ($candidates as $c) {
                    if ((int)$c['id'] === (int)$activeId) { $failed = $c; break; }
                }
            }
            panel_failover_promote($pdo, $cand, $failed);
        }
        return ['error' => false, 'code' => $code, 'body' => $body, 'url' => ($finalUrl !== '' ? $finalUrl : $url), 'server' => $cand];
    }
    return ['error' => true, 'message' => $lastError, 'server' => null];
}

// ---- URLs de stream opacas (esconder o fornecedor nas playlists) ----
// Mesmo mecanismo do shim (ibo-shim/common.php): com a chave IBO_M3U_KEY
// configurada (env do serviço PHP, qualquer string longa), URLs de stream
// de outros hosts viram um token opaco (stream.php?x=<token>). Sem a chave,
// o comportamento é o de antes — nada quebra até o dono ligar. Manter as
// duas cópias iguais (a do shim é independente porque o shim também roda
// fora deste app).
function stream_token_key() {
    $raw = getenv('IBO_M3U_KEY') ?: '';
    if ($raw === '') return '';
    return hash('sha256', $raw, true); // 32 bytes, qualquer formato de entrada
}
function stream_token_encrypt_url($url) {
    $key = stream_token_key();
    if ($key === '' || !function_exists('openssl_encrypt')) return '';
    $iv = random_bytes(16);
    $ct = openssl_encrypt($url, 'AES-256-CBC', $key, OPENSSL_RAW_DATA, $iv);
    if ($ct === false) return '';
    $b64 = base64_encode($iv . $ct);
    return rtrim(strtr($b64, '+/', '-_'), '=');
}
function stream_token_decrypt_url($token) {
    $key = stream_token_key();
    if ($key === '' || !function_exists('openssl_decrypt')) return '';
    $token = (string)$token;
    if ($token === '' || !preg_match('#^[A-Za-z0-9\-_]+$#', $token)) return '';
    $raw = base64_decode(strtr($token, '-_', '+/'), true);
    if ($raw === false || strlen($raw) <= 16) return '';
    $iv = substr($raw, 0, 16);
    $ct = substr($raw, 16);
    $url = openssl_decrypt($ct, 'AES-256-CBC', $key, OPENSSL_RAW_DATA, $iv);
    if (!is_string($url) || $url === '') return '';
    return $url;
}

// Usuário logado (cliente ou admin) — retorna a linha da tabela users ou null.
// tudo51 (B5): o token da sessão precisa EXISTIR em user_sessions daquele
// usuário (N sessões, limite = plans.screens). Se não existir, ESTA sessão
// foi encerrada (outro aparelho entrou e a expulsou, ou logout) — retorna
// null (o usuário é tratado como deslogado em tudo: me, stream, catálogo,
// admin). $GLOBALS['session_token_mismatch'] sinaliza o motivo para a ação
// `me` devolver sessionEnded e o app mostrar a mensagem certa.
// ATENÇÃO: a coluna legada users.session_token guarda só o token MAIS
// RECENTE — ela NÃO é mais o gate (com Anual 2 telas, o 1º aparelho tem
// token diferente dela e mesmo assim é válido). Ela só serve para a
// migração graciosa abaixo.
function current_user($pdo) {
    if (empty($_SESSION['user_id'])) {
        // tudo55: sem sessão PHP (fechou o navegador/app, ou os dados da
        // sessão expiraram no servidor após 24 min parado) — tenta
        // restaurar pelo token lembrar-de-mim antes de declarar deslogado.
        restore_remember_session($pdo);
    }
    if (empty($_SESSION['user_id'])) return null;
    // Garante as colunas/tabela antes de ler/gravar o token: o stream.php
    // chama current_user() antes de get_settings(), então não dá para
    // depender só do ensure de lá. O static $done faz isso custar pouco
    // por requisição, no máximo.
    ensure_user_columns($pdo);
    ensure_sessions_schema($pdo);
    $stmt = $pdo->prepare("SELECT * FROM users WHERE id = ? LIMIT 1");
    $stmt->execute([intval($_SESSION['user_id'])]);
    $user = $stmt->fetch() ?: null;
    if (!$user) return null;
    $dbToken = (string)($user['session_token'] ?? '');
    $sessToken = (string)($_SESSION['session_token'] ?? '');
    if ($sessToken === '') {
        $GLOBALS['session_token_mismatch'] = true;
        return null;
    }
    if ($dbToken === '') {
        // Conta criada antes do tudo20 (sem token): emite um token para
        // esta sessão e segue — o próximo login em outro aparelho a invalida.
        // Trava de telas (01/12): se o mint bloquear (telas ocupadas por
        // aplicativo), trata como sessão inválida.
        $newTok = mint_session_token($pdo, (int)$user['id']);
        if ($newTok === false) {
            $GLOBALS['session_token_mismatch'] = true;
            return null;
        }
        $_SESSION['session_token'] = $newTok;
        return $user;
    }
    try {
        $sStmt = $pdo->prepare("SELECT id FROM user_sessions WHERE user_id = ? AND token = ? LIMIT 1");
        $sStmt->execute([(int)$user['id'], $sessToken]);
        if ($sStmt->fetch()) {
            $pdo->prepare("UPDATE user_sessions SET last_seen_at = NOW() WHERE user_id = ? AND token = ?")->execute([(int)$user['id'], $sessToken]);
            return $user;
        }
        // Migração graciosa: sessão legada (token bate com a coluna
        // users.session_token, sem linha em user_sessions — quem estava
        // logado antes do deploy). Auto-registra sem derrubar ninguém,
        // se ainda couber no limite do plano. Conta TODAS as sessões
        // ativas (site + aplicativo, mesmos 30 min do mint_session_token
        // e do shim): se as telas estão ocupadas (por exemplo, por uma
        // TV ativa), a sessão legada NÃO é restaurada — o usuário cai
        // no login, que decide (bloqueia ou expulsa) pela regra unificada.
        if (hash_equals($dbToken, $sessToken)) {
            $limit = user_screens_limit($pdo, (int)$user['id']);
            $cStmt = $pdo->prepare("SELECT COUNT(*) FROM user_sessions WHERE user_id = ? AND last_seen_at >= (NOW() - INTERVAL 30 MINUTE)");
            $cStmt->execute([(int)$user['id']]);
            if ((int)$cStmt->fetchColumn() < $limit) {
                $pdo->prepare("INSERT INTO user_sessions (user_id, token) VALUES (?, ?)")->execute([(int)$user['id'], $sessToken]);
                return $user;
            }
        }
    } catch (Throwable $e) {
        error_log('current_user sessions: ' . $e->getMessage());
        // Sem a tabela (banco muito antigo / ensure falhou): aceita o
        // token legado para não derrubar todo mundo — o comportamento
        // do tudo20 como reserva.
        if (hash_equals($dbToken, $sessToken)) return $user;
    }
    $GLOBALS['session_token_mismatch'] = true;
    return null;
}

// O usuário pode assistir? SÓ status active E dentro da validade.
// tudo37: o 'trial' NÃO assiste mais — cadastro novo não ganha teste
// grátis (antes qualquer cadastro assistia 3h sem pagar). Só o pagamento
// (pedido aprovado no admin) ou o admin ativam a conta.
function user_can_watch($user) {
    if (!$user) return false;
    // Admin pode assistir (para testar o player com a conta do admin).
    if (($user['role'] ?? '') === 'admin') return true;
    if (($user['status'] ?? '') !== 'active') return false;
    if (empty($user['expires_at'])) return false;
    return strtotime($user['expires_at']) > time();
}

// Helpers de Autenticação
function is_logged_in() {
    return isset($_SESSION['user_id']);
}

function is_admin() {
    return isset($_SESSION['user_role']) && $_SESSION['user_role'] === 'admin';
}

function require_admin() {
    global $pdo;
    $u = current_user($pdo);
    if (!$u || ($u['role'] ?? '') !== 'admin') {
        header("Location: admin_login.php");
        exit;
    }
}

function require_login() {
    global $pdo;
    if (!current_user($pdo)) {
        header("Location: login.php");
        exit;
    }
}

// ---------- protecao CSRF (formularios POST) ----------
function csrf_token() {
    if (empty($_SESSION['csrf_token'])) {
        $_SESSION['csrf_token'] = bin2hex(random_bytes(32));
    }
    return $_SESSION['csrf_token'];
}
function csrf_check() {
    $sent = $_POST['csrf_token'] ?? '';
    if (!is_string($sent) || $sent === '' || !hash_equals($_SESSION['csrf_token'] ?? '', $sent)) {
        http_response_code(403);
        die('Sessao expirada ou requisicao invalida. Recarregue a pagina e tente novamente.');
    }
}

// ---------- trava de login (forca bruta: 5 erros = 15 min) ----------
// tudo21: ANTES era só $_SESSION — limpar o cookie zerava o contador e a
// trava nunca pegava de verdade (bastava abrir anônimo ou limpar o cookie).
// Agora fica NO BANCO, por e-mail: 5 senhas erradas travam aquele e-mail
// por 15 min, em qualquer navegador, aba ou aparelho. A mensagem continua
// genérica (não revela se o e-mail existe).
// Por IP não dá: o PHP só vê o IP interno do Next.js (todos os clientes
// chegam pelo mesmo IP atrás do proxy) — a chave tem que ser o e-mail.
function ensure_login_attempts_table($pdo) {
    static $done = false;
    if ($done) return;
    $done = true;
    try {
        $pdo->exec("CREATE TABLE IF NOT EXISTS login_attempts (email VARCHAR(255) NOT NULL PRIMARY KEY, attempts INT NOT NULL DEFAULT 0, lock_until INT NOT NULL DEFAULT 0, updated_at INT NOT NULL DEFAULT 0) ENGINE=InnoDB");
    } catch (Throwable $e) {
        error_log('ensure_login_attempts_table: ' . $e->getMessage());
    }
}
function login_throttle_check($pdo, $email) {
    $email = strtolower(trim((string)$email));
    if ($email === '') return '';
    try {
        ensure_login_attempts_table($pdo);
        $stmt = $pdo->prepare("SELECT lock_until FROM login_attempts WHERE email = ? LIMIT 1");
        $stmt->execute([$email]);
        $until = (int)($stmt->fetchColumn() ?: 0);
        if ($until > time()) {
            $min = (int)ceil(($until - time()) / 60);
            return 'Muitas tentativas de login. Tente novamente em ' . $min . ' minuto(s).';
        }
    } catch (Throwable $e) {
        // Banco indisponível para a trava: usa a sessão como reserva.
        $until = intval($_SESSION['login_lock_until'] ?? 0);
        if ($until > time()) {
            $min = (int)ceil(($until - time()) / 60);
            return 'Muitas tentativas de login. Tente novamente em ' . $min . ' minuto(s).';
        }
    }
    return '';
}
// tudo22: devolve a mensagem de bloqueio quando ESTA falha travou a conta
// (5ª tentativa). Antes a função só gravava o bloqueio e o login respondia
// "inválidos" na 5ª, então o bloqueio só aparecia na 6ª tentativa.
function login_throttle_fail($pdo, $email) {
    $email = strtolower(trim((string)$email));
    if ($email === '') return '';
    try {
        ensure_login_attempts_table($pdo);
        $now = time();
        $pdo->prepare("INSERT INTO login_attempts (email, attempts, lock_until, updated_at) VALUES (?, 1, 0, ?) ON DUPLICATE KEY UPDATE attempts = attempts + 1, updated_at = VALUES(updated_at)")->execute([$email, $now]);
        $pdo->prepare("UPDATE login_attempts SET lock_until = ?, attempts = 0 WHERE email = ? AND attempts >= 5")->execute([$now + 900, $email]);
        $stmt = $pdo->prepare("SELECT lock_until FROM login_attempts WHERE email = ? LIMIT 1");
        $stmt->execute([$email]);
        if ((int)($stmt->fetchColumn() ?: 0) > $now) {
            return 'Muitas tentativas de login. Tente novamente em 15 minuto(s).';
        }
    } catch (Throwable $e) {
        $n = intval($_SESSION['login_attempts'] ?? 0) + 1;
        $_SESSION['login_attempts'] = $n;
        if ($n >= 5) {
            $_SESSION['login_lock_until'] = time() + 900;
            $_SESSION['login_attempts'] = 0;
            return 'Muitas tentativas de login. Tente novamente em 15 minuto(s).';
        }
    }
    return '';
}
function login_throttle_reset($pdo, $email) {
    $email = strtolower(trim((string)$email));
    if ($email === '') return;
    try {
        ensure_login_attempts_table($pdo);
        $pdo->prepare("DELETE FROM login_attempts WHERE email = ?")->execute([$email]);
    } catch (Throwable $e) {
        // nada a fazer — a linha some sozinha quando o lock expira
    }
    unset($_SESSION['login_attempts'], $_SESSION['login_lock_until']);
}

// Limpa o cache do catálogo (chamado ao salvar as settings no admin)
function clear_catalog_cache() {
    $dir = __DIR__ . '/cache';
    if (!is_dir($dir)) return;
    foreach (glob($dir . '/*.json') as $f) {
        @unlink($f);
    }
    // tudo52: trocar de servidor invalida TAMBÉM o snapshot no MySQL —
    // sem isso o catálogo do painel ANTIGO continuaria sendo servido do
    // banco (o snapshot só é reconstruído pelo sync/refresh). A próxima
    // leitura cai para o painel ao vivo e o refresh em 2º plano regrava.
    try {
        global $pdo;
        if (isset($pdo)) {
            ensure_catalog_schema($pdo);
            $pdo->exec("DELETE FROM catalog_items");
            $pdo->exec("DELETE FROM catalog_meta");
        }
    } catch (Throwable $e) {
        error_log('clear_catalog_cache (db): ' . $e->getMessage());
    }
}
?>
