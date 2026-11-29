import type { Metadata, Viewport } from "next";
import "@fontsource-variable/inter";
import "@fontsource/anton/400.css";
import "./globals.css";
import { StoreProvider } from "@/components/store";
import { AppShell } from "@/components/app-shell";
import { BootIntro } from "@/components/boot-intro";
import { BootKiller } from "@/components/boot-killer";
import { ChunkReload } from "@/components/chunk-reload";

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
@media (prefers-reduced-motion:reduce){#nf-boot{animation:nf-boot-out .2s linear forwards}.nf-boot-bars i,.nf-boot-glow,.nf-boot-word,.nf-boot-rule{animation:none;opacity:0}}
`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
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
        {/* server-rendered so the title card is the first paint, never a flash */}
        <BootIntro />
        <StoreProvider>
          <AppShell>{children}</AppShell>
        </StoreProvider>
      </body>
    </html>
  );
}
