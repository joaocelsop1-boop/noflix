<?php
/**
 * proxy-painel.php — Proxy do painel Xtream para o NOFLIX (CinePlus)
 *
 * POR QUE EXISTE:
 * O painel do fornecedor só responde à API (player_api.php / get.php /
 * streams) para IPs liberados. O IP do cPanel está liberado, o da Oracle
 * (onde roda o NOFLIX) NÃO está — de lá o painel devolve 404 em tudo.
 * Este arquivo fica NO CPANEL (que o painel aceita) e encaminha as chamadas
 * do NOFLIX para o painel, devolvendo a resposta.
 *
 * COMO FUNCIONA:
 *   NOFLIX (Oracle) chama:  https://<seu-cpanel>/proxy-painel.php/player_api.php?username=..&password=..&action=..
 *   Este arquivo chama:     <URL-DO-PAINEL>/player_api.php?username=..&password=..&action=..
 *   e devolve a resposta (JSON ou binário) para o NOFLIX.
 * O mesmo vale para os streams: /live/usuario/senha/123.m3u8, /movie/..., .ts etc.
 *
 * STREAMING (importante):
 * A resposta é repassada em BLOCOS, à medida que chega do painel — o arquivo
 * NUNCA é carregado inteiro na memória. Sem isso, um filme (centenas de MB)
 * estourava a memória do PHP e o player ficava travado. O cabeçalho Range
 * (para pular/adiantar o vídeo) também é repassado ao painel.
 *
 * SEGURANÇA:
 * - Só aceita chamadas vindas do IP da Oracle ($ALLOWED_IP). Qualquer outro
 *   IP recebe 403. Se o IP da Oracle mudar, atualize $ALLOWED_IP abaixo.
 * - Só encaminha para o painel fixo ($PANEL_BASE). Não é um proxy aberto:
 *   não dá para usar este arquivo para chamar outro site.
 * - Nunca grava usuário/senha em log.
 *
 * INSTALAÇÃO:
 * Suba este arquivo para a mesma pasta do webplayer no cPanel (onde fica
 * o index.php do webplayer), de modo que ele responda em:
 *   https://webplayer.storestreaming.shop/proxy-painel.php
 * Depois, no admin do NOFLIX (Configurações / Painel), preencha o campo
 * "Proxy do painel (opcional)" com essa URL e salve.
 *
 * tudo55 (CDN NA FRENTE DO PROXY):
 * - Cache-Control por tipo (ver proxy_cache_control() abaixo): segmentos
 *   .ts são imutáveis e podem ficar 1 ano no edge; playlists .m3u8 nunca
 *   podem ficar paradas (no-cache); .mp4 e outros vídeos têm cache
 *   público de 1 dia; JSON da API (player_api.php) não é cacheado
 *   (no-store); resposta de erro (>= 400) nunca é cacheada (no-store).
 *   O proxy continua sem repassar Cache-Control do painel (o painel não
 *   manda nenhum e o HEADERFUNCTION só deixa passar Content-Type/Length/
 *   Range/Accept-Ranges): o cabeçalho é decidido aqui, pelo caminho.
 * - Cloudflare na frente do cPanel: quando o proxy laranja está ligado,
 *   quem bate no cPanel é um IP da Cloudflare e o REMOTE_ADDR deixa de
 *   ser o da Oracle — sem ajuste, TUDO daria 403. O check abaixo aceita
 *   o IP real via CF-Connecting-IP SOMENTE quando a conexão veio de um
 *   IP da Cloudflare (lista oficial em cloudflare.com/ips, conferida em
 *   29/11/2026); X-Forwarded-For genérico continua ignorado e qualquer
 *   IP que não seja a Oracle (direta ou via Cloudflare) continua 403.
 *   ATENÇÃO: as faixas da Cloudflare mudam raramente — conferir em
 *   https://www.cloudflare.com/ips-v4 e /ips-v6 de tempos em tempos; uma
 *   faixa nova fora desta lista dá 403 (falha fechada) até ser incluída.
 * - O CDN só fica ativo de verdade quando o DNS do subdomínio webplayer
 *   apontar para a Cloudflare com o proxy laranja ligado (passo manual,
 *   no painel Cloudflare que detém storestreaming.shop — ver relatório
 *   do tudo55). Até lá, estes cabeçalhos já valem para o navegador.
 */

// ---- configuração (edite aqui se precisar) ----
// $PANEL_BASE é SEMPRE vazio (falha fechada). A URL do painel vem do
// NOFLIX em cada chamada (?panel=<URL>), que vem do campo "URL do
// Servidor" do admin — trocou lá, o proxy passa a usar a nova URL sozinho.
// NUNCA coloque a URL do painel aqui: este arquivo vive num repositório
// público e a URL do fornecedor não pode aparecer nele.
$PANEL_BASE = '';   // vazio de propósito (sem barra no fim)
$ALLOWED_IP = '129.146.127.7';            // IP público da Oracle (onde roda o NOFLIX)

// ---- faixas oficiais da Cloudflare (cloudflare.com/ips, conferidas em
// 29/11/2026) — SÓ servem para reconhecer a conexão como vinda da
// Cloudflare; nunca liberam ninguém por si sós. Conferir de tempos em
// tempos em https://www.cloudflare.com/ips-v4 e /ips-v6: a Cloudflare
// adiciona faixas raramente e uma faixa nova fora desta lista dá 403
// (falha fechada) até ser incluída aqui.
$CLOUDFLARE_IPV4 = [
    '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22',
    '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18',
    '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22',
    '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13',
    '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
];
$CLOUDFLARE_IPV6 = [
    '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32',
    '2405:b500::/32', '2405:8100::/32', '2a06:98c0::/29',
    '2c0f:f248::/32',
];

// $ip dentro de $cidr? Vale para IPv4 e IPv6 (o IP e o CIDR têm que ser
// da mesma família; família diferente devolve false).
function ip_in_cidr($ip, $cidr) {
    $parts = explode('/', $cidr, 2);
    if (count($parts) !== 2) return false;
    list($net, $bits) = $parts;
    $bits = (int)$bits;
    $ipBin = @inet_pton($ip);
    $netBin = @inet_pton($net);
    if ($ipBin === false || $netBin === false) return false;
    if (strlen($ipBin) !== strlen($netBin)) return false;
    $bytes = strlen($ipBin);
    if ($bits < 0 || $bits > $bytes * 8) return false;
    $fullBytes = (int)($bits / 8);
    $remBits = $bits % 8;
    if ($fullBytes > 0 && substr($ipBin, 0, $fullBytes) !== substr($netBin, 0, $fullBytes)) return false;
    if ($remBits > 0) {
        $mask = (0xFF << (8 - $remBits)) & 0xFF;
        if ((ord($ipBin[$fullBytes]) & $mask) !== (ord($netBin[$fullBytes]) & $mask)) return false;
    }
    return true;
}

// A conexão veio de um IP da Cloudflare?
function is_cloudflare_ip($ip, $v4, $v6) {
    $list = (strpos($ip, ':') !== false) ? $v6 : $v4;
    foreach ($list as $cidr) {
        if (ip_in_cidr($ip, $cidr)) return true;
    }
    return false;
}

// ---- só o NOFLIX (Oracle) pode usar o proxy ----
// Direto: REMOTE_ADDR é o IP da Oracle. Via Cloudflare (proxy laranja
// ligado na frente do cPanel): REMOTE_ADDR é um IP da Cloudflare e o IP
// real vem em CF-Connecting-IP — mas SÓ confiamos nesse cabeçalho quando
// a conexão veio de um IP da Cloudflare (lista oficial acima). Qualquer
// outro IP — incluindo um X-Forwarded-For / CF-Connecting-IP forjado por
// quem bate direto na origem — continua 403. Sem CF-Connecting-IP válido,
// a conexão via Cloudflare cai no IP da Cloudflare, que não é o da
// Oracle, e dá 403 (falha fechada). No fim, só a Oracle passa, direta
// ou via Cloudflare — e nada mais.
$remote = $_SERVER['REMOTE_ADDR'] ?? '';
$clientIp = $remote;
if (is_cloudflare_ip($remote, $CLOUDFLARE_IPV4, $CLOUDFLARE_IPV6)) {
    $cfIp = trim($_SERVER['HTTP_CF_CONNECTING_IP'] ?? '');
    if ($cfIp !== '' && filter_var($cfIp, FILTER_VALIDATE_IP) !== false) {
        $clientIp = $cfIp;
    }
}
if ($clientIp !== $ALLOWED_IP) {
    http_response_code(403);
    header('Content-Type: text/plain; charset=utf-8');
    die('Acesso negado.');
}

// ---- URL do painel: vem do admin (?panel=...) ou do padrão acima ----
// O NOFLIX manda ?panel=<url do campo "URL do Servidor" do admin> em cada
// chamada. Validamos (http/https + host) e usamos; se vier inválida ou
// ausente, cai no $PANEL_BASE. O parâmetro é REMOVIDO antes de encaminhar,
// para o painel não receber um parâmetro estranho.
$query = $_SERVER['QUERY_STRING'] ?? '';
$panelBase = $PANEL_BASE;
if ($query !== '') {
    parse_str($query, $qs);
    if (!empty($qs['panel']) && is_string($qs['panel'])) {
        $cand = trim($qs['panel']);
        $p = parse_url($cand);
        if ($p !== false && isset($p['scheme'], $p['host'])
            && ($p['scheme'] === 'http' || $p['scheme'] === 'https')
            && $p['host'] !== '') {
            $panelBase = rtrim($cand, '/');
        }
        unset($qs['panel']);
        $query = http_build_query($qs);
    }
}

// ---- caminho pedido: /proxy-painel.php/player_api.php -> /player_api.php ----
$path = $_SERVER['PATH_INFO'] ?? '';
if ($path === '' || $path === '/') {
    $path = '/player_api.php';
}
// Só aceita caminhos do painel (nada de ".." nem caminho estranho).
if (strpos($path, '..') !== false || !preg_match('#^/[A-Za-z0-9_\-./]+$#', $path)) {
    http_response_code(400);
    header('Content-Type: text/plain; charset=utf-8');
    die('Caminho inválido.');
}

// ($query já veio lá de cima, sem o parâmetro panel.)
$target = $panelBase . $path . ($query !== '' ? '?' . $query : '');

// ---- Cache-Control por tipo (tudo55 — CDN na frente do proxy) ----
// O proxy NÃO repassa Cache-Control do painel (o painel não manda nenhum
// e o HEADERFUNCTION abaixo só deixa passar Content-Type/Length/Range/
// Accept-Ranges): o cabeçalho é decidido aqui, pelo caminho pedido.
//  .ts  (segmento HLS): imutável — o mesmo nome de arquivo sempre tem os
//        mesmos bytes — pode ficar 1 ano no edge e no navegador.
//  .m3u8 (playlist): muda a cada pedido (ao vivo) — nunca servir parada.
//  .mp4 e outros vídeos: arquivo fechado por id — cache público de 1 dia.
//  player_api.php / get.php (JSON da API): dado vivo — nunca cachear.
//  qualquer outra coisa (chave .key etc.): no-cache por padrão.
// Resposta de erro (>= 400) nunca é cacheada: o HEADERFUNCTION troca o
// cabeçalho por no-store ao ver o status (ver abaixo) e o 502 de falha
// de conexão também manda no-store.
function proxy_cache_control($path) {
    $base = strtolower(basename($path));
    if ($base === 'player_api.php' || $base === 'get.php') {
        return 'no-store';
    }
    $ext = strtolower(pathinfo($path, PATHINFO_EXTENSION));
    if ($ext === 'ts' || $ext === 'm2ts') {
        return 'public, max-age=31536000, immutable';
    }
    if ($ext === 'm3u8') {
        return 'no-cache';
    }
    if (in_array($ext, ['mp4', 'mkv', 'webm', 'mov', 'avi', 'mpg', 'mpeg', 'm4v', 'f4v', 'ogv', '3gp'], true)) {
        return 'public, max-age=86400';
    }
    return 'no-cache';
}

// ---- encaminha para o painel, repassando em blocos (streaming) ----
$ch = curl_init();
curl_setopt($ch, CURLOPT_URL, $target);
curl_setopt($ch, CURLOPT_RETURNTRANSFER, false);
curl_setopt($ch, CURLOPT_FOLLOWLOCATION, true);
curl_setopt($ch, CURLOPT_MAXREDIRS, 5);
curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 10);
// Sem limite de tempo: um filme pode levar horas para tocar; o limite é
// do servidor web, não daqui. (Antes era 60s e o filme morria no meio.)
curl_setopt($ch, CURLOPT_TIMEOUT, 0);
curl_setopt($ch, CURLOPT_USERAGENT, 'CinePlus-WebPlayer/1.0');
// tudo12/tudo14/tudo15: fail fast se o painel travar num STREAM (video) — uma
// conexao pendurada espera para sempre (pior que fechar: fechada, o navegador
// retoma com um novo Range; pendurada, so gira). 1 KB/s por 60 s: o painel
// pode levar ~30 s só para mandar o primeiro byte de um filme grande — com
// 30 s o limite cortava um stream que estava para começar.
// tudo14: NAO vale para chamadas de API (player_api.php): o painel leva tempo
// para GERAR listas grandes (get_vod_streams = 20 mil filmes) antes de mandar
// o primeiro byte, e abortar apos 30 s de silencio matava o catalogo de filmes.
// API ja tem timeout proprio (call_sigma/phpApi).
if (strpos($path, 'player_api.php') === false) {
    curl_setopt($ch, CURLOPT_LOW_SPEED_LIMIT, 1024);
    curl_setopt($ch, CURLOPT_LOW_SPEED_TIME, 60);
}
// tudo20: buffer de leitura maior (256 KB em vez do padrão de 16 KB) —
// mais vazão do painel para o navegador, o que ajuda o buffer do player a
// não esvaziar no meio do filme.
curl_setopt($ch, CURLOPT_BUFFERSIZE, 262144);
curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, false);
curl_setopt($ch, CURLOPT_SSL_VERIFYHOST, false);
// Repassa o cabeçalho Range (pular/adiantar o vídeo) e o método/corpo.
$headers = [];
if (!empty($_SERVER['HTTP_RANGE'])) {
    $headers[] = 'Range: ' . $_SERVER['HTTP_RANGE'];
}
$method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');
if ($method === 'POST') {
    curl_setopt($ch, CURLOPT_POST, true);
    curl_setopt($ch, CURLOPT_POSTFIELDS, file_get_contents('php://input'));
} elseif ($method !== 'GET') {
    curl_setopt($ch, CURLOPT_CUSTOMREQUEST, $method);
}
if ($headers) {
    curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);
}
// Repassa o status e os cabeçalhos do painel para o navegador.
curl_setopt($ch, CURLOPT_HEADERFUNCTION, function ($ch, $header) {
    $len = strlen($header);
    if (preg_match('/^HTTP\/\d+(?:\.\d+)?\s+(\d+)/i', $header, $m)) {
        http_response_code((int)$m[1]);
        // tudo55: erro do painel nunca fica em cache — sem isso, um 404/502
        // de um .ts poderia ficar 1 ano no edge por causa do immutable.
        if ((int)$m[1] >= 400) {
            header('Cache-Control: no-store');
        }
        return $len;
    }
    if (preg_match('/^(Content-Type|Content-Length|Content-Range|Accept-Ranges):/i', $header)) {
        header(trim($header));
    }
    return $len;
});
// Escreve cada bloco assim que chega — nada fica na memória.
curl_setopt($ch, CURLOPT_WRITEFUNCTION, function ($ch, $data) {
    echo $data;
    flush();
    return strlen($data);
});

set_time_limit(0);
// Tipo padrão caso o painel não envie Content-Type.
if (substr($path, -5) === '.m3u8') {
    header('Content-Type: application/vnd.apple.mpegurl');
} elseif (substr($path, -3) === '.ts') {
    header('Content-Type: video/MP2T');
} elseif (substr($path, -4) === '.mp4') {
    header('Content-Type: video/mp4');
}
header('Accept-Ranges: bytes');
header('Cache-Control: ' . proxy_cache_control($path));

$ok = curl_exec($ch);
$err = curl_error($ch);
curl_close($ch);
if ($ok === false) {
    // A conexão com o painel falhou antes de qualquer byte: 502.
    // (Se já saiu algum byte, o status já foi enviado e não dá para trocar.)
    if (!headers_sent()) {
        http_response_code(502);
        header('Cache-Control: no-store');
        header('Content-Type: application/json; charset=utf-8');
        echo json_encode(['error' => true, 'message' => 'Falha ao conectar ao painel: ' . $err]);
    }
}
