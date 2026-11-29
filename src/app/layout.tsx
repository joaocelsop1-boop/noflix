import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import "@fontsource-variable/inter";
import "@fontsource/anton/400.css";
import "./globals.css";
import { StoreProvider } from "@/components/store";
import { TvModeProvider } from "@/components/tv-mode-provider";
import { AppShell } from "@/components/app-shell";
import { BootIntro } from "@/components/boot-intro";
import { BootKiller } from "@/components/boot-killer";
import { ChunkReload } from "@/components/chunk-reload";
import { getBootPosters } from "@/lib/boot-posters";
import { phpMe } from "@/lib/php";

export const metadata: Metadata = {
  title: "CinePlus — Assista a séries online, assista a filmes online",
  description:
    "A experiência CinePlus: navegue por milhares de títulos, passe o mouse para pré-visualizar e assista na hora no player embutido.",
  applicationName: "CinePlus",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 5,
  themeColor: "#000000",
};

/**
 * Everything the first paint needs, inline.
 *
 * Browsers block on this style but not on the stylesheet bundle, so inlining the
 * boot keyframes means the title card is already animating while the rest of
 * the CSS is still downloading. Nothing of the interface can appear first.
 *
 * tudo54 (parte 3): splash encurtado de ~2,1s para ~1,2s — inspeção ao vivo
 * 12:21 mediu ~5s de tela preta só com a marca antes do formulário do login
 * aparecer (carga fria + hidratação). Reverte o tudo48 (que tinha estendido
 * 0,9s -> 2,1s para o efeito tocar até o fim); a animação foi reescalada
 * para caber no corte (palavra 2,4s -> 1,3s, saída 1,6s -> 0,9s), então o
 * nome ainda sobe, brilha e some — só mais rápido.
 */
const CRITICAL_CSS = `
html,body{background:#141414;color:#fff;margin:0;min-height:100%}
#nf-boot{position:fixed;inset:0;z-index:9999;display:grid;place-items:center;overflow:hidden;background:#000;animation:nf-boot-out .4s ease-in .9s forwards}
#nf-boot.nf-boot-gone{display:none!important}
.nf-boot-glow{position:absolute;width:70vmin;height:70vmin;border-radius:9999px;background:rgba(229,9,20,.35);filter:blur(130px);opacity:0;animation:nf-boot-glow 1.3s ease-in-out forwards}
.nf-boot-bars{position:absolute;display:flex;align-items:center;gap:8px;height:120px}
.nf-boot-bars i{display:block;width:14px;height:100%;border-radius:2px;background:#e50914;transform:scaleY(0);transform-origin:center;animation:nf-boot-bar .9s ease-in-out forwards}
.nf-boot-bars i:nth-child(2){animation-delay:.06s}
.nf-boot-bars i:nth-child(3){animation-delay:.12s}
.nf-boot-word{position:absolute;margin-top:190px;font-family:var(--font-display);font-size:clamp(28px,6vw,54px);letter-spacing:.42em;text-indent:.42em;color:#fff;opacity:0;animation:nf-boot-word 1.3s cubic-bezier(.2,.8,.2,1) forwards}
.nf-boot-rule{position:absolute;height:2px;width:0;background:linear-gradient(90deg,transparent,#e50914,transparent);animation:nf-boot-rule .9s ease-in-out .2s forwards}
@keyframes nf-boot-bar{0%{transform:scaleY(0);opacity:0}32%{transform:scaleY(1);opacity:1}66%{transform:scaleY(1);opacity:1}100%{transform:scaleY(0);opacity:0}}
@keyframes nf-boot-glow{0%{opacity:0;transform:scale(.6)}40%{opacity:.6}75%{opacity:.35;transform:scale(1.12)}100%{opacity:0;transform:scale(1.5)}}
@keyframes nf-boot-word{0%{opacity:0;transform:translateY(16px) scale(.94)}36%{opacity:1;transform:translateY(0) scale(1)}76%{opacity:1;transform:scale(1.03)}100%{opacity:0;transform:scale(1.12)}}
@keyframes nf-boot-rule{0%{width:0;opacity:0}40%{width:46vmin;opacity:.9}100%{width:70vmin;opacity:0}}
@keyframes nf-boot-out{to{opacity:0;visibility:hidden}}
/* tudo55: mural de capas REAIS atrás da marca no splash — só existe quando
   o layout passa capas (visitante deslogado, ver RootLayout abaixo). Grade
   de pôsteres com o véu escuro por cima para a palavra "CinePlus" continuar
   legível; sem capas, o span nem é renderizado e o boot fica o preto de
   sempre. Vai no CSS crítico porque o mural tem que pintar na primeira
   tinta, junto com a marca — não depois do bundle. */
.nf-boot-wall{position:absolute;inset:0;display:grid;grid-template-columns:repeat(4,1fr);grid-auto-rows:1fr;gap:2px;opacity:.38}
.nf-boot-wall img{width:100%;height:100%;object-fit:cover;display:block}
.nf-boot-wall::after{content:"";position:absolute;inset:0;background:linear-gradient(180deg,rgba(0,0,0,.55),rgba(0,0,0,.35) 45%,rgba(0,0,0,.75))}
@media(min-width:640px){.nf-boot-wall{grid-template-columns:repeat(6,1fr)}}
@media(min-width:1024px){.nf-boot-wall{grid-template-columns:repeat(8,1fr)}}
@media (prefers-reduced-motion:reduce){#nf-boot{animation:nf-boot-out .2s linear forwards}.nf-boot-bars i,.nf-boot-glow,.nf-boot-word,.nf-boot-rule{animation:none;opacity:0}}
`;

/**
 * tudo55: o splash mostra OS FILMES DE VERDADE para o visitante deslogado.
 *
 * tudo57 (1a): a detecção antiga — só a presença do `PHPSESSID` — estava
 * errada e o mural NUNCA aparecia. O `config.php` dá `session_start()` em
 * TODA chamada ao PHP, até anônima (`action=me`, `catalog_snapshot`...),
 * e o PHP é same-origin via o rewrite /php/* — então qualquer visitante
 * deslogado que já carregou o app carrega um PHPSESSID e o layout pulava
 * o mural para todo mundo. `PHPSESSID` sozinho não diz nada.
 * O sinal certo é o `nf_remember`: ele só é emitido no login (tudo55,
 * `mint_remember_token` em api.php, em todo login bem-sucedido) e apagado
 * no logout — visitante anônimo nunca o tem. Com ele presente, confirma
 * com o `phpMe` (chamada interna barata ao PHP, que restaura a sessão
 * pelo token antes de responder); sem ele, com certeza deslogado e o
 * mural é buscado sem custo nenhum. Se o PHP estiver fora (`me` null),
 * fail-open: mostra o mural — são capas públicas do TMDB, nunca o
 * catálogo de um usuário — e o boot do logado continua igual.
 * Nada aqui chama o backend PHP quando não há `nf_remember`: a checagem
 * é local e não custa latência.
 * Custo conhecido: ler cookies() no layout raiz torna todas as rotas
 * dinâmicas (o build passa a mostrar ƒ em vez de ○) — o shell passa a
 * ser renderizado por requisição em vez de servido do cache estático.
 */
export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const cookieStore = await cookies();
  const hasRemember = cookieStore.has("nf_remember");
  let loggedIn = false;
  if (hasRemember) {
    const cookieHeader = cookieStore
      .getAll()
      .map((c) => `${c.name}=${c.value}`)
      .join("; ");
    const me = await phpMe(cookieHeader);
    loggedIn = me?.loggedIn === true;
  }
  const bootPosters = loggedIn ? [] : await getBootPosters();
  return (
    <html lang="en" style={{ backgroundColor: "#141414", colorScheme: "dark" }}>
      <head>
        {/* tudo27 (item 3): listeners de erro de chunk instalados ANTES de
            qualquer chunk carregar. O ChunkReload (tudo25) só registra os
            dele num useEffect — depois da hidratação — então um chunk que
            falha DURANTE a carga inicial do login disparava o erro sem
            nenhum listener no ar e a tela de erro aparecia. Este script
            roda durante o parse do HTML, antes de qualquer JS do app:
            num erro de chunk, faz reload duro (mesmo contador do
            auto-reload.ts — até 5 por sessão, com 2s entre eles, e nunca
            entra em loop). tudo28: o flag único do tudo27 não bastava —
            depois de um deploy, vários chunks podem falhar na mesma
            sessão, um por rota navegada. */}
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var F='nf-chunk-reload-done';function bad(m){m=(m||'').toLowerCase();return m.indexOf('loading chunk')>-1||m.indexOf('chunkloaderror')>-1||m.indexOf('failed to fetch dynamically imported module')>-1||m.indexOf('importing a module script failed')>-1||m.indexOf('unable to load')>-1||m.indexOf('load failed')>-1;}function once(){try{var n=Number(sessionStorage.getItem('nf-chunk-reload-count')||'0')||0;var at=Number(sessionStorage.getItem('nf-chunk-reload-at')||'0')||0;var now=Date.now();if(n>=5||now-at<2000)return;sessionStorage.setItem('nf-chunk-reload-count',String(n+1));sessionStorage.setItem('nf-chunk-reload-at',String(now));sessionStorage.setItem(F,'1');}catch(e){return;}window.location.reload();}window.addEventListener('error',function(e){var t=e.target;if((t&&(t.tagName==='SCRIPT'||t.tagName==='LINK'))||bad(e.message||''))once();},true);window.addEventListener('unhandledrejection',function(e){var r=e.reason;var m=typeof r==='string'?r:(r&&r.message)||'';if(bad(m))once();});}catch(e){}})();`,
          }}
        />
        <link rel="preconnect" href="https://image.tmdb.org" crossOrigin="" />
        {/* tudo55 (CDN): o vídeo vem do proxy do painel no cPanel — o
            preconnect aquece DNS + TCP + TLS antes do primeiro play.
            O host certo é webplayer (não webpartition). image.tmdb.org
            (capas) já tinha preconnect na linha acima. */}
        <link rel="preconnect" href="https://webplayer.storestreaming.shop" crossOrigin="" />
        <link rel="preconnect" href="https://m.media-amazon.com" crossOrigin="" />
        <link rel="preconnect" href="https://images.metahub.space" crossOrigin="" />
        <link rel="dns-prefetch" href="https://api.themoviedb.org" />
        <link rel="dns-prefetch" href="https://www.youtube-nocookie.com" />
        {/* critical CSS: the dark background and the whole boot card, inline so
            the title card animates on the very first paint — before the
            stylesheet, before hydration, before any script */}
        <style dangerouslySetInnerHTML={{ __html: CRITICAL_CSS }} />
      </head>
      <body className="min-h-screen bg-[#0f1220] text-white antialiased">
        {/* tudo25: reload guardado quando um chunk pós-deploy falha —
            o "Application error" do login na primeira tentativa. */}
        <ChunkReload />
        {/* tudo27 (item 5): tira o splash na hidratação — ver boot-killer.tsx */}
        <BootKiller />
        {/* server-rendered so the title card is the first paint, never a flash.
            tudo58 (falha 2): logado, o boot nasce escondido (hidden) — o
            usuário reabrindo /app cai direto na Início com o catálogo, sem
            o splash preto+logo de 1,2 s. Deslogado, o splash com mural
            continua igual. */}
        <BootIntro posters={bootPosters} hidden={loggedIn} />
        <StoreProvider>
          <TvModeProvider>
            <AppShell>{children}</AppShell>
          </TvModeProvider>
        </StoreProvider>
      </body>
    </html>
  );
}
