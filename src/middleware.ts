import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

/**
 * Auth guard: protected pages require a logged-in PHP session.
 *
 * Calls the PHP backend's action=me with the request cookies on every
 * request. Not logged in → redirect to /login.
 *
 * tudo21: SEM CACHE do `me` — o cache de 60s do tudo20 deixava uma sessão
 * encerrada (outro aparelho entrou) navegar por até 60s antes de cair no
 * login, e o usuário via a trava como "não funcionando". A checagem de
 * sessão não pode ser cacheada. O `me` é barato (só banco, sem chamada ao
 * painel), então checar sempre não pesa na navegação.
 *
 * Fail-open: if the PHP backend is down or answers something unusable, the
 * request passes through and the API routes surface the error to the UI —
 * a panel outage must never lock the whole site.
 *
 * Edge runtime: plain fetch only — no node APIs and no server-only imports
 * here.
 */

const PHP_BACKEND_URL = process.env.PHP_BACKEND_URL ?? "http://php:80";

/**
 * Sessão única (tudo20): devolve também se a sessão foi encerrada por um
 * login em outro aparelho — o middleware manda para /login?session=ended
 * para o usuário ver o motivo, em vez de cair no login sem explicação.
 */
async function checkSession(request: NextRequest): Promise<{ loggedIn: boolean | null; sessionEnded: boolean }> {
  const cookie = request.headers.get("cookie") ?? "";
  if (!cookie) return { loggedIn: false, sessionEnded: false };

  let loggedIn: boolean | null = null;
  let sessionEnded = false;
  try {
    const res = await fetch(`${PHP_BACKEND_URL}/api.php?action=me`, {
      headers: { cookie },
      signal: AbortSignal.timeout(5_000),
    });
    const data = (await res.json()) as { loggedIn?: unknown; sessionEnded?: unknown };
    if (typeof data.loggedIn === "boolean") loggedIn = data.loggedIn;
    sessionEnded = data.sessionEnded === true;
  } catch {
    loggedIn = null; // PHP down → fail open
  }

  return { loggedIn, sessionEnded };
}

export async function middleware(request: NextRequest) {
  const { loggedIn, sessionEnded } = await checkSession(request);
  if (loggedIn === false) {
    // Sem basePath no next.config.ts, o Next.js NÃO prefixa /app aqui:
    // o redirect tem que levar o /app explícito, senão cai na raiz (o site).
    // (Antes, com basePath, o pathname NÃO levava o basePath e ele era
    // prefixado ao formatar — pôr "/app/login" duplicava para /app/app/login.)
    const url = request.nextUrl.clone();
    url.pathname = "/app/login";
    if (sessionEnded) url.searchParams.set("session", "ended");
    return NextResponse.redirect(url);
  }
  // loggedIn === null means the panel could not be reached: let it through.
  /* tudoTV3: o `?tv=1` (APK de TV) vira header de requisição para o
     layout saber que é TV no servidor — o layout raiz não recebe
     searchParams, e o middleware é o único lugar do servidor que vê a
     query. O header só existe quando a flag está na URL; sem ele, o
     comportamento é exatamente o de antes. No redirect (deslogado), a
     flag sobrevive porque o clone da URL preserva a query. */
  if (request.nextUrl.searchParams.get("tv") === "1") {
    const requestHeaders = new Headers(request.headers);
    requestHeaders.set("x-nf-tv", "1");
    return NextResponse.next({ request: { headers: requestHeaders } });
  }
  return NextResponse.next();
}

export const config = {
  matcher: [
    /* tudo56: a primeira página (/) também é protegida — deslogado vai
       para /login em vez de ver a home. SEGURO para o retorno com só
       `nf_remember`: o checkSession chama `api.php?action=me` com os
       cookies, e o `me` restaura a sessão pelo token lembrar-de-mim
       (current_user → restore_remember_session, config.php) ANTES de
       responder — o middleware nunca vê só o cookie, ele vê o `me` já
       restaurado (loggedIn:true → passa). O validator não gira na
       restauração de propósito, então o Set-Cookie que o middleware não
       repassa não invalida nada. PHP fora continua fail-open
       (loggedIn null → passa, e a home mostra o erro com retry). */
    "/",
    "/browse/:path*",
    /* tudo27 (item 4): /search agora existe — sem isto, um visitante
       abria a busca sem login e só via resultado vazio. */
    "/search/:path*",
    "/movies/:path*",
    "/tv-shows/:path*",
    "/anime/:path*",
    "/my-list/:path*",
    "/new-popular/:path*",
    "/play/:path*",
    "/watch/:path*",
    "/title/:path*",
    "/genre/:path*",
    "/settings/:path*",
    /* tudoTV4 (frente B, 2): /planos também precisa do header x-nf-tv na
       carga fria direta com ?tv=1 — sem isto, o layout não sabia que era
       TV e o "Baixar aplicativo" piscava antes do toggle do provider.
       "/login" NÃO entra aqui de propósito: é a porta de entrada de quem
       está deslogado, e o guard acima redirecionaria /login → /app/login
       em loop (o Traefik tira o /app e o Next volta a ver /login). */
    "/planos/:path*",
    /* tudoPix: a página dedicada de pagamento também é protegida (só
       entra logado) e precisa do header x-nf-tv na carga fria com ?tv=1,
       como /planos. */
    "/pagamento/:path*",
  ],
};
