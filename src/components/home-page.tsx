"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Footer } from "@/components/footer";
import { Navbar } from "@/components/navbar";
import {
  PanelHome,
  fetchPanelHomeBase,
  fetchPanelHomeTop10,
  type PanelHomeData,
} from "@/components/panel-home";
import { fetchPanelMe } from "@/lib/panel";
import { appUrl } from "@/lib/paths";

/**
 * tudo56 (parte 1): a primeira página é SÓ o painel — a TmdbHome (catálogo
 * curado estático embutido, com títulos não lançados e % Match inventada)
 * NUNCA mais renderiza aqui. Quem não está logado vai para /login (a
 * página de login já é real, com capas do painel); quem está logado mas o
 * painel falha vê erro com retry, nunca catálogo de demonstração.
 *
 * Decisão de modo:
 *   • logado + data → "panel" (PanelHome, como antes);
 *   • logado sem data → "panel-error" (erro real + retry + "Entrar
 *     novamente");
 *   • não logado → /login (redirect), EXCETO se o backend nem responde
 *     — aí é "panel-error" com retry, porque pode ser só o PHP fora
 *     (não se assume logout).
 */
export function HomePage() {
  const router = useRouter();
  const [mode, setMode] = useState<"checking" | "panel" | "panel-error">("checking");
  const [panelData, setPanelData] = useState<PanelHomeData | null>(null);
  const [attempt, setAttempt] = useState(0);

  /* tudo27 (item 5): home em DOIS estágios — a base (herói + fileiras)
     aparece assim que chega, e o Top 10 completa depois. Antes, um único
     fetchPanelHomeData esperava base + Top 10 (com as chamadas de
     categoria) antes de mostrar qualquer coisa: 20–30 s de skeleton. */
  useEffect(() => {
    let alive = true;
    setMode("checking");
    void fetchPanelHomeBase().then(async ({ loggedIn, data }) => {
      if (!alive) return;
      if (data) {
        setPanelData(data);
        setMode("panel");
        /* estágio 2, em segundo plano: o Top 10 entra quando chegar — as
           fileiras aparecem sozinhas (lista vazia = fileira escondida). */
        void fetchPanelHomeTop10(data.movies, data.series).then((top) => {
          if (!alive) return;
          setPanelData((prev) => (prev ? { ...prev, ...top } : prev));
        });
      } else if (loggedIn) {
        /* logado mas o painel não devolveu nada: erro em PT-BR, nunca
           cair para o TMDB silenciosamente */
        setMode("panel-error");
      } else {
        /* tudo56: fetchPanelHomeBase colapsa "deslogado" e "backend fora"
           no mesmo { loggedIn: false, data: null } — e os dois cookies de
           sessão (PHPSESSID e nf_remember) são HttpOnly (config.php:15 e
           remember_cookie_options), então o JS não os vê em
           document.cookie. A distinção é o próprio `me`: se o PHP
           responde loggedIn:false, o usuário está mesmo deslogado e vai
           para o login (com ?session=ended quando outro aparelho o
           expulsou, igual ao middleware); se o `me` nem responde (null),
           o backend pode estar fora — mostra o erro com retry em vez de
           assumir logout e jogar no login à toa. */
        const me = await fetchPanelMe();
        if (!alive) return;
        if (me && !me.loggedIn) {
          router.replace(appUrl(me.sessionEnded ? "/login?session=ended" : "/login"));
        } else {
          /* me null = backend fora (ou a sessão voltou entre as duas
             chamadas — o retry cobre); nunca assume deslogado aqui. */
          setMode("panel-error");
        }
      }
    });
    return () => {
      alive = false;
    };
  }, [attempt, router]);

  if (mode === "panel" && panelData) {
    return <PanelHome data={panelData} />;
  }

  if (mode === "checking") {
    return (
      <>
        <Navbar />
        <main>
          {/* skeleton da inicial: herói + fileiras, para a tela não parecer
              travada enquanto o catálogo do painel carrega */}
          <div className="relative h-[74svh] min-h-[440px] w-full animate-pulse bg-[#1b1b1b] md:h-[88svh] md:min-h-[600px]">
            <div className="absolute inset-x-0 bottom-[13%] px-4 md:px-12">
              <div className="h-4 w-32 rounded bg-white/10" />
              <div className="mt-4 h-12 w-3/4 max-w-[520px] rounded bg-white/10 md:h-16" />
              <div className="mt-4 h-4 w-56 rounded bg-white/10" />
              <div className="mt-7 h-12 w-36 rounded bg-white/10" />
            </div>
          </div>
          <div className="relative z-10 pb-20">
            <p className="px-4 pb-2 pt-4 text-[13px] text-white/50 md:px-12">
              Carregando seu catálogo…
            </p>
            {[0, 1].map((row) => (
              <div key={row} className="py-3 md:py-4">
                <div className="mb-2 px-4 md:px-12">
                  <div className="h-5 w-32 rounded bg-white/10" />
                </div>
                <div className="flex gap-2 overflow-hidden px-4 md:px-12">
                  {Array.from({ length: 8 }).map((_, i) => (
                    <div
                      key={i}
                      className="aspect-[2/3] w-[186px] shrink-0 animate-pulse rounded-[4px] bg-white/[0.06]"
                    />
                  ))}
                </div>
              </div>
            ))}
          </div>
        </main>
        <Footer />
      </>
    );
  }

  /* panel-error: logado sem painel, ou backend fora do ar. Erro real com
     retry — e o caminho de volta ao login, para quem prefere entrar de
     novo em vez de esperar o painel voltar. Nunca TmdbHome. */
  return (
    <>
      <Navbar />
      <main className="grid min-h-[70vh] place-items-center px-6">
        <div className="max-w-md text-center">
          <p className="text-[15px] font-semibold text-white">
            Não foi possível carregar o catálogo do seu servidor
          </p>
          <p className="mt-2 text-[13px] leading-relaxed text-white/55">
            O painel não respondeu agora. Confira sua conexão e tente
            novamente — seus filmes e séries aparecem aqui quando o painel
            voltar.
          </p>
          <div className="mt-5 flex flex-col items-center gap-3">
            <button
              type="button"
              onClick={() => setAttempt((n) => n + 1)}
              className="rounded-md bg-white px-5 py-2.5 text-[13.5px] font-semibold text-black transition hover:bg-white/85"
            >
              Tentar novamente
            </button>
            <Link
              href={appUrl("/login")}
              className="text-[13px] text-white/60 underline-offset-2 transition hover:text-white hover:underline"
            >
              Entrar novamente
            </Link>
          </div>
        </div>
      </main>
      <Footer />
    </>
  );
}
