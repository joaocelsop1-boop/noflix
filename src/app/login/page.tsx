"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { Wordmark } from "@/components/wordmark";
import { ensureDefaultProfile, syncLocalDataForUser } from "@/components/store";
import { fetchPanelMe, panelLogin, panelRegister } from "@/lib/panel";
import { appUrl } from "@/lib/paths";
import { usePanelMe } from "@/lib/use-panel-me";
import { waHelpUrlFor } from "@/lib/support";
import QRCode from "qrcode";

type Mode = "login" | "register";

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

  /* tudo58 (QR suporte TV): contato do admin via /api/panel/me — o MESMO
     caminho de navbar/footer (usePanelMe + me.support). Só WhatsApp:
     sem número, não há QR (fail-closed, igual ao botão "Suporte").
     O número é usado exatamente como supportUrl usa (só trim, sem
     reformatar) — nunca há número fixo, fallback ou padrão aqui. */
  const { me } = usePanelMe();
  const waNumber = (me?.support?.whatsapp ?? "").trim();
  /* tudoQR: a URL do QR agora vem do helper compartilhado em
     @/lib/support (a MESMA que o QR do menu dentro do app usa). */
  const waHelpUrl = waHelpUrlFor(waNumber);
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
    /* tudoRenovarQR: ?dest=planos (QR de renovação) volta para os planos
       após entrar — whitelist: só "planos" é aceito, nunca URL externa. */
    if (params.get("dest") === "planos") {
      const dest = plano
        ? appUrl(`/planos?plano=${encodeURIComponent(plano)}`)
        : appUrl("/planos");
      return tvSuffix ? `${dest}${plano ? "&" : "?"}${tvSuffix}` : dest;
    }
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
    /* tudoRenovarQR: ?email= (QR de renovação) pré-preenche o e-mail —
       quem renova já tem conta, então o formulário abre em "Entrar" (o
       e-mail vence o ?plano=, que é para conta nova do site de vendas). */
    const emailParam = (params.get("email") ?? "").trim();
    if (emailParam && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailParam)) {
      setEmail(emailParam);
      setMode("login");
      return;
    }
    const plano = params.get("plano");
    if (plano) {
      setPlanFromSite(plano);
      setMode("register");
    }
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
          /* tudoFixHistorico: sessão restaurada num navegador que pode ter
             dados de outra conta — sincroniza antes de navegar. */
          if (me.user?.email) syncLocalDataForUser(me.user.email);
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
        /* tudoFixHistorico: outra conta neste navegador? Limpa o histórico
           e a lista da conta anterior antes de entrar. */
        syncLocalDataForUser(result.user?.email ?? email.trim());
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
        /* tudoFixHistorico: conta nova — o navegador não pode ter nada
           dela; limpa qualquer histórico/lista anterior. */
        syncLocalDataForUser(result.user?.email ?? email.trim());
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
          página é byte a byte a mesma). O que muda na TV: login limpo
          (sem mural nem faixa de destaque — removidos em tudoDesign2),
          cabeçalho e cartão compactados, e o QR de
          suporte encolhe em telas baixas (≤800px de altura) para não
          cobrir a borda direita do cartão. Conta de alturas no relatório
          da frente (base medida ao vivo 29/11: ~1120px a 1920w). */}
      <style>{`
        html.tv-mode .tv-login { padding-top: .5rem; padding-bottom: .5rem; }
        html.tv-mode .tv-login .wordmark { font-size: 36px; }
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
      <div className="relative z-10 flex w-full flex-col items-center">
      <Link href={appUrl("/")} aria-label="CinePlus home">
        <Wordmark className="nf-rise text-[34px] md:text-[40px]" />
      </Link>
      {/* tudo49: cartão responsivo — w-full + max-w-md com o px-4 do main
          como respiro lateral, para nunca ser cortado em 390px; padding
          menor no celular estreito. */}
      <div
        data-tv-scope
        className="tv-login-card mt-8 w-full max-w-md rounded-[18px] border border-[#222842] bg-[#0f1220] p-[26px] shadow-2xl"
      >
        {planFromSite && (
          <div className="mb-6 text-center">
            <span className="inline-block rounded-full bg-[#ff2bd6] px-3.5 py-1.5 text-[12px] font-bold text-white">
              Plano escolhido: <b>{planFromSite}</b>
            </span>
            <span className="mt-2 block text-[12px] text-white/60">Crie sua conta para continuar e pagar via Pix.</span>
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
          <div className="mt-6 rounded-md border border-[#ff6b6b]/40 bg-[#ff6b6b]/10 px-4 py-3 text-[13px] leading-relaxed text-white/85">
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
                className="mt-1.5 w-full rounded-xl border border-[#222842] bg-[#07080f] px-3.5 py-2.5 text-base text-white outline-none placeholder:text-white/30 focus:border-[#22e6ff]"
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
              className="mt-1.5 w-full rounded-xl border border-[#222842] bg-[#07080f] px-3.5 py-2.5 text-base text-white outline-none placeholder:text-white/30 focus:border-[#22e6ff]"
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
              className="mt-1.5 w-full rounded-xl border border-[#222842] bg-[#07080f] px-3.5 py-2.5 text-base text-white outline-none placeholder:text-white/30 focus:border-[#22e6ff]"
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
                className="mt-1.5 w-full rounded-xl border border-[#222842] bg-[#07080f] px-3.5 py-2.5 text-base text-white outline-none placeholder:text-white/30 focus:border-[#22e6ff]"
              />
            </label>
          )}

          {error && (
            <p role="alert" className="rounded-md border border-[#ff6b6b]/40 bg-[#ff6b6b]/10 px-3 py-2 text-sm text-[#ff6b6b]">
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
            className="w-full rounded-lg btn-neon py-2.5 text-base font-extrabold tracking-wide shadow-[0_0_32px_rgba(34,230,255,0.35)] transition focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#22e6ff]/60 disabled:opacity-60"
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
          xl (1280px). Mesmo QR, mesma frase, visível antes de entrar. */}
      {waHelpUrl && supportQr && (
        <aside aria-label="Ajuda e suporte" className="mt-5 flex items-center gap-3 rounded-2xl border border-[#222842] bg-[#0f1220]/90 p-3 xl:hidden">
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
          A classe .support-qr só aparece a partir de xl (1280px) e some no modo TV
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
