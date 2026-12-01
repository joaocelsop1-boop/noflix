<?php
/**
 * IBO shim — funções comuns (login por e-mail/senha no app IBO).
 *
 * O app (Ibo Player 3.8 Tmdb) fala o protocolo Xtream: ele pede
 * player_api.php?username=<e-mail>&password=<senha>&action=... e monta os
 * streams como <servidor>/live/<usuário>/<senha>/<id>.ts. Este shim valida
 * o e-mail/senha contra a tabela `users` do CinePlus (mesma senha do site,
 * bcrypt) e só então fala com o painel Xtream usando as credenciais DO
 * SERVIDOR (settings: sigma_url / sigma_username / sigma_password /
 * panel_proxy). O cliente nunca vê a credencial do painel.
 *
 * Compatível com PHP 7.4+ (mesmo código serve no serviço PHP do NOFLIX,
 * que é 8.2, e no serviço do painel IBO, que é 7.4).
 *
 * MODOS (env IBO_SHIM_MODE, padrão "db"):
 * - db:     valida direto no MySQL minetv (casa preferida: o shim roda
 *           dentro do serviço PHP do NOFLIX, que já alcança o banco).
 * - remote: valida por HTTPS no endpoint ibo-verify.php do CinePlus
 *           (ver ibo-verify.php) e lê as credenciais do painel de env:
 *           IBO_PANEL_URL, IBO_PANEL_USER, IBO_PANEL_PASS, IBO_PANEL_PROXY.
 *
 * NUNCA registrar senha (nem a do cliente, nem a do painel) em log.
 */

// ---- PDO (modo db) ----
function ibo_pdo() {
    static $pdo = null;
    if ($pdo !== null) return $pdo;
    $host = getenv('DB_HOST') ?: 'localhost';
    $name = getenv('DB_NAME') ?: 'minetv';
    $user = getenv('DB_USER') ?: 'root';
    $pass = getenv('DB_PASS') !== false ? getenv('DB_PASS') : '';
    $pdo = new PDO(
        "mysql:host={$host};dbname={$name};charset=utf8mb4",
        $user, $pass,
        [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC, PDO::ATTR_EMULATE_PREPARES => false]
    );
    return $pdo;
}

// ---- settings do painel (modo db: tabela settings id=1) ----
// Servidores do painel (tabela panel_servers, gerenciada no admin
// "Servidores"): se existir uma linha ativa, url/usuário/senha do painel
// vêm DELA; sem a tabela ou sem linha ativa, vale o settings id=1 como
// sempre. Nunca quebra: qualquer erro aqui só ignora a tabela.
function ibo_settings($pdo) {
    $defaults = [
        'sigma_url' => '',
        'sigma_username' => '',
        'sigma_password' => '',
        'panel_proxy' => '',
    ];
    try {
        $row = $pdo->query("SELECT * FROM settings WHERE id = 1 LIMIT 1")->fetch();
    } catch (Exception $e) {
        $row = false;
    }
    if (!$row) return $defaults;
    foreach ($defaults as $k => $v) {
        if (isset($row[$k]) && $row[$k] !== '') $defaults[$k] = $row[$k];
    }
    try {
        $has = $pdo->query("SHOW TABLES LIKE 'panel_servers'")->fetch();
        if ($has) {
            $active = $pdo->query("SELECT * FROM panel_servers WHERE is_active = 1 LIMIT 1")->fetch();
            if ($active) {
                if (trim((string)($active['url'] ?? '')) !== '') $defaults['sigma_url'] = $active['url'];
                $defaults['sigma_username'] = (string)($active['username'] ?? '');
                $defaults['sigma_password'] = (string)($active['password'] ?? '');
            }
        }
    } catch (Exception $e) {
        // sem a tabela (banco antigo): usa o settings id=1 como sempre
    }
    return $defaults;
}

// ---- settings do painel (modo remote: env do serviço) ----
function ibo_settings_remote() {
    return [
        'sigma_url' => getenv('IBO_PANEL_URL') ?: '',
        'sigma_username' => getenv('IBO_PANEL_USER') ?: '',
        'sigma_password' => getenv('IBO_PANEL_PASS') ?: '',
        'panel_proxy' => getenv('IBO_PANEL_PROXY') ?: '',
    ];
}

// ---- plano ativo? (mesma regra do CinePlus: config.php user_can_watch) ----
function ibo_user_can_watch($user) {
    if (!$user) return false;
    if (($user['role'] ?? '') === 'admin') return true;
    if (($user['status'] ?? '') !== 'active') return false;
    if (empty($user['expires_at'])) return false;
    return strtotime($user['expires_at']) > time();
}

// ---- normalização da URL do painel (mesma lógica de config.php) ----
function ibo_normalize_panel_url($url) {
    $url = trim((string)$url);
    if ($url === '') return '';
    $url = trim($url, " \t\n\r\0\x0B\"'");
    if (!preg_match('#^https?://#i', $url)) $url = 'http://' . $url;
    $parsed = parse_url($url);
    if (empty($parsed['host'])) return $url;
    $scheme = strtolower($parsed['scheme'] ?? 'http');
    if (!in_array($scheme, ['http', 'https'], true)) $scheme = 'http';
    $port = isset($parsed['port']) ? ':' . intval($parsed['port']) : '';
    return $scheme . '://' . $parsed['host'] . $port;
}

// ---- base para falar com o painel: proxy (se configurado) ou painel direto ----
function ibo_panel_base_url($settings) {
    $proxy = trim((string)($settings['panel_proxy'] ?? ''));
    if ($proxy !== '') return rtrim($proxy, '/');
    return ibo_normalize_panel_url($settings['sigma_url'] ?? '');
}

// ---- URL do player_api.php no painel, com as credenciais DO SERVIDOR ----
function ibo_sigma_url($settings, $action, $extra = '') {
    $base = ibo_panel_base_url($settings);
    $panelParam = '';
    if (!empty($settings['panel_proxy'])) {
        $panelParam = '&panel=' . urlencode(ibo_normalize_panel_url($settings['sigma_url'] ?? ''));
    }
    return $base . '/player_api.php?username=' . urlencode($settings['sigma_username'])
        . '&password=' . urlencode($settings['sigma_password'])
        . '&action=' . $action . $extra . $panelParam;
}

// ---- URL de stream no painel, com as credenciais DO SERVIDOR ----
function ibo_panel_stream_url($settings, $kind, $rest) {
    $base = ibo_panel_base_url($settings);
    $panelParam = '';
    if (!empty($settings['panel_proxy'])) {
        $panelParam = '?panel=' . urlencode(ibo_normalize_panel_url($settings['sigma_url'] ?? ''));
    }
    return $base . '/' . $kind . '/' . rawurlencode($settings['sigma_username'])
        . '/' . rawurlencode($settings['sigma_password']) . '/' . $rest . $panelParam;
}

// ---- GET no painel (corpo inteiro, com teto) ----
// O painel devolve o VÍDEO (não uma playlist) quando pedem .m3u8 de filme
// (Content-Length ~1,9 GB, Content-Type video/mp4). Sem teto, o curl tenta
// guardar o filme inteiro na RAM e o PHP morre com "Allowed memory size
// exhausted". Uma playlist tem KBs: acima de 2 MB aborta e avisa (too_big),
// e quem chamou decide (a playlist do shim repassa como vídeo).
function ibo_upstream_get($url, $timeout = 25, $maxBytes = 2097152) {
    $ch = curl_init();
    curl_setopt($ch, CURLOPT_URL, $url);
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_FOLLOWLOCATION, true);
    curl_setopt($ch, CURLOPT_MAXREDIRS, 5);
    curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 10);
    curl_setopt($ch, CURLOPT_USERAGENT, 'CinePlus-WebPlayer/1.0');
    curl_setopt($ch, CURLOPT_TIMEOUT, $timeout);
    curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, false);
    curl_setopt($ch, CURLOPT_SSL_VERIFYHOST, false);
    $tooBig = false;
    curl_setopt($ch, CURLOPT_NOPROGRESS, false);
    curl_setopt($ch, CURLOPT_PROGRESSFUNCTION, function ($ch, $dlTotal, $dlNow) use ($maxBytes, &$tooBig) {
        if ($dlNow > $maxBytes) { $tooBig = true; return 1; }
        return 0;
    });
    $body = curl_exec($ch);
    $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $finalUrl = curl_getinfo($ch, CURLINFO_EFFECTIVE_URL);
    $err = curl_error($ch);
    curl_close($ch);
    if ($tooBig) return ['error' => true, 'too_big' => true, 'code' => $code, 'curl_error' => $err];
    if ($body === false || $err !== '') return ['error' => true, 'code' => $code, 'curl_error' => $err];
    if ($code >= 400) return ['error' => true, 'code' => $code, 'curl_error' => $err];
    return ['error' => false, 'body' => $body, 'url' => $finalUrl];
}

// ---- Failover AUTOMÁTICO do servidor do painel (shim) ----
// Mesmo motor do app (config.php: panel_*), duplicado aqui porque o shim
// roda independente (PHP 7.4, sem config.php). Os dois leem a mesma tabela
// panel_servers, então a promoção feita por um lado vale para o outro na
// requisição seguinte. $pdo é null no modo remote (sem banco): aí o único
// candidato é o $settings (env) e não há promoção.
function ibo_failover_candidates($pdo, $settings) {
    $proxy = trim((string)($settings['panel_proxy'] ?? ''));
    // Sem proxy, as chamadas vão direto da Oracle — e o painel devolve
    // 404 p/ IP fora da whitelist (só o cPanel é liberado). Avisa uma vez
    // por requisição (static); o 404 direto NÃO é tratado como queda (ver
    // ibo_upstream_get_failover) — o aviso é só p/ diagnosticar.
    static $warnedDirect = false;
    if ($proxy === '' && !$warnedDirect) {
        $warnedDirect = true;
        error_log('ibo_failover: panel_proxy vazio — chamadas ao painel vao direto da Oracle; o painel devolve 404 p/ IP fora da whitelist. Configure o proxy (cPanel) p/ o failover nao ver 404 indevido.');
    }
    $single = [[
        'id' => null,
        'name' => 'Principal',
        'url' => (string)($settings['sigma_url'] ?? ''),
        'username' => (string)($settings['sigma_username'] ?? ''),
        'password' => (string)($settings['sigma_password'] ?? ''),
        'is_active' => true,
        'panel_proxy' => $proxy,
    ]];
    if ($pdo === null) return $single;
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
    } catch (Exception $e) {
        error_log('ibo_failover_candidates: ' . $e->getMessage());
    }
    return $single;
}

function ibo_failover_build_url($cand, $path, $params) {
    $proxy = trim((string)($cand['panel_proxy'] ?? ''));
    $base = $proxy !== '' ? rtrim($proxy, '/') : ibo_normalize_panel_url($cand['url']);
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
        $q['panel'] = ibo_normalize_panel_url($cand['url']);
    }
    $qs = http_build_query($q);
    if ($qs === '') return $base . $path;
    $sep = strpos($path, '?') !== false ? '&' : '?';
    return $base . $path . $sep . $qs;
}

// Aviso no Telegram na promoção automática (mesmas credenciais das
// settings — telegram_notify_token/chat_id do "Avisar que não funcionou").
// Sem elas ou sem banco (modo remote): só log, sem quebrar o failover.
function ibo_failover_notify($pdo, $failed, $promoted, $when) {
    $token = '';
    $chat = '';
    if ($pdo !== null) {
        try {
            $row = $pdo->query("SELECT telegram_notify_token, telegram_notify_chat_id FROM settings WHERE id = 1 LIMIT 1")->fetch();
            $token = trim((string)($row['telegram_notify_token'] ?? ''));
            $chat = trim((string)($row['telegram_notify_chat_id'] ?? ''));
        } catch (Exception $e) {
            $row = false;
        }
    }
    if ($token === '' || $chat === '') {
        error_log('ibo_failover: alerta Telegram nao enviado — telegram_notify_token/chat_id nao configurados nas settings.');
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
            error_log('ibo_failover: alerta Telegram falhou (HTTP ' . $http . ($err !== '' ? ', cURL: ' . $err : '') . ') — token/chat nao registrados no log.');
        }
        return $sent;
    } catch (Exception $e) {
        error_log('ibo_failover: alerta Telegram falhou (' . $e->getMessage() . ')');
        return false;
    }
}

// Promove $newServer a ativo — mesmo que a troca manual: transação com
// trava anti-corrida, limpeza do catálogo (MySQL) e da lista M3U, log e
// alerta no Telegram. Sem $pdo (modo remote) ou sem id: nada a promover.
function ibo_failover_promote($pdo, $newServer, $failedServer) {
    if ($pdo === null || empty($newServer['id'])) return false;
    $failedId = isset($failedServer['id']) ? (int)$failedServer['id'] : null;
    try {
        $pdo->beginTransaction();
        $current = $pdo->query("SELECT id FROM panel_servers WHERE is_active = 1 LIMIT 1 FOR UPDATE")->fetch();
        $currentId = $current ? (int)$current['id'] : null;
        if ($currentId !== $failedId) {
            $pdo->rollBack();
            return false; // outra requisição já promoveu outro servidor
        }
        $pdo->exec("UPDATE panel_servers SET is_active = 0");
        $stmt = $pdo->prepare("UPDATE panel_servers SET is_active = 1 WHERE id = ?");
        $stmt->execute([(int)$newServer['id']]);
        $pdo->commit();
    } catch (Exception $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        error_log('ibo_failover_promote: ' . $e->getMessage());
        return false;
    }
    try {
        $pdo->exec("DELETE FROM catalog_items");
        $pdo->exec("DELETE FROM catalog_meta");
    } catch (Exception $e) {
        error_log('ibo_failover_promote (catalogo): ' . $e->getMessage());
    }
    $cacheFile = defined('IBO_M3U_CACHE_FILE') ? IBO_M3U_CACHE_FILE : __DIR__ . '/../cache/m3u-plus.txt';
    @unlink($cacheFile);
    $now = date('d/m/Y H:i:s');
    error_log('ibo_failover: servidor ativo "' . $failedServer['name'] . '" (' . $failedServer['url'] . ') caiu; reserva "' . $newServer['name'] . '" (' . $newServer['url'] . ') assumiu em ' . $now . '.');
    ibo_failover_notify($pdo, $failedServer, $newServer, $now);
    return true;
}

// GET no painel com failover automático (mesmo formato de retorno do
// ibo_upstream_get, mais 'server' com o candidato que respondeu).
// $expect: 'json' | 'm3u' | 'any' | 'playlist'.
// 'playlist': o painel devolveu o VÍDEO em vez da playlist (too_big) —
// não é falha: devolve na hora para o chamador repassar como vídeo.
// Nos demais, too_big conta como falha e tenta o próximo servidor.
// HTTP 4xx (404 incluído) NÃO é queda de servidor: o servidor respondeu,
// só o conteúdo não foi achado — devolve ao chamador sem tentar o próximo
// e sem promover (tratar 404 como queda fazia o failover oscilar entre
// os dois servidores, diagnóstico 01/12 02:56–03:00 UTC).
// FALHA DE SERVIDOR (tenta o próximo): erro de curl/conexão, timeout,
// HTTP 5xx, corpo vazio ou corpo inválido para o $expect.
function ibo_upstream_get_failover($pdo, $settings, $path, $params, $timeout, $maxBytes, $expect = 'json') {
    $candidates = ibo_failover_candidates($pdo, $settings);
    $activeId = null;
    foreach ($candidates as $c) {
        if (!empty($c['is_active'])) { $activeId = $c['id']; break; }
    }
    $lastError = 'Nenhum servidor do painel respondeu.';
    foreach ($candidates as $cand) {
        $url = ibo_failover_build_url($cand, $path, $params);
        $res = ibo_upstream_get($url, $timeout, $maxBytes);
        if (!empty($res['too_big'])) {
            if ($expect === 'playlist') {
                if ($cand['id'] !== null && ($activeId === null || (int)$cand['id'] !== (int)$activeId)) {
                    $failed = ['id' => $activeId, 'name' => 'nenhum ativo', 'url' => ''];
                    if ($activeId !== null) {
                        foreach ($candidates as $c) {
                            if ((int)$c['id'] === (int)$activeId) { $failed = $c; break; }
                        }
                    }
                    ibo_failover_promote($pdo, $cand, $failed);
                }
                $res['error'] = false;
                $res['url'] = $url; // URL do candidato (o ibo_upstream_get não devolve effective URL no too_big)
                $res['server'] = $cand;
                return $res;
            }
            $lastError = 'Servidor "' . $cand['name'] . '" (' . $cand['url'] . ') falhou: resposta > teto (' . (int)($maxBytes / 1048576) . ' MB)';
            error_log('ibo_failover: tentativa em "' . $cand['name'] . '" (' . $cand['url'] . ') falhou (resposta > teto).');
            continue;
        }
        if ($res['error']) {
            $httpCode = (int)($res['code'] ?? 0);
            // HTTP 4xx (404 incluído) = o servidor RESPONDEU (está no ar),
            // mas o conteúdo/endpoint não foi achado. NÃO é queda: não
            // tenta o próximo servidor e não promove ninguém — devolve ao
            // chamador como "não achado". Atenção: o painel também devolve
            // 404 p/ IP fora da whitelist — sem panel_proxy, a chamada
            // direta da Oracle dá 404 com o painel no ar; o caminho certo
            // é o proxy (cPanel).
            if ($httpCode >= 400 && $httpCode < 500) {
                $direct = trim((string)($cand['panel_proxy'] ?? '')) === '';
                error_log('ibo_failover: servidor "' . $cand['name'] . '" (' . $cand['url'] . ') respondeu HTTP ' . $httpCode . ' — servidor no ar, conteudo/endpoint nao achado; sem trocar de servidor.' . ($direct ? ' Chamada direta (sem panel_proxy); o painel devolve 404 p/ IP fora da whitelist — configure o proxy.' : ''));
                $res['message'] = 'Conteúdo não encontrado no painel (HTTP ' . $httpCode . '). O servidor "' . $cand['name'] . '" respondeu — está no ar, não é queda; nenhum servidor foi trocado.';
                $res['server'] = $cand;
                $res['not_found'] = ($httpCode === 404);
                return $res;
            }
            $why = !empty($res['curl_error']) ? $res['curl_error'] : ('HTTP ' . $httpCode);
            $lastError = 'Servidor "' . $cand['name'] . '" (' . $cand['url'] . ') falhou: ' . $why;
            error_log('ibo_failover: tentativa em "' . $cand['name'] . '" (' . $cand['url'] . ') falhou (' . $why . ').');
            continue;
        }
        $body = (string)($res['body'] ?? '');
        $ok = true;
        $why = '';
        if (trim($body) === '') { $ok = false; $why = 'resposta vazia'; }
        elseif ($expect === 'json' && json_decode($body, true) === null) { $ok = false; $why = 'JSON invalido'; }
        elseif ($expect === 'm3u' && substr(ltrim($body), 0, 7) !== '#EXTM3U') { $ok = false; $why = 'nao e M3U'; }
        if (!$ok) {
            $lastError = 'Servidor "' . $cand['name'] . '" (' . $cand['url'] . ') falhou: ' . $why;
            error_log('ibo_failover: tentativa em "' . $cand['name'] . '" (' . $cand['url'] . ') falhou (' . $why . ').');
            continue;
        }
        if ($cand['id'] !== null && ($activeId === null || (int)$cand['id'] !== (int)$activeId)) {
            $failed = ['id' => $activeId, 'name' => 'nenhum ativo', 'url' => ''];
            if ($activeId !== null) {
                foreach ($candidates as $c) {
                    if ((int)$c['id'] === (int)$activeId) { $failed = $c; break; }
                }
            }
            ibo_failover_promote($pdo, $cand, $failed);
        }
        $res['server'] = $cand;
        return $res;
    }
    return ['error' => true, 'code' => 0, 'curl_error' => $lastError, 'message' => $lastError, 'server' => null];
}

// ---- lista M3U: reescrita + cache em arquivo ----
// A lista completa (~15 MB) leva 30-60 s para o painel gerar, e nenhum
// pedido HTTP através do /app/php/* sobrevive mais que ~30 s (o proxy na
// frente corta a resposta — diag_sleep=35 provou isso em 30/11: o processo
// morre aos 30 s mesmo só dormindo, sem painel e sem memória). Por isso a
// lista NÃO é buscada ao vivo no pedido: o cron CLI (cron-sync-m3u.php,
// sem limite de tempo) busca e grava o cache, e o get.php serve o cache
// (rápido, < 1 s) com as credenciais do cliente substituídas.
// O cache guarda '&u=__U__&p=__P__' no lugar das credenciais.
define('IBO_M3U_CACHE_FILE', __DIR__ . '/../cache/m3u-plus.txt');
define('IBO_M3U_CACHE_TTL', 3600); // 1 h; servido mesmo vencido enquanto o refresh roda

// ---- URLs de stream opacas (esconder o fornecedor na M3U) ----
// A M3U do painel traz URLs diretas dos servidores de stream (outro host,
// sem /movie|series/ no caminho) com a credencial DO SERVIDOR embutida —
// o ibo_rewrite_m3u só reescrevia URLs do host do painel, então as diretas
// iam cruas para o cliente. Com a chave IBO_M3U_KEY configurada (env do
// serviço PHP, qualquer string longa), essas URLs viram um token opaco
// (stream.php?x=<token>): o cliente nunca vê o host nem a credencial; o
// shim descriptografa no servidor e repassa o vídeo. Sem a chave, o
// comportamento é o de antes (URLs diretas) — nada quebra até o dono ligar.
// ATENÇÃO: com o token ligado, TODO o tráfego de vídeo do APK passa pelo
// servidor do CinePlus (mais carga/latência) — decisão do dono.
function ibo_m3u_key() {
    $raw = getenv('IBO_M3U_KEY') ?: '';
    if ($raw === '') return '';
    return hash('sha256', $raw, true); // 32 bytes, qualquer formato de entrada
}
function ibo_m3u_encrypt_url($url) {
    $key = ibo_m3u_key();
    if ($key === '' || !function_exists('openssl_encrypt')) return '';
    $iv = random_bytes(16);
    $ct = openssl_encrypt($url, 'AES-256-CBC', $key, OPENSSL_RAW_DATA, $iv);
    if ($ct === false) return '';
    $b64 = base64_encode($iv . $ct);
    return rtrim(strtr($b64, '+/', '-_'), '=');
}
function ibo_m3u_decrypt_url($token) {
    $key = ibo_m3u_key();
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

// Reescreve o corpo da M3U do painel: tira o ao vivo e aponta os streams
// para o stream.php do shim. $cred é '&u=...&p=...' (ou os placeholders).
function ibo_rewrite_m3u($body, $panelHost, $realHost, $cred) {
    $lines = explode("\n", $body);
    $out = [];
    $pendingExtinf = null;
    $pendingIsLive = false;
    $hasKey = (ibo_m3u_key() !== '');
    foreach ($lines as $line) {
        $line = rtrim($line, "\r");
        // Sem TV ao vivo no CinePlus: descarta o canal ao vivo e o #EXTINF dele.
        if (strpos($line, '#EXTINF') === 0) {
            $pendingExtinf = $line;
            // As URLs diretas não têm /live/ no caminho — o grupo denuncia:
            // "CANAIS ...", "24H ...", "AO VIVO". Só vale para o grupo.
            $pendingIsLive = (bool)preg_match('/group-title="[^"]*(canal|canais|24h|ao vivo)[^"]*"/i', $line);
            continue;
        }
        if ($pendingExtinf !== null) {
            $isUrl = (strpos($line, 'http://') === 0 || strpos($line, 'https://') === 0);
            if (preg_match('#^https?://[^/]+/live/#i', $line) || ($pendingIsLive && $isUrl)) { $pendingExtinf = null; $pendingIsLive = false; continue; }
            $out[] = $pendingExtinf;
            $pendingExtinf = null;
            $pendingIsLive = false;
        }
        $rewritten = false;
        if (preg_match('#^https?://([^/]+)/((live|movie|series)/[^/]+/[^/]+/.+)$#i', $line, $m)) {
            $host = strtolower($m[1]);
            if ($host === strtolower((string)$panelHost) || $host === strtolower((string)$realHost)) {
                $line = 'stream.php?seg=' . rawurlencode($m[2]) . $cred;
                $rewritten = true;
            }
        }
        if (!$rewritten && $hasKey && preg_match('#^https?://[^/]+/.+\.(ts|mp4|mkv|m3u8|avi|mov|webm|mpg|mpeg|m2ts|mp2t)(\?.*)?$#i', $line)) {
            // URL direta de stream (outro host, sem /movie|series/ no caminho,
            // ou com o caminho mas noutro host): vira token opaco — o cliente
            // nunca vê o host nem a credencial do servidor.
            $tok = ibo_m3u_encrypt_url($line);
            if ($tok !== '') $line = 'stream.php?x=' . $tok . $cred;
        }
        $out[] = $line;
    }
    return implode("\n", $out);
}

// Dispara o refresh do cache em 2º plano (não espera). O processo CLI não
// tem o corte de 30 s do HTTP. Trava por arquivo: um refresh por vez.
function ibo_m3u_refresh_background() {
    $script = __DIR__ . '/../cron-sync-m3u.php';
    if (!is_file($script) || !function_exists('exec')) return false;
    $cmd = 'setsid nohup php ' . escapeshellarg($script) . ' < /dev/null > /dev/null 2>&1 &';
    @exec($cmd);
    return true;
}

// ---- trava simples contra força bruta no shim (não usa a trava do login
// web — aquela tranca a conta; aqui só segura o IP por 15 min após 10
// falhas em 10 min). Arquivo em /tmp; nunca guarda senha. ----
function ibo_bruteforce_blocked() {
    $ip = $_SERVER['REMOTE_ADDR'] ?? 'unknown';
    $file = sys_get_temp_dir() . '/ibo-shim-fail-' . md5($ip) . '.json';
    if (!file_exists($file)) return false;
    $data = json_decode((string)file_get_contents($file), true);
    if (!is_array($data)) return false;
    $now = time();
    $data['times'] = array_values(array_filter($data['times'] ?? [], function ($t) use ($now) { return $t > $now - 600; }));
    if (count($data['times']) >= 10 && ($data['blocked_until'] ?? 0) > $now) return true;
    return false;
}

function ibo_bruteforce_fail() {
    $ip = $_SERVER['REMOTE_ADDR'] ?? 'unknown';
    $file = sys_get_temp_dir() . '/ibo-shim-fail-' . md5($ip) . '.json';
    $data = ['times' => [], 'blocked_until' => 0];
    if (file_exists($file)) {
        $d = json_decode((string)file_get_contents($file), true);
        if (is_array($d)) $data = $d;
    }
    $data['times'][] = time();
    if (count($data['times']) >= 10) $data['blocked_until'] = time() + 900;
    @file_put_contents($file, json_encode($data));
}

function ibo_bruteforce_reset() {
    $ip = $_SERVER['REMOTE_ADDR'] ?? 'unknown';
    @unlink(sys_get_temp_dir() . '/ibo-shim-fail-' . md5($ip) . '.json');
}

// ---- autenticação: e-mail + senha do CinePlus (+ plano ativo) ----
// Retorna a linha do usuário ou null. Cache APCu de 5 min (quando houver)
// para não rodar bcrypt + SELECT a cada segmento .ts do ao vivo.
function ibo_auth($email, $password) {
    $email = trim((string)$email);
    $password = (string)$password;
    if ($email === '' || $password === '' || ibo_bruteforce_blocked()) return null;

    $mode = getenv('IBO_SHIM_MODE') ?: 'db';
    if ($mode === 'remote') {
        return ibo_auth_remote($email, $password);
    }

    $cacheKey = 'ibo_auth_' . md5(strtolower($email));
    if (function_exists('apcu_fetch')) {
        $cached = apcu_fetch($cacheKey);
        if (is_array($cached) && isset($cached['hash'])) {
            if (password_verify($password, $cached['hash']) && ibo_user_can_watch($cached['user'])) {
                return $cached['user'];
            }
            ibo_bruteforce_fail();
            return null;
        }
    }

    try {
        $pdo = ibo_pdo();
        $stmt = $pdo->prepare("SELECT * FROM users WHERE email = ? LIMIT 1");
        $stmt->execute([$email]);
        $user = $stmt->fetch() ?: null;
    } catch (Exception $e) {
        return null;
    }
    if (!$user || !password_verify($password, $user['password']) || !ibo_user_can_watch($user)) {
        ibo_bruteforce_fail();
        return null;
    }
    ibo_bruteforce_reset();
    if (function_exists('apcu_store')) {
        apcu_store($cacheKey, ['hash' => $user['password'], 'user' => $user], 300);
    }
    return $user;
}

// ---- autenticação remota (modo remote): chama ibo-verify.php no CinePlus.
// NÃO usar /api/panel/login aqui: aquele endpoint cria sessão, emite token
// lembrar-de-mim e invalida as outras sessões (sessão única) — cada
// validação do shim expulsaria o usuário do app web. ----
function ibo_auth_remote($email, $password) {
    $url = getenv('IBO_VERIFY_URL') ?: '';
    $secret = getenv('IBO_VERIFY_SECRET') ?: '';
    if ($url === '' || $secret === '') return null;
    $ch = curl_init();
    curl_setopt($ch, CURLOPT_URL, $url);
    curl_setopt($ch, CURLOPT_POST, true);
    curl_setopt($ch, CURLOPT_POSTFIELDS, json_encode(['email' => $email, 'password' => $password]));
    curl_setopt($ch, CURLOPT_HTTPHEADER, ['Content-Type: application/json', 'X-Ibo-Shared-Secret: ' . $secret]);
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 5);
    curl_setopt($ch, CURLOPT_TIMEOUT, 10);
    curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, false);
    curl_setopt($ch, CURLOPT_SSL_VERIFYHOST, false);
    $body = curl_exec($ch);
    $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    if ($body === false || $code !== 200) {
        ibo_bruteforce_fail();
        return null;
    }
    $data = json_decode($body, true);
    if (!is_array($data) || empty($data['ok']) || empty($data['canWatch'])) {
        ibo_bruteforce_fail();
        return null;
    }
    ibo_bruteforce_reset();
    return $data['user'];
}

// ---- trava de telas do aplicativo/TV: o shim ENTRA no controle de
// sessão que o site já tem (tabela `user_sessions` + `plans.screens`) —
// NÃO é um segundo sistema e NADA do site foi alterado. O site continua
// como sempre foi: o login novo expulsa a sessão mais antiga
// (mint_session_token). O shim faz o INVERSO, por ordem do dono: o login
// novo do aplicativo/TV é BLOQUEADO quando as telas já estão ocupadas —
// nunca expulsa a sessão que já está ativa (site ou outro aparelho).
//
// Como funciona:
// - No login Xtream (player_api.php, action vazia) e no get.php, depois
//   do ibo_auth, o gate abaixo registra/atualiza a sessão DESTE aparelho
//   (device_label 'apk:<chave>') e conta as sessões ATIVAS do usuário
//   (site + TV/APK juntas) contra plans.screens. Se o limite já está
//   cheio com OUTRO aparelho, o login é bloqueado (auth=0 / 403) com a
//   mensagem "já está em uso em outro aparelho".
// - Nas demais chamadas (actions do player_api.php, get.php, stream.php)
//   só há o TOQUE: atualiza o last_seen_at da sessão do aparelho, sem
//   criar sessão e sem bloquear — a reprodução em curso nunca é cortada.
// - INATIVIDADE (30 min): uma sessão só conta como ativa se teve uso nos
//   últimos 30 minutos (last_seen_at). O aplicativo chama o shim no login,
//   na playlist, nas consultas e — com o token IBO_M3U_KEY ligado — a cada
//   trecho de vídeo no stream.php, então um aparelho assistindo renova
//   sozinho; um aparelho fechado libera a tela em até 30 min, sem depender
//   de logout do APK (que não avisa de forma confiável). 30 min cobre uma
//   pausa longa sem travar quem só trocou de aparelho por pouco tempo; e
//   sair (logout) do site libera na hora, porque o site apaga a sessão.
// - CHAVE DO APARELHO: (1) parâmetro explícito do app, se ele mandar
//   (mac / device_id / device_key / device / android_id / deviceid) —
//   um MAC normalizado vale mais que tudo; (2) senão, impressão digital
//   do User-Agent + IP. LIMITAÇÃO HONESTA: o shim fica atrás da ponte
//   (cPanel) e do Traefik, então o IP que ele vê é o do proxy — o sinal
//   que distingue aparelhos é o User-Agent (que no Android inclui o
//   modelo). Dois aparelhos IDÊNTICOS (mesmo app, mesmo modelo, mesma
//   rede) e sem parâmetro de dispositivo geram a mesma chave e contam
//   como um só; site x TV e aparelhos diferentes são distinguidos.
// - O toque tem 2 passos: tenta a chave exata e, se não achar (o player
//   usa outro User-Agent que o login — ExoPlayer x OkHttp), atualiza a
//   sessão de APK ativa mais recente do usuário (é a reprodução em curso).
//   O toque é limitado a 1 escrita a cada 5 min por sessão.
// - Admin (role=admin) passa direto, como no ibo_user_can_watch. Modo
//   remote (sem banco) não tem como contar: libera e só loga. Qualquer
//   erro de banco no gate/toque LIBERA (fail-open) e loga — uma falha do
//   banco não pode trancar todos os clientes fora da TV.
// - A limpeza só apaga linhas DO SHIM (device_label LIKE 'apk:%') e
//   vencidas — NUNCA apaga sessão do site (o lembrar-de-mim de 30 dias
//   depende da linha existir). users.session_token (legado) não é tocado.
define('IBO_DEVICE_SESSION_TTL_MIN', 30);   // inatividade que libera a tela
define('IBO_DEVICE_SESSION_TOUCH_MIN', 5);  // escrita mínima entre toques

// Melhor esforço de IP do cliente: X-Forwarded-For (primeiro) ou
// REMOTE_ADDR. Atrás da ponte/Traefik vira o IP do proxy — ver acima.
function ibo_client_ip() {
    $xff = (string)($_SERVER['HTTP_X_FORWARDED_FOR'] ?? '');
    if ($xff !== '') {
        $parts = explode(',', $xff);
        $first = trim($parts[0]);
        if ($first !== '' && filter_var($first, FILTER_VALIDATE_IP)) return $first;
    }
    return (string)($_SERVER['REMOTE_ADDR'] ?? '');
}

// Chave que identifica UM aparelho neste pedido. Parâmetro explícito do
// app primeiro; senão, impressão digital (User-Agent + IP).
function ibo_device_key() {
    foreach (['mac', 'device_id', 'device_key', 'device', 'android_id', 'deviceid'] as $p) {
        $v = trim((string)(($_GET[$p] ?? '') !== '' ? $_GET[$p] : ($_POST[$p] ?? '')));
        if ($v === '') continue;
        $hex = preg_replace('/[^0-9A-Fa-f]/', '', $v);
        if ($hex !== null && $hex !== '' && ctype_xdigit($hex) && strlen($hex) >= 12 && strlen($hex) <= 16) {
            // MAC (12–16 hex, mesmo formato do "Ativar minha TV").
            return 'mac:' . implode(':', str_split(strtoupper($hex), 2));
        }
        $safe = preg_replace('/[^A-Za-z0-9_\-]/', '', $v);
        if ($safe !== '') return 'id:' . substr($safe, 0, 40);
    }
    $ua = (string)($_SERVER['HTTP_USER_AGENT'] ?? '');
    $fp = substr(sha1(ibo_client_ip() . '|' . $ua), 0, 16);
    return 'fp:' . $fp;
}

// Limite de telas do plano (mesma regra do site: config.php
// user_screens_limit). Default 1.
function ibo_screens_limit($pdo, $user) {
    try {
        $stmt = $pdo->prepare("SELECT p.screens FROM users u LEFT JOIN plans p ON p.id = u.plan_id WHERE u.id = ? LIMIT 1");
        $stmt->execute([(int)$user['id']]);
        $s = (int)($stmt->fetchColumn() ?: 0);
        return $s > 0 ? $s : 1;
    } catch (Exception $e) {
        return 1;
    }
}

// Garante a tabela user_sessions (mesma do site — já existe no banco
// vivo; isto é só rede de segurança, igual ao ensure_sessions_schema).
function ibo_device_sessions_ensure_schema($pdo) {
    static $done = false;
    if ($done) return;
    $done = true;
    $pdo->exec("CREATE TABLE IF NOT EXISTS user_sessions (id BIGINT AUTO_INCREMENT PRIMARY KEY, user_id INT NOT NULL, token VARCHAR(255) NOT NULL UNIQUE, device_label VARCHAR(100) NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, last_seen_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, INDEX(user_id)) ENGINE=InnoDB");
}

// PDO para o gate/toque: null no modo remote ou se o banco falhar. O
// ibo_auth pode ter validado pelo cache APCu sem tocar no banco —
// chamar ibo_pdo() direto aqui quebraria o login com o banco fora.
// Com null, o gate libera (fail-open) e loga.
function ibo_device_pdo() {
    if ((getenv('IBO_SHIM_MODE') ?: 'db') === 'remote') return null;
    try {
        return ibo_pdo();
    } catch (Exception $e) {
        error_log('ibo-device-session: sem PDO (' . $e->getMessage() . ') — liberando.');
        return null;
    }
}

// Gate do login do aplicativo/TV. Retorna ['allowed'=>bool,
// 'message'=>string, 'reason'=>string, 'token'=>string]. O 'token' é o
// token da sessão deste aparelho (existente ou recém-criada) — o get.php
// o injeta nas URLs da M3U (?d=<token>) para o stream.php identificar o
// aparelho com precisão (ver ibo_device_session_enforce). Bloqueia o NOVO
// login quando as telas já estão ocupadas por outro aparelho; nunca
// expulsa ninguém.
function ibo_device_session_gate($pdo, $user) {
    $userId = (int)($user['id'] ?? 0);
    if ($userId <= 0) return ['allowed' => false, 'message' => 'Usuário inválido.', 'reason' => 'no-user'];
    if (($user['role'] ?? '') === 'admin') return ['allowed' => true, 'message' => '', 'reason' => 'admin'];
    if ($pdo === null) return ['allowed' => true, 'message' => '', 'reason' => 'remote-no-db'];
    try {
        ibo_device_sessions_ensure_schema($pdo);
    } catch (Exception $e) {
        error_log('ibo-device-session: sem schema (' . $e->getMessage() . ') — liberando login.');
        return ['allowed' => true, 'message' => '', 'reason' => 'schema-error'];
    }
    $label = 'apk:' . ibo_device_key();
    $ttl = (int)IBO_DEVICE_SESSION_TTL_MIN;
    try {
        $pdo->beginTransaction();
        // Trava as linhas do usuário (gap lock no índice user_id): logins
        // simultâneos da mesma conta são serializados, mesmo sem linha.
        $lock = $pdo->prepare("SELECT id FROM user_sessions WHERE user_id = ? FOR UPDATE");
        $lock->execute([$userId]);
        // Limpa só as linhas velhas DO SHIM (nunca as do site).
        $pdo->prepare("DELETE FROM user_sessions WHERE user_id = ? AND device_label LIKE 'apk:%' AND last_seen_at < (NOW() - INTERVAL " . $ttl . " MINUTE)")->execute([$userId]);
        // Este aparelho já tem sessão? Só renova e libera.
        $sel = $pdo->prepare("SELECT id, token FROM user_sessions WHERE user_id = ? AND device_label = ? LIMIT 1");
        $sel->execute([$userId, $label]);
        $row = $sel->fetch();
        if ($row) {
            $pdo->prepare("UPDATE user_sessions SET last_seen_at = NOW() WHERE id = ?")->execute([(int)$row['id']]);
            $pdo->commit();
            return ['allowed' => true, 'message' => '', 'reason' => 'existing', 'token' => (string)($row['token'] ?? '')];
        }
        // Conta as sessões ATIVAS (site + TV/APK) contra o limite do plano.
        $cnt = $pdo->prepare("SELECT COUNT(*) FROM user_sessions WHERE user_id = ? AND last_seen_at >= (NOW() - INTERVAL " . $ttl . " MINUTE)");
        $cnt->execute([$userId]);
        $active = (int)$cnt->fetchColumn();
        $limit = ibo_screens_limit($pdo, $user);
        if ($active >= $limit) {
            $pdo->rollBack();
            error_log('ibo-device-session: login BLOQUEADO user_id=' . $userId . ' label=' . $label . ' ativas=' . $active . ' limite=' . $limit . '.');
            return ['allowed' => false, 'message' => 'Este e-mail já está em uso em outro aparelho. Feche o outro aparelho e tente de novo.', 'reason' => 'limit'];
        }
        $token = bin2hex(random_bytes(32));
        $pdo->prepare("INSERT INTO user_sessions (user_id, token, device_label) VALUES (?, ?, ?)")->execute([$userId, $token, $label]);
        $pdo->commit();
        return ['allowed' => true, 'message' => '', 'reason' => 'new', 'token' => $token];
    } catch (Exception $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        error_log('ibo-device-session: erro no gate (' . $e->getMessage() . ') — liberando login.');
        return ['allowed' => true, 'message' => '', 'reason' => 'error-fail-open'];
    }
}

// Toque: renova o last_seen_at da sessão deste aparelho, sem criar
// sessão e sem bloquear. Usado nas consultas e na reprodução. $prune=true
// (consultas, pouco frequentes) também limpa as linhas velhas do shim.
function ibo_device_session_touch($pdo, $user, $prune = false) {
    $userId = (int)($user['id'] ?? 0);
    if ($userId <= 0 || $pdo === null) return;
    if (($user['role'] ?? '') === 'admin') return;
    try {
        ibo_device_sessions_ensure_schema($pdo);
    } catch (Exception $e) {
        return;
    }
    $ttl = (int)IBO_DEVICE_SESSION_TTL_MIN;
    $touchMin = (int)IBO_DEVICE_SESSION_TOUCH_MIN;
    try {
        if ($prune) {
            $pdo->prepare("DELETE FROM user_sessions WHERE user_id = ? AND device_label LIKE 'apk:%' AND last_seen_at < (NOW() - INTERVAL " . $ttl . " MINUTE)")->execute([$userId]);
        }
        $label = 'apk:' . ibo_device_key();
        // 1) Chave exata (mesmo cliente HTTP do login).
        $upd = $pdo->prepare("UPDATE user_sessions SET last_seen_at = NOW() WHERE user_id = ? AND device_label = ? AND last_seen_at < (NOW() - INTERVAL " . $touchMin . " MINUTE)");
        $upd->execute([$userId, $label]);
        if ($upd->rowCount() > 0) return;
        // 2) O player usa outro User-Agent que o login (ExoPlayer x
        //    OkHttp): a chave não bate. Renova a sessão de APK ativa mais
        //    recente deste usuário — é a reprodução em curso.
        $sel = $pdo->prepare("SELECT id FROM user_sessions WHERE user_id = ? AND device_label LIKE 'apk:%' AND last_seen_at >= (NOW() - INTERVAL " . $ttl . " MINUTE) ORDER BY last_seen_at DESC, id DESC LIMIT 1");
        $sel->execute([$userId]);
        $row = $sel->fetch();
        if ($row) {
            $pdo->prepare("UPDATE user_sessions SET last_seen_at = NOW() WHERE id = ? AND last_seen_at < (NOW() - INTERVAL " . $touchMin . " MINUTE)")->execute([(int)$row['id']]);
        }
    } catch (Exception $e) {
        // Nunca quebra a reprodução/consulta por causa do toque.
    }
}

// ---- enforce da trava de telas nas CONSULTAS e na REPRODUÇÃO ----
// Por que o gate sozinho não bastava (bug confirmado 01/12 00:47): o
// gate só roda no LOGIN (player_api.php) e no get.php. Um aparelho que
// já estava logado — ou que tem a playlist em cache no app — nunca mais
// passa pelo gate: as actions do player_api.php e o stream.php só faziam
// o TOQUE (renovar o last_seen_at), que nunca bloqueia. Resultado: o
// login era bloqueado ("a conta expirou", mensagem genérica do app para
// auth=0), mas o app via a lista de filmes e tocava tudo normalmente.
// O enforce fecha esse buraco: ele roda em TODA consulta (actions) e em
// TODO trecho de vídeo (stream.php) e BLOQUEIA quando o aparelho está
// acima do limite — sem criar sessão (quem cria é o gate, no login).
//
// Ordem de verificação:
// 1) Token de aparelho (?d=<token da sessão>, 64 hex). É o caminho
//    preciso: o get.php injeta o token nas URLs da M3U, então o
//    stream.php sabe EXATAMENTE qual sessão é este aparelho — não
//    depende do User-Agent. Token válido e ativo → renova e libera.
//    Token presente mas inválido/expirado → BLOQUEIA (a sessão acabou;
//    o aparelho tem que logar de novo / buscar a playlist de novo).
// 2) Sem token: chave do aparelho (User-Agent + IP).
//    - $strictKey=true (actions do player_api.php): o User-Agent é o
//      mesmo do login (OkHttp), então a chave BATE. Sessão ativa com
//      esta chave → renova e libera. Sem sessão para esta chave →
//      conta as ativas; se o limite estourou → BLOQUEIA.
//    - $strictKey=false (stream.php): o player usa outro User-Agent
//      que o login (ExoPlayer x OkHttp), então a chave NÃO bate —
//      exigir a chave exata aqui travaria até o aparelho legítimo.
//      Se existe ALGUMA sessão de APK ativa, a reprodução é coberta
//      por ela → renova a mais recente e libera. Se NÃO existe nenhuma
//      sessão de APK, conta todas as ativas (site + APK); se o limite
//      estourou → BLOQUEIA. (É o caso do dono: site com a tela, nenhum
//      aparelho com sessão — os 2 celulares são bloqueados no vídeo.)
//    Em ambos, se o limite NÃO estourou, libera.
// Admin passa direto. Sem banco (remote) libera. Erro de banco libera
// (fail-open) e loga — uma falha do banco não pode trancar os clientes
// fora da TV. LIMITAÇÃO HONESTA: sem token (M3U antiga em cache no app
// ou URL montada pelo app), dois aparelhos idênticos atrás do mesmo
// proxy continuam indistinguíveis e um pode "pegar carona" na sessão
// de APK do outro; o token (M3U nova, via get.php) é o que distingue
// com precisão — a carona some quando o app busca a playlist de novo.
function ibo_device_session_enforce($pdo, $user, $strictKey = true) {
    $userId = (int)($user['id'] ?? 0);
    if ($userId <= 0) return ['allowed' => false, 'message' => 'Usuário inválido.'];
    if (($user['role'] ?? '') === 'admin') return ['allowed' => true, 'message' => ''];
    if ($pdo === null) return ['allowed' => true, 'message' => ''];
    try {
        ibo_device_sessions_ensure_schema($pdo);
    } catch (Exception $e) {
        return ['allowed' => true, 'message' => ''];
    }
    $ttl = (int)IBO_DEVICE_SESSION_TTL_MIN;
    $touchMin = (int)IBO_DEVICE_SESSION_TOUCH_MIN;
    $blockedMsg = 'Este e-mail já está em uso em outro aparelho. Feche o outro aparelho e tente de novo.';
    try {
        // 1) Token de aparelho (?d=...): identificação precisa.
        $tok = trim((string)($_GET['d'] ?? ''));
        if ($tok !== '' && preg_match('/^[0-9a-f]{64}$/', $tok)) {
            $sel = $pdo->prepare("SELECT id FROM user_sessions WHERE user_id = ? AND token = ? AND last_seen_at >= (NOW() - INTERVAL " . $ttl . " MINUTE) LIMIT 1");
            $sel->execute([$userId, $tok]);
            $row = $sel->fetch();
            if ($row) {
                $pdo->prepare("UPDATE user_sessions SET last_seen_at = NOW() WHERE id = ? AND last_seen_at < (NOW() - INTERVAL " . $touchMin . " MINUTE)")->execute([(int)$row['id']]);
                return ['allowed' => true, 'message' => ''];
            }
            error_log('ibo-device-session: BLOQUEADO user_id=' . $userId . ' token de aparelho invalido/expirado.');
            return ['allowed' => false, 'message' => $blockedMsg];
        }
        // 2) Sem token: chave do aparelho.
        $label = 'apk:' . ibo_device_key();
        if ($strictKey) {
            $sel = $pdo->prepare("SELECT id FROM user_sessions WHERE user_id = ? AND device_label = ? AND last_seen_at >= (NOW() - INTERVAL " . $ttl . " MINUTE) LIMIT 1");
            $sel->execute([$userId, $label]);
            $row = $sel->fetch();
            if ($row) {
                $pdo->prepare("UPDATE user_sessions SET last_seen_at = NOW() WHERE id = ? AND last_seen_at < (NOW() - INTERVAL " . $touchMin . " MINUTE)")->execute([(int)$row['id']]);
                return ['allowed' => true, 'message' => ''];
            }
            $cnt = $pdo->prepare("SELECT COUNT(*) FROM user_sessions WHERE user_id = ? AND last_seen_at >= (NOW() - INTERVAL " . $ttl . " MINUTE)");
            $cnt->execute([$userId]);
            $active = (int)$cnt->fetchColumn();
            $limit = ibo_screens_limit($pdo, $user);
            if ($active >= $limit) {
                error_log('ibo-device-session: consulta BLOQUEADA user_id=' . $userId . ' label=' . $label . ' ativas=' . $active . ' limite=' . $limit . '.');
                return ['allowed' => false, 'message' => $blockedMsg];
            }
            $sel2 = $pdo->prepare("SELECT id FROM user_sessions WHERE user_id = ? AND device_label LIKE 'apk:%' AND last_seen_at >= (NOW() - INTERVAL " . $ttl . " MINUTE) ORDER BY last_seen_at DESC, id DESC LIMIT 1");
            $sel2->execute([$userId]);
            $r2 = $sel2->fetch();
            if ($r2) {
                $pdo->prepare("UPDATE user_sessions SET last_seen_at = NOW() WHERE id = ? AND last_seen_at < (NOW() - INTERVAL " . $touchMin . " MINUTE)")->execute([(int)$r2['id']]);
            }
            return ['allowed' => true, 'message' => ''];
        }
        // $strictKey=false (stream.php): a chave do player não bate com
        // a do login. Se existe ALGUMA sessão de APK ativa, a reprodução
        // é coberta por ela — renova a mais recente e libera.
        $sel = $pdo->prepare("SELECT id FROM user_sessions WHERE user_id = ? AND device_label LIKE 'apk:%' AND last_seen_at >= (NOW() - INTERVAL " . $ttl . " MINUTE) ORDER BY last_seen_at DESC, id DESC LIMIT 1");
        $sel->execute([$userId]);
        $row = $sel->fetch();
        if ($row) {
            $pdo->prepare("UPDATE user_sessions SET last_seen_at = NOW() WHERE id = ? AND last_seen_at < (NOW() - INTERVAL " . $touchMin . " MINUTE)")->execute([(int)$row['id']]);
            return ['allowed' => true, 'message' => ''];
        }
        // Nenhuma sessão de APK: conta todas as ativas (site + APK).
        $cnt = $pdo->prepare("SELECT COUNT(*) FROM user_sessions WHERE user_id = ? AND last_seen_at >= (NOW() - INTERVAL " . $ttl . " MINUTE)");
        $cnt->execute([$userId]);
        $active = (int)$cnt->fetchColumn();
        $limit = ibo_screens_limit($pdo, $user);
        if ($active >= $limit) {
            error_log('ibo-device-session: stream BLOQUEADO user_id=' . $userId . ' ativas=' . $active . ' limite=' . $limit . ' (sem sessao de APK).');
            return ['allowed' => false, 'message' => $blockedMsg];
        }
        return ['allowed' => true, 'message' => ''];
    } catch (Exception $e) {
        error_log('ibo-device-session: erro no enforce (' . $e->getMessage() . ') — liberando.');
        return ['allowed' => true, 'message' => ''];
    }
}

// ---- filtro adulto (mesma regra do site: categoria com nome adulto ou
// item marcado is_adult some). O mapa de categorias vem do painel e fica
// em cache 1h em /tmp. ----
function ibo_is_adult_category($name) {
    return (bool)preg_match('/adult|xxx|porn|erotic|\+?18|rated\s*x/i', (string)$name);
}

function ibo_category_map($settings, $kind) {
    $action = $kind === 'live' ? 'get_live_categories' : ($kind === 'vod' ? 'get_vod_categories' : 'get_series_categories');
    $file = sys_get_temp_dir() . '/ibo-shim-cat-' . $kind . '.json';
    if (file_exists($file) && (time() - filemtime($file) < 3600)) {
        $map = json_decode((string)file_get_contents($file), true);
        if (is_array($map)) return $map;
    }
    $res = ibo_upstream_get(ibo_sigma_url($settings, $action), 20);
    $map = [];
    if (!$res['error']) {
        $list = json_decode($res['body'], true);
        foreach ((array)$list as $c) {
            if (isset($c['category_id'])) $map[(string)$c['category_id']] = (string)($c['category_name'] ?? '');
        }
    }
    @file_put_contents($file, json_encode($map));
    return $map;
}

function ibo_filter_adult_items($items, $kind, $settings) {
    $cats = ibo_category_map($settings, $kind);
    $out = [];
    foreach ((array)$items as $it) {
        if (!empty($it['is_adult'])) continue;
        $catId = isset($it['category_id']) ? (string)$it['category_id'] : null;
        if ($catId !== null && isset($cats[$catId]) && ibo_is_adult_category($cats[$catId])) continue;
        $out[] = $it;
    }
    return array_values($out);
}

// ---- limpeza de URLs do painel nas respostas (ver api.php) ----
// Remove `direct_source` (URL completa do stream, com host e credencial DO
// SERVIDOR) e qualquer URL de stream hospedada no painel/proxy.
function ibo_panel_hosts($settings) {
    $hosts = [];
    foreach ([ibo_panel_base_url($settings), ibo_normalize_panel_url($settings['sigma_url'] ?? '')] as $u) {
        $h = parse_url((string)$u, PHP_URL_HOST);
        if (is_string($h) && $h !== '') $hosts[] = strtolower($h);
    }
    return array_values(array_unique($hosts));
}
function ibo_scrub_panel_urls($data, $hosts) {
    if (!is_array($data)) return $data;
    $hosts = array_map('strtolower', (array)$hosts);
    foreach ($data as $k => $v) {
        if ($k === 'direct_source') { unset($data[$k]); continue; }
        if (is_array($v)) { $data[$k] = ibo_scrub_panel_urls($v, $hosts); continue; }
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

// ---- respostas de erro ----
function ibo_json_fail($code, $error) {
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode(['ok' => false, 'error' => $error]);
    exit;
}

function ibo_text_fail($code, $msg) {
    http_response_code($code);
    header('Content-Type: text/plain; charset=utf-8');
    echo $msg;
    exit;
}
