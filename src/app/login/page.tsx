"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { Wordmark } from "@/components/wordmark";
import { ensureDefaultProfile } from "@/components/store";
import { fetchPanelMe, panelLogin, panelRegister } from "@/lib/panel";
import { apiUrl, appUrl } from "@/lib/paths";
import { artUrl } from "@/lib/img";
import { cleanTitle } from "@/lib/title-clean";
import { usePanelMe } from "@/lib/use-panel-me";
import QRCode from "qrcode";

type Mode = "login" | "register";

/** Uma capa real do catálogo para a vitrine do login. */
type ShowcasePoster = { key: string; name: string; poster: string };

/** Quantas capas reais a vitrine do login mostra (mural + faixa). */
const SHOWCASE_LIMIT = 24;

/** Quantos resultados a busca por "moana" pode trazer (só os exatos viram capa). */
const MOANA_SEARCH_LIMIT = 50;

/** tudo58 (QR suporte TV): mensagem pré-preenchida do QR / link de ajuda —
 * vai como ?text= no wa.me. O número NUNCA é fixo aqui: vem de
 * me.support.whatsapp em tempo de execução (mesma fonte do botão
 * "Suporte" — admin, aba Servidor Sigma, seção Suporte). */
const SUPPORT_HELP_MESSAGE = "Olá, preciso de ajuda com o CinePlus na TV";

/** Título limpo normalizado ("Moana 2 4K" / "MOANA 2 (Cinema)" → "moana 2"). */
function normCleanTitle(name: string): string {
  return cleanTitle(name)
    .title.normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * tudo55: posição do título na vitrine — 0 = "Moana", 1 = "Moana 2",
 * null = qualquer outro. Igualdade EXATA do título limpo: "Moana: Um Mar
 * de Aventuras", "Moana 3" ou qualquer outro título que só contenha a
 * palavra não casa, e sufixo de painel ("4K", "(2024)", "Dublado") não
 * atrapalha porque o cleanTitle já o tirou.
 */
function moanaRank(name: string): 0 | 1 | null {
  const t = normCleanTitle(name);
  if (t === "moana") return 0;
  if (t === "moana 2") return 1;
  return null;
}

/** Extrai as capas válidas de um payload de /api/catalogue. */
function parseShowcase(data: unknown): ShowcasePoster[] {
  if (!data || typeof data !== "object") return [];
  const results = (data as { results?: unknown }).results;
  if (!Array.isArray(results)) return [];
  const real: ShowcasePoster[] = [];
  for (const item of results) {
    if (!item || typeof item !== "object") continue;
    const rec = item as { key?: unknown; name?: unknown; poster?: unknown };
    const poster = typeof rec.poster === "string" ? rec.poster : "";
    const name = typeof rec.name === "string" ? rec.name : "";
    const key = typeof rec.key === "string" ? rec.key : "";
    if (!poster || !name || !key) continue;
    real.push({ key, name, poster });
  }
  return real;
}

/**
 * tudo55: Moana e Moana 2 SEMPRE em primeiro — o título principal do
 * serviço não pode ficar fora da vitrine só porque não entrou nos 24
 * mais populares. `found` vem da busca por nome; `base` é a lista dos 24.
 * Sem duplicar: se já estiverem na base, só sobem para o começo (mesma
 * chave ou mesmo título limpo); se não estiverem, entram no começo com a
 * capa que a própria busca devolveu. Se nenhum dos dois for achado, a
 * lista volta como estava (fail open).
 */
function pinMoanaFirst(base: ShowcasePoster[], found: ShowcasePoster[]): ShowcasePoster[] {
  const pinned: ShowcasePoster[] = [];
  const seenKeys = new Set<string>();
  const seenTitles = new Set<string>();
  const ranked = found
    .map((entry) => ({ entry, rank: moanaRank(entry.name) }))
    .filter((r): r is { entry: ShowcasePoster; rank: 0 | 1 } => r.rank !== null)
    .sort((a, b) => a.rank - b.rank);
  for (const { entry } of ranked) {
    if (seenKeys.has(entry.key)) continue;
    const title = normCleanTitle(entry.name);
    if (seenTitles.has(title)) continue;
    seenKeys.add(entry.key);
    seenTitles.add(title);
    pinned.push(entry);
  }
  const rest = base.filter(
    (entry) => !seenKeys.has(entry.key) && !seenTitles.has(normCleanTitle(entry.name)),
  );
  return [...pinned, ...rest];
}

/**
 * Login / cadastro do painel — visual escuro estilo frameXTV/CinePlus.
 * Em sucesso vai DIRETO para a Início (/) — ou para /planos?plano=<mesmo>
 * quando o cliente veio do site de vendas com um plano escolhido
 * (?plano=<id|nome>). Já logado, nem vê o formulário.
 * tudo34: sem tela intermediária — o perfil local padrão é criado aqui
 * (ensureDefaultProfile) para o portão de perfis nunca aparecer.
 */
export default function LoginPage() {
  const [mode, setMode] = useState<Mode>("login");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [whatsapp, setWhatsapp] = useState("");
  const [error, setError] = useState<string | null>(null);
  /* Sessão única (tudo20): o middleware manda para cá com ?session=ended
     quando outro aparelho entrou e esta sessão foi encerrada. */
  const [sessionNotice, setSessionNotice] = useState(false);
  /* tudo38: plano escolhido no site de vendas (?plano=Mensal). Quem vem
     do site veio para COMPRAR (conta nova), então o formulário abre em
     "Criar conta" e mostra o plano escolhido — antes abria em "Entrar"
     e não mostrava nem o nome nem o preço do plano. */
  const [planFromSite, setPlanFromSite] = useState<string | null>(null);
  const [forgot, setForgot] = useState(false);
  const [busy, setBusy] = useState(false);
  /* tudo54 (parte 3): vitrine de capas REAIS na tela de login — os
     primeiros filmes do catálogo curado TMDB (a mesma fonte que a home
     usa para visitante sem login: /api/catalogue deslogado serve o
     catálogo curado, nunca o painel). Fail open: se a busca falhar ou
     voltar vazia, `posters` fica [] e a página continua exatamente como
     antes — o login nunca depende do catálogo. */
  const [posters, setPosters] = useState<ShowcasePoster[]>([]);

  /* tudo58 (QR suporte TV): contato do admin via /api/panel/me — o MESMO
     caminho de navbar/footer (usePanelMe + me.support). Só WhatsApp:
     sem número, não há QR (fail-closed, igual ao botão "Suporte").
     O número é usado exatamente como supportUrl usa (só trim, sem
     reformatar) — nunca há número fixo, fallback ou padrão aqui. */
  const { me } = usePanelMe();
  const waNumber = (me?.support?.whatsapp ?? "").trim();
  const waHelpUrl = waNumber
    ? `https://wa.me/${waNumber}?text=${encodeURIComponent(SUPPORT_HELP_MESSAGE)}`
    : null;
  const [supportQr, setSupportQr] = useState<string | null>(null);

  /* QR gerado no cliente com o encoder local `qrcode` (já em
     package.json, o mesmo da tela de planos) — nada de serviço externo.
     Só existe quando há número; sem ele, nada é gerado nem renderizado. */
  useEffect(() => {
    if (!waHelpUrl) {
      setSupportQr(null);
      return;
    }
    let alive = true;
    void QRCode.toDataURL(waHelpUrl, { errorCorrectionLevel: "M", margin: 1, width: 256 })
      .then((url) => {
        if (alive) setSupportQr(url);
      })
      .catch(() => {
        if (alive) setSupportQr(null);
      });
    return () => {
      alive = false;
    };
  }, [waHelpUrl]);

  /* destino após entrar: /planos com o plano do site de vendas, ou a Início.
     tudoTV5 (item 10 + flash do "Baixar aplicativo"): carrega o `?tv=1`
     junto nos DOIS ramos — sem ele, a Início logada carrega sem a flag e:
     (a) o middleware não põe o header x-nf-tv, o layout não detecta TV e
     o boot do logado nasce escondido (causa 1 do boot sumido; a causa 2
     é o `nf.intro` em boot-intro.tsx); (b) a primeira tinta da home
     pós-login depende só do UA da TV — se o UA não casa com a lista, a
     barra + rodapé com "Baixar aplicativo" aparecem até a hidratação.
     O destino e o recarregamento total NÃO mudam: só a flag de TV viaja
     junto quando a página atual já a tinha (o middleware já preserva a
     flag nos redirects dele pelo mesmo motivo — o clone da URL preserva
     a query). Sem `tv=1` na URL atual, o destino sai exatamente como antes. */
  const afterAuth = () => {
    const params = new URLSearchParams(window.location.search);
    const tvSuffix = params.get("tv") === "1" ? "tv=1" : "";
    const plano = params.get("plano");
    if (plano) {
      const dest = appUrl(`/planos?plano=${encodeURIComponent(plano)}`);
      return tvSuffix ? `${dest}&${tvSuffix}` : dest;
    }
    const dest = appUrl("/");
    return tvSuffix ? `${dest}?${tvSuffix}` : dest;
  };

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("session") === "ended") {
      setSessionNotice(true);
    }
    const plano = params.get("plano");
    if (plano) {
      setPlanFromSite(plano);
      setMode("register");
    }
  }, []);

  /* tudo55: vitrine com Moana fixo em primeiro — a lista dos 24 mais
     populares (tudo54) + uma busca específica por "moana" no mesmo
     endpoint; o pinMoanaFirst põe Moana e Moana 2 no começo sem duplicar.
     Fail open: se qualquer uma das duas falhar, a outra continua valendo;
     se nenhuma achar o Moana, a vitrine fica como estava. */
  useEffect(() => {
    let alive = true;
    const fetchShowcase = (url: string): Promise<ShowcasePoster[]> =>
      fetch(apiUrl(url))
        .then((res) => (res.ok ? res.json() : null))
        .then(parseShowcase)
        .catch(() => []);
    void Promise.all([
      fetchShowcase(`/api/catalogue?tab=movie&offset=0&limit=${SHOWCASE_LIMIT}`),
      fetchShowcase(`/api/catalogue?tab=movie&q=moana&limit=${MOANA_SEARCH_LIMIT}`),
    ]).then(([base, found]) => {
      if (!alive) return;
      const merged = pinMoanaFirst(base, found);
      if (merged.length > 0) setPosters(merged);
    });
    return () => {
      alive = false;
    };
  }, []);

  /* tudo26: o formulário renderiza IMEDIATO — antes a página mostrava
     só uma tela preta com spinner até o fetchPanelMe resolver (vários
     segundos de preto a cada abertura). A checagem de "já logado" roda em
     segundo plano e só redireciona se estiver logado. */
  useEffect(() => {
    let alive = true;
    void fetchPanelMe()
      .then((me) => {
        if (!alive) return;
        if (me?.loggedIn) {
          /* tudo34: garante o perfil local antes de sair daqui, e navega
             por recarregamento total para a store hidratar já com ele —
             senão o portão de perfis apareceria sobre a Início. */
          ensureDefaultProfile(me.user?.name);
          /* tudoTV5 (Voltar): replace, não href — o PUSH deixava a
             entrada /login viva debaixo da home, e o Voltar caía nela e
             reentrava. O replace mantém o recarregamento total e o
             destino; só não empilha o /login no histórico. */
          window.location.replace(afterAuth());
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setForgot(false);
    setBusy(true);
    try {
      if (mode === "login") {
        const result = await panelLogin(email.trim(), password);
        if (!result.ok) {
          setError(result.error ?? "E-mail ou senha inválidos.");
          return;
        }
        // tudo34: perfil local padrão antes de navegar — sem ele, o portão
        // de perfis ("Who's watching?") cobriria a Início no primeiro acesso.
        ensureDefaultProfile(result.user?.name);
        // Navegação por recarregamento total: o login cria a sessão no
        // servidor, e o router.replace nem sempre refletia isso de primeira
        // (o usuário ficava na tela de login e só entrava após refresh
        // manual). Com o reload, o middleware e a página já veem a sessão.
        // tudoTV5 (Voltar): replace, não href — ver o comentário no
        // redirect de já-logado acima: sem a entrada /login no histórico,
        // o Voltar não cai no login e reentra.
        window.location.replace(afterAuth());
      } else {
        const result = await panelRegister({
          name: name.trim(),
          email: email.trim(),
          password,
          whatsapp: whatsapp.trim() || undefined,
        });
        if (!result.ok) {
          setError(result.error ?? "Não foi possível criar a conta.");
          return;
        }
        ensureDefaultProfile(name.trim());
        // tudoTV5 (Voltar): replace, não href — mesmo motivo dos dois
        // redirects acima: o /login não fica no histórico.
        window.location.replace(afterAuth());
      }
    } catch {
      // Antes não havia catch: se o fetch falhasse (rede, timeout), nada
      // aparecia na tela e o botão só voltava ao normal.
      setError("Não foi possível entrar. Confira sua conexão e tente novamente.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="tv-login relative flex min-h-screen flex-col items-center justify-center overflow-hidden bg-[#07080f] px-4 py-10">
      {/* tudoTV5 (item 3): o login da TV cabe na viewport COM MARGEM a 720p
          e 1080p, sem rolagem — overrides SÓ do modo TV, SÓ desta página
          (globals.css NÃO foi tocado: estas regras têm a mesma
          especificidade das de lá e vencem por virem depois no documento;
          fora do modo TV nenhuma delas existe, e no desktop/celular a
          página é byte a byte a mesma). O que muda na TV: sem a tagline e
          sem a fileira "EM DESTAQUE" (o mural de fundo já mostra os filmes
          de verdade — a fileira só existia porque no celular o mural fica
          coberto pelo cartão), cabeçalho e cartão compactados, e o QR de
          suporte encolhe em telas baixas (≤800px de altura) para não
          cobrir a borda direita do cartão. Conta de alturas no relatório
          da frente (base medida ao vivo 29/11: ~1120px a 1920w). */}
      <style>{`
        html.tv-mode .tv-login { padding-top: .5rem; padding-bottom: .5rem; }
        html.tv-mode .tv-login .wordmark { font-size: 36px; }
        html.tv-mode .tv-login-tagline { display: none; }
        html.tv-mode .tv-login-strip { display: none; }
        html.tv-mode .tv-login-card { margin-top: 1.25rem; padding: 1.25rem 1.75rem; }
        html.tv-mode .tv-login-card h1 { font-size: 1.4rem; margin-bottom: .75rem; }
        html.tv-mode .tv-login-card form { margin-top: 1.25rem; }
        html.tv-mode .tv-login-card input { padding: .7rem 1rem; }
        html.tv-mode .tv-login-card [data-tv-primary] { padding: .8rem 1rem; }
        html.tv-mode .tv-login-card form + div { margin-top: .75rem; }
        html.tv-mode .tv-login-card > p { margin-top: 1rem; }
        @media (max-height: 800px) {
          html.tv-mode .tv-support-qr { padding: .6rem .75rem; gap: .75rem; }
          html.tv-mode .tv-support-qr p { display: none; }
          html.tv-mode .tv-support-qr-tile { padding: 6px; }
          html.tv-mode .tv-support-qr-tile img { width: 96px; height: 96px; }
        }
      `}</style>
      {/* tudo54 (parte 3): mural de capas REAIS atrás do login — os
          mesmos filmes do catálogo (TMDB via /api/catalogue). Só renderiza
          quando há capas; sem elas, o fundo escuro de sempre. */}
      {posters.length > 0 && (
        <div aria-hidden="true" className="pointer-events-none absolute inset-0">
          <div className="grid h-full w-full grid-cols-4 gap-1 opacity-40 sm:grid-cols-6 md:grid-cols-8 lg:grid-cols-10">
            {posters.slice(0, 20).map((entry, i) => (
              <img
                key={`wall-${entry.key}`}
                src={artUrl(entry.poster)}
                alt=""
                /* tudoTV2: as 8 primeiras capas do mural carregam ansiosas
                   (antes TODAS eram lazy — o mural da entrada só completava
                   segundos depois da primeira tinta, na TV ~6 s). */
                loading={i < 8 ? "eager" : "lazy"}
                fetchPriority={i < 8 ? "high" : "auto"}
                className="h-full w-full object-cover"
                onError={(e) => {
                  e.currentTarget.style.display = "none";
                }}
              />
            ))}
          </div>
          <div className="absolute inset-0 bg-gradient-to-b from-[#07080f]/80 via-[#07080f]/60 to-[#07080f]/90" />
        </div>
      )}
      <div className="relative z-10 flex w-full flex-col items-center">
      <Link href={appUrl("/")} aria-label="CinePlus home">
        <Wordmark className="nf-rise text-[34px] md:text-[40px]" />
      </Link>
      <p className="tv-login-tagline mt-2 text-[11px] font-semibold uppercase tracking-[0.24em] text-white/40">
        You&apos;re watching · CinePlus
      </p>

      {/* tudo54 (parte 3): faixa de capas reais acima do cartão — no
          celular o mural de fundo fica quase todo coberto pelo cartão, então
          a faixa garante que os filmes de verdade apareçam em qualquer tela.
          Só existe quando há capas; sem elas, some sem deixar buraco.
          tudo55: Moana e Moana 2 são as duas primeiras capas da faixa. */}
      {posters.length > 0 && (
        <section
          aria-label="Filmes em destaque na CinePlus"
          className="tv-login-strip mt-6 w-full max-w-md"
        >
          <p className="mb-2 text-center text-[11px] font-semibold uppercase tracking-[0.24em] text-white/50">
            Em destaque na CinePlus
          </p>
          <div className="flex gap-2 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {posters.map((entry, i) => (
              <img
                key={`strip-${entry.key}`}
                src={artUrl(entry.poster)}
                alt={entry.name}
                title={entry.name}
                /* tudo55: as 4 primeiras capas (Moana e Moana 2 à frente)
                   carregam ansiosas e com prioridade alta — na carga fria
                   o fundo ficava preto até as imagens decodificarem. */
                loading={i < 4 ? "eager" : "lazy"}
                fetchPriority={i < 4 ? "high" : "auto"}
                className="h-[104px] w-[70px] shrink-0 rounded-md border border-white/10 object-cover shadow-lg"
                onError={(e) => {
                  e.currentTarget.style.display = "none";
                }}
              />
            ))}
          </div>
        </section>
      )}

      {/* tudo49: cartão responsivo — w-full + max-w-md com o px-4 do main
          como respiro lateral, para nunca ser cortado em 390px; padding
          menor no celular estreito. */}
      <div
        data-tv-scope
        className="tv-login-card mt-8 w-full max-w-md rounded-xl border border-white/10 bg-[#0f1220] p-5 shadow-2xl sm:p-6 md:p-8"
      >
        {planFromSite && (
          <div className="mb-6 rounded-md border border-[#e50914]/40 bg-[#e50914]/10 px-4 py-3 text-center text-[14px] leading-relaxed text-white/90">
            Plano escolhido: <b>{planFromSite}</b>
            <span className="block text-[12px] text-white/60">Crie sua conta para continuar e pagar via Pix.</span>
          </div>
        )}
        {/* tudo54 (parte 3, inspeção ao vivo 12:21): o botão já era o
            elemento mais visível — o que faltava era deixar CLARO o caminho.
            Título explícito acima das abas: quem já pagou sabe que é aqui. */}
        <h1 className="mb-4 text-center text-lg font-bold text-white">
          {mode === "login" ? "Já sou assinante" : "Criar minha conta"}
        </h1>
        {/* abas Entrar / Criar conta */}
        <div className="grid grid-cols-2 rounded-md bg-white/5 p-1">
          {(
            [
              { id: "login", label: "Entrar" },
              { id: "register", label: "Criar conta" },
            ] as Array<{ id: Mode; label: string }>
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setMode(tab.id);
                setError(null);
                setForgot(false);
              }}
              aria-pressed={mode === tab.id}
              className={
                mode === tab.id
                  ? "rounded-md btn-neon px-3 py-2 text-sm font-bold"
                  : "rounded-md px-3 py-2 text-sm font-semibold text-white/60 transition hover:text-white"
              }
            >
              {tab.label}
            </button>
          ))}
        </div>

        {sessionNotice && (
          <div className="mt-6 rounded-md border border-[#e50914]/40 bg-[#e50914]/10 px-4 py-3 text-[13px] leading-relaxed text-white/85">
            Sua sessão foi encerrada porque você entrou em outro aparelho. Entre
            novamente para continuar assistindo.
          </div>
        )}

        <form onSubmit={submit} className="mt-6 space-y-4">
          {mode === "register" && (
            <label className="block">
              <span className="text-xs font-semibold uppercase tracking-[0.14em] text-white/50">
                Nome
              </span>
              <input
                type="text"
                required
                autoComplete="name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Seu nome"
                className="mt-1.5 w-full rounded-md border border-white/15 bg-black/60 px-3.5 py-2.5 text-base text-white outline-none placeholder:text-white/30 focus:border-[#e50914]"
              />
            </label>
          )}

          <label className="block">
            <span className="text-xs font-semibold uppercase tracking-[0.14em] text-white/50">
              E-mail
            </span>
            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="voce@email.com"
              className="mt-1.5 w-full rounded-md border border-white/15 bg-black/60 px-3.5 py-2.5 text-base text-white outline-none placeholder:text-white/30 focus:border-[#e50914]"
            />
          </label>

          <label className="block">
            <span className="text-xs font-semibold uppercase tracking-[0.14em] text-white/50">
              Senha
            </span>
            <input
              type="password"
              required
              minLength={4}
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="mt-1.5 w-full rounded-md border border-white/15 bg-black/60 px-3.5 py-2.5 text-base text-white outline-none placeholder:text-white/30 focus:border-[#e50914]"
            />
          </label>

          {mode === "register" && (
            <label className="block">
              <span className="text-xs font-semibold uppercase tracking-[0.14em] text-white/50">
                WhatsApp <span className="normal-case text-white/35">(opcional)</span>
              </span>
              <input
                type="tel"
                autoComplete="tel"
                value={whatsapp}
                onChange={(e) => setWhatsapp(e.target.value)}
                placeholder="(00) 00000-0000"
                className="mt-1.5 w-full rounded-md border border-white/15 bg-black/60 px-3.5 py-2.5 text-base text-white outline-none placeholder:text-white/30 focus:border-[#e50914]"
              />
            </label>
          )}

          {error && (
            <p role="alert" className="rounded-md border border-[#e50914]/40 bg-[#e50914]/10 px-3 py-2 text-sm text-[#ff9ecf]">
              {error}
            </p>
          )}

          {/* tudo54 (parte 3): botão de entrar GRANDE e impossível de não
              ver — altura e fonte maiores, sombra vermelha mais forte e anel
              de foco. Só visual: rótulo e lógica de autenticação intactos. */}
          <button
            type="submit"
            disabled={busy}
            data-tv-primary
            className="w-full rounded-lg btn-neon py-2.5 text-base font-extrabold tracking-wide shadow-[0_0_32px_rgba(229,9,20,0.55)] transition focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#e50914]/60 disabled:opacity-60"
          >
            {busy ? "Aguarde…" : mode === "login" ? "Entrar e assistir →" : "Criar conta e assistir →"}
          </button>
        </form>

        {mode === "login" && (
          <div className="mt-4 text-center">
            <button
              type="button"
              onClick={() => {
                setForgot(true);
                setError(null);
              }}
              className="text-sm text-white/60 underline-offset-2 transition hover:text-white hover:underline"
            >
              Esqueci minha senha
            </button>
            {forgot && (
              <p className="mt-2 rounded-md bg-white/5 px-3 py-2 text-[13px] leading-relaxed text-white/70">
                Para recuperar sua senha, fale com o suporte informando o e-mail da conta.
                A recuperação por e-mail ainda não está ativa.
              </p>
            )}
          </div>
        )}

        <p className="mt-6 text-center text-xs leading-relaxed text-white/35">
          Ao entrar, você concorda com os termos de uso da CinePlus.
        </p>
      </div>
      {/* tudoMineTV: no celular (abaixo de md) o QR fica em fluxo, abaixo
          do cartão de login — o .support-qr fixo só aparece a partir de
          md. Mesmo QR, mesma frase, visível antes de entrar. */}
      {waHelpUrl && supportQr && (
        <aside aria-label="Ajuda e suporte" className="mt-5 flex items-center gap-3 rounded-2xl border border-white/10 bg-[#0f1220]/90 p-3 md:hidden">
          <span className="shrink-0 rounded-[10px] bg-white p-1.5">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={supportQr}
              alt="QR code para falar com o suporte no WhatsApp"
              width={96}
              height={96}
            />
          </span>
          <p className="text-sm font-semibold leading-snug text-white/90">
            Precisa de ajuda? Aponte a câmera e fale com o suporte no WhatsApp
          </p>
        </aside>
      )}
      </div>
      {/* tudo58 (QR suporte TV): cartão pequeno no canto, SÓ no modo TV
          (a classe .tv-support-qr é display:none fora de html.tv-mode —
          o gating é por CSS, então vale mesmo antes da hidratação).
          QR discreto (~148 px) + texto exato ao lado; sem número no
          admin, o bloco inteiro some (fail-closed). */}
      {waHelpUrl && supportQr && (
        <aside aria-label="Ajuda e suporte" className="tv-support-qr">
          <span className="tv-support-qr-tile">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={supportQr}
              alt="QR code para falar com o suporte no WhatsApp"
              width={148}
              height={148}
            />
          </span>
          <p>Precisa de ajuda? Aponte a câmera e fale com o suporte no WhatsApp</p>
        </aside>
      )}
      {/* tudoMineTV: o MESMO QR no login NORMAL (fora, antes de entrar).
          A classe .support-qr só aparece a partir de md e some no modo TV
          (para não duplicar com o .tv-support-qr acima); no celular o QR
          vive em fluxo, abaixo do cartão (ver acima). Número lido em
          tempo de execução de me.support.whatsapp — nunca hardcoded. */}
      {waHelpUrl && supportQr && (
        <aside aria-label="Ajuda e suporte" className="support-qr">
          <span className="support-qr-tile">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={supportQr}
              alt="QR code para falar com o suporte no WhatsApp"
              width={120}
              height={120}
            />
          </span>
          <p>Precisa de ajuda? Aponte a câmera e fale com o suporte no WhatsApp</p>
        </aside>
      )}
    </main>
  );
}
