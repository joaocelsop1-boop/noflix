"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import { useEffect, useRef, useState } from "react";
import { BellIcon, ChevronDownIcon, CloseIcon, DownloadIcon, MenuIcon, SearchIcon } from "@/components/icons";
import { useStore } from "@/components/store";
import { useTvMode } from "@/lib/tv-mode";
import { usePanelMe } from "@/lib/use-panel-me";
import { formatDateBR, panelLogout } from "@/lib/panel";
import { Wordmark } from "@/components/wordmark";
import { ProfileAvatar } from "@/components/avatar";
import { RenewQrModal } from "@/components/renew-qr-modal";
import { cn } from "@/lib/cn";
import { artUrl } from "@/lib/img";
import {apiUrl, appUrl} from "@/lib/paths";
import { supportUrl } from "@/lib/support";
import { NAV_LINKS, Sidebar } from "@/components/sidebar";
import type { CatalogueEntry } from "@/lib/catalogue";

export function Navbar() {
  const pathname = usePathname();
  const router = useRouter();
  const { profile, profiles, setProfile, setSearchOpen, hydrated } = useStore();
  /* tudoTV: toggle manual do modo TV — liga grava "on", desliga "off"
     (o override manual vence a detecção por user-agent). */
  const { enabled: tvEnabled, setMode: setTvMode } = useTvMode();
  const { me, loading: meLoading } = usePanelMe();
  const panelUser = me?.loggedIn ? me.user : null;
  /* tudo56: "Entrar" visível só quando se SABE que está deslogado — sem
     o loading, o botão piscaria na barra de quem está logado enquanto o
     `me` não volta. */
  const showLoginButton = !meLoading && !panelUser;
  const support = supportUrl(me?.support?.whatsapp, me?.support?.telegram);
  const [scrolled, setScrolled] = useState(false);
  const [menu, setMenu] = useState<null | "profile" | "bell" | "mobile">(null);
  /* Renovar VISÍVEL: o botão de renovação por QR vivia só dentro de
     Configurações → "Seu plano" (e no PlanGate quando o plano expirava)
     — o cliente tinha que adivinhar onde estava. Agora fica na barra
     superior, em todas as páginas, sempre que logado. */
  const [renewOpen, setRenewOpen] = useState(false);
  /** novidades do painel (sino): os 3 primeiros filmes do servidor */
  const [notifications, setNotifications] = useState<CatalogueEntry[]>([]);
  const [notifLoaded, setNotifLoaded] = useState(false);
  const shellRef = useRef<HTMLDivElement>(null);
  const ticking = useRef(false);

  useEffect(() => {
    const onScroll = () => {
      if (ticking.current) return;
      ticking.current = true;
      window.requestAnimationFrame(() => {
        setScrolled(window.scrollY > 24);
        ticking.current = false;
      });
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    setMenu(null);
  }, [pathname]);

  /* tudoTV2: Escape fecha qualquer menu/dropdown aberto (conta, sino,
     hambúrguer) — antes o menu da conta só fechava clicando fora ou
     navegando. O motor de TV dispara `tv:close-menus` no Back do controle
     (o Back do Android TV não é tecla Escape); ouvir os dois fecha o menu
     nos dois gestos. Não muda o resto do comportamento do menu. */
  useEffect(() => {
    const closeMenus = () => setMenu(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeMenus();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("tv:close-menus", closeMenus);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("tv:close-menus", closeMenus);
    };
  }, []);

  /* sino: busca as novidades no catálogo DO PAINEL quando aberto — antes
     mostrava 3 títulos fixos do catálogo curado (TMDB). */
  useEffect(() => {
    if (menu !== "bell" || notifLoaded) return;
    let alive = true;
    void fetch(apiUrl("/api/catalogue?tab=movie&limit=3"), { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { results?: CatalogueEntry[] } | null) => {
        if (!alive) return;
        setNotifications(Array.isArray(data?.results) ? data.results : []);
        setNotifLoaded(true);
      })
      .catch(() => {
        if (alive) setNotifLoaded(true);
      });
    return () => {
      alive = false;
    };
  }, [menu, notifLoaded]);

  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (!shellRef.current?.contains(event.target as Node)) setMenu(null);
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, []);

  return (
    <>
      {/* tudoMineTV: barra lateral (estilo MineTV) — vive aqui para
          aparecer em todas as páginas com Navbar. */}
      <Sidebar />
      <header
      ref={shellRef}
      /* tudoTV2: marca qual menu está aberto (o motor lê para saber que
         há menu aberto antes de navegar/voltar); ausente = nenhum aberto. */
      data-tv-menu-open={menu ?? undefined}
      className={cn(
        "nf-navbar fixed inset-x-0 top-0 z-50 transition-[background-color,backdrop-filter,box-shadow,left] duration-500 lg:left-[236px]",
        scrolled
          ? "bg-[#0f1220]/95 shadow-[0_8px_30px_rgba(0,0,0,0.55)] backdrop-blur-md"
          : "bg-gradient-to-b from-black/85 via-black/45 to-transparent",
      )}
    >
      <nav className="mx-auto flex h-[68px] w-full items-center gap-3 px-4 md:gap-7 md:px-12">
        {/* tudo49: hambúrguer — o cabeçalho tinha 7 links + logo + busca +
            sino + avatar numa só linha e não cabia em 390px (a fileira
            rolável de links espremia tudo e parecia "misturado"). Abaixo
            de xl ficam só hambúrguer, logo, busca, sino e avatar; os 7
            links vivem no menu do hambúrguer. */}
        <button
          type="button"
          onClick={() => setMenu((m) => (m === "mobile" ? null : "mobile"))}
          aria-label="Menu"
          aria-expanded={menu === "mobile"}
          className="focus-brand grid h-9 w-9 shrink-0 place-items-center rounded-full text-white transition hover:bg-white/10 xl:hidden"
        >
          {menu === "mobile" ? <CloseIcon width={20} height={20} /> : <MenuIcon width={20} height={20} />}
        </button>

        {/* tudoMineTV: a logo vive na lateral no desktop (fora do modo TV
            o .nf-navbar-brand some em lg+ — ver globals.css); no celular
            e na TV ela fica aqui. */}
        <span className="nf-navbar-brand shrink-0">
          <Wordmark className="text-[24px] md:text-[28px]" />
        </span>

        {/* tudoMineTV2: os 7 links NÃO vivem mais aqui no desktop — a
            barra lateral (Sidebar) já os tem, e as duas navegações juntas
            eram redundantes. O <ul> fica escondido fora do modo TV; no
            modo TV (lateral some) o CSS do globals.css o mostra em telas
            ≥1280px, e abaixo disso o hambúrguer cobre a navegação. O
            data-tv-nav continua aqui: o motor de setas lê os links
            deste <ul> quando ele está visível (modo TV). */}
        <ul data-tv-nav className="hidden items-center gap-5 text-[14px] xl:gap-6">
          {NAV_LINKS.map((link) => {
            const active =
              link.href === appUrl("/")
                ? pathname === "/" || pathname === appUrl("/")
                : pathname.startsWith(link.href);
            return (
              <li key={link.href}>
                <Link
                  href={link.href}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "tv-nav-link focus-brand whitespace-nowrap transition-colors duration-200",
                    active ? "font-semibold text-white" : "text-[#f2f4ff]/85 hover:text-white",
                  )}
                >
                  {link.label}
                </Link>
              </li>
            );
          })}
        </ul>

        <div className="ml-auto flex items-center gap-3 md:gap-5">
          {/* tudo56: botão "Entrar" VISÍVEL na barra superior quando
             deslogado (antes só existia dentro do menu do avatar —
             escondido, e o visitante nem sabia onde entrar). Vermelho
             btn-neon, igual ao botão de login. No celular some da barra
             (não cabia junto com logo + busca + sino + avatar) e vive no
             menu do hambúrguer. */}
          {showLoginButton && (
            <Link
              href={appUrl("/login")}
              className="hidden shrink-0 items-center rounded-full btn-neon px-4 py-2 text-[13px] font-bold whitespace-nowrap transition md:flex"
            >
              Entrar
            </Link>
          )}

          {/* Renovar VISÍVEL: botão na barra superior (só logado) que abre
              o QR de renovação direto — antes só existia dentro de
              Configurações → "Seu plano", escondido, e ninguém adivinhava
              que estava ali. Mesmo padrão do "Baixar aplicativo": some no
              celular e vive no menu do hambúrguer. */}
          {panelUser && (
            <button
              type="button"
              onClick={() => setRenewOpen(true)}
              className="hidden shrink-0 items-center rounded-full btn-neon px-4 py-2 text-[13px] font-bold whitespace-nowrap transition md:flex"
            >
              Renovar
            </button>
          )}

          {/* tudo19: botão "Baixar aplicativo" VISÍVEL na barra superior
             (antes só existia no menu da conta e no rodapé — escondido,
             e ninguém adivinhava que estava ali). Fica em todas as
             páginas, em computador e tablet: texto completo em telas
             ≥640px e "Baixar app" no tablet. No celular ele some da barra
             (não cabia junto com logo + busca + sino + avatar) e vive no
             menu do hambúrguer. Os links do menu da conta e do rodapé
             continuam. */}
          <a
            href={appUrl("/cineplus.apk")}
            download
            data-tv-hide
            className="hidden shrink-0 items-center gap-1.5 rounded-full bg-white px-3 py-2 text-[12px] font-bold whitespace-nowrap text-black transition hover:bg-white/85 md:flex"
          >
            <DownloadIcon width={15} height={15} />
            <span className="hidden sm:inline">Baixar aplicativo</span>
            <span className="sm:hidden">Baixar app</span>
          </a>

          <button
            type="button"
            onClick={() => setSearchOpen(true)}
            aria-label="Buscar títulos"
            className="focus-brand grid h-9 w-9 place-items-center rounded-full text-white/90 transition hover:bg-white/10 hover:text-white"
          >
            <SearchIcon width={19} height={19} />
          </button>

          {hydrated && profile?.kids && (
            <Link
              href={appUrl("/settings?tab=profile")}
              className="hidden rounded bg-[#22c55e]/20 px-2 py-1 text-[11px] font-bold uppercase tracking-[0.16em] text-[#86efac] sm:block"
            >
              Kids
            </Link>
          )}

          <div className="relative">
            <button
              type="button"
              aria-label="Notificações"
              onClick={() => setMenu((m) => (m === "bell" ? null : "bell"))}
              className="focus-brand relative grid h-9 w-9 place-items-center rounded-full text-white/90 transition hover:bg-white/10 hover:text-white"
            >
              <BellIcon width={19} height={19} />
              <span className="absolute right-2 top-2 h-1.5 w-1.5 rounded-full bg-netflix-red" />
            </button>
            <AnimatePresence>
              {menu === "bell" && (
                <motion.div
                  initial={{ opacity: 1, y: 0, scale: 1 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -6, scale: 0.98 }}
                  transition={{ duration: 0.18 }}
                  data-tv-menu-open
                  className="absolute right-0 top-12 w-[320px] overflow-hidden rounded-md border border-white/15 bg-[#0f1220]/98 py-2 shadow-2xl backdrop-blur-xl"
                >
                  <p className="px-4 pb-2 text-xs uppercase tracking-[0.18em] text-white/40">
                    Novidades do servidor
                  </p>
                  {notifications.length === 0 ? (
                    <p className="px-4 py-3 text-[13px] leading-relaxed text-white/55">
                      {notifLoaded
                        ? "Nenhuma novidade por aqui — navegue pelo catálogo."
                        : "Carregando novidades…"}
                    </p>
                  ) : (
                    notifications.map((t) => (
                      <button
                        key={t.key}
                        type="button"
                        onClick={() => {
                          setMenu(null);
                          /* tudo51 (M4): só monta URL de painel quando o
                             item TEM painel — sem ele, o id seria um tmdbId
                             e o play pediria ao painel um stream_id que não
                             existe. Sem painel, não navega. */
                          if (!t.panel) return;
                          const type = t.panel.type;
                          const id = t.panel.id;
                          router.push(
                            // tudo22: leva o ano do catálogo na URL (ver panel-home).
                            appUrl(`/play/0?panel=1&type=${type}&id=${id}&title=${encodeURIComponent(t.name)}${t.year ? `&year=${t.year}` : ""}`),
                          );
                        }}
                        className="flex w-full items-center gap-3 px-4 py-2 text-left transition hover:bg-white/5"
                      >
                        <span className="relative h-14 w-10 shrink-0 overflow-hidden rounded bg-[#0f1220]">
                          {t.poster ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={artUrl(t.poster)}
                              alt={t.name}
                              loading="lazy"
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <span className="grid h-full place-items-center bg-gradient-to-br from-white/15 to-transparent px-1 text-center text-[10px] text-white/70">
                              {t.name}
                            </span>
                          )}
                        </span>
                        <span className="min-w-0">
                          <span className="block truncate text-sm text-white">{t.name}</span>
                          <span className="block text-xs text-white/50">
                            {t.kind === "series" ? "Série" : "Filme"}
                            {t.year ? ` · ${t.year}` : ""}
                          </span>
                        </span>
                      </button>
                    ))
                  )}
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <div className="relative">
            <button
              type="button"
              onClick={() => setMenu((m) => (m === "profile" ? null : "profile"))}
              className="focus-brand flex items-center gap-2 rounded-md p-0.5 transition hover:opacity-90"
              aria-label="Account menu"
            >
              <ProfileAvatar
                avatar={hydrated && profile ? profile.avatar : "robot"}
                accent={hydrated && profile ? profile.accent : "#22e6ff"}
                rounded="rounded"
                className="h-8 w-8"
                kids={hydrated && profile?.kids}
              />
              <ChevronDownIcon
                width={16}
                height={16}
                className={cn("hidden transition-transform sm:block", menu === "profile" && "rotate-180")}
              />
            </button>

            <AnimatePresence>
              {menu === "profile" && (
                <motion.div
                  initial={{ opacity: 1, y: 0, scale: 1 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -6, scale: 0.98 }}
                  transition={{ duration: 0.18 }}
                  data-tv-menu-open
                  className="absolute right-0 top-12 w-[240px] overflow-hidden rounded-md border border-white/15 bg-[#0f1220]/98 shadow-2xl backdrop-blur-xl"
                >
                  {/* conta do painel: nome + plano + validade + sair */}
                  {panelUser ? (
                    <div className="border-b border-white/10 px-4 py-3">
                      <p className="truncate text-sm font-semibold text-white">{panelUser.name}</p>
                      <p className="truncate text-xs text-white/50">{panelUser.email}</p>
                      <p className="mt-1 text-xs text-white/70">
                        {panelUser.plan_name ? (
                          <>
                            Plano <span className="font-semibold text-white">{panelUser.plan_name}</span>
                            {" · válido até "}
                            <span className="font-semibold text-white">
                              {formatDateBR(panelUser.expires_at)}
                            </span>
                            {/* tudo51 (B5): nº de telas do plano (me.plan.screens,
                                fallback 1) — decisão do usuário: Anual 2,
                                Mensal 1, Quinzenal 1. */}
                            {` · ${me?.plan?.screens ?? 1} ${(me?.plan?.screens ?? 1) === 1 ? "tela" : "telas"}`}
                          </>
                        ) : (
                          "Sem plano ativo"
                        )}
                      </p>
                      <div className="mt-2 flex gap-2">
                        <Link
                          href={appUrl("/planos")}
                          onClick={() => setMenu(null)}
                          className="rounded-md btn-neon px-3 py-1.5 text-xs font-bold transition"
                        >
                          Ver planos
                        </Link>
                        <button
                          type="button"
                          onClick={() => {
                            /* tudo57 (3): ao sair, ir DIRETO para /app/login.
                               Antes era só refreshMe() + router.refresh() —
                               mas a HomePage é client e só re-checa o login
                               no mount, então com o catálogo já carregado o
                               app ficava na /app mostrando os filmes de quem
                               saiu (só o "Entrar" aparecia na barra). O
                               replace desmonta a home (nada do catálogo de
                               quem saiu fica na tela) e o login pede a senha
                               de novo — o logout no PHP já destruiu a sessão
                               e apagou o nf_remember, então não há
                               re-login automático. */
                            void panelLogout().then(() => {
                              setMenu(null);
                              router.replace(appUrl("/login"));
                            });
                          }}
                          className="rounded-md border border-white/20 px-3 py-1.5 text-xs font-semibold text-white/80 transition hover:border-white/50 hover:text-white"
                        >
                          Sair
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="border-b border-white/10 px-4 py-2">
                      <Link
                        href={appUrl("/login")}
                        onClick={() => setMenu(null)}
                        className="block py-1 text-sm font-semibold text-white transition hover:underline"
                      >
                        Entrar / Criar conta
                      </Link>
                      <Link
                        href={appUrl("/planos")}
                        onClick={() => setMenu(null)}
                        className="block py-1 text-sm text-white/90 transition hover:underline"
                      >
                        Ver planos
                      </Link>
                    </div>
                  )}
                  <div className="py-2">
                    {profiles
                      .filter((p) => p.id !== profile?.id)
                      .slice(0, 2)
                      .map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => {
                            setProfile(p);
                            setMenu(null);
                          }}
                          className="flex w-full items-center gap-3 px-4 py-2 text-sm text-white/90 transition hover:underline"
                        >
                          <ProfileAvatar
                            avatar={p.avatar}
                            accent={p.accent}
                            rounded="rounded"
                            className="h-8 w-8"
                          />
                          {p.name}
                        </button>
                      ))}
                  </div>
                  <div className="border-t border-white/10 py-2 text-sm">
                    <Link
                      href={appUrl("/my-list")}
                      onClick={() => setMenu(null)}
                      className="block px-4 py-2 text-white/90 transition hover:underline"
                    >
                      Minha Lista
                    </Link>
                    <Link
                      href={appUrl("/browse")}
                      onClick={() => setMenu(null)}
                      className="block px-4 py-2 text-white/90 transition hover:underline"
                    >
                      Ver todos os títulos
                    </Link>
                    <Link
                      href={appUrl("/settings")}
                      onClick={() => setMenu(null)}
                      className="block px-4 py-2 text-white/90 transition hover:underline"
                    >
                      Configurações
                    </Link>
                    <Link
                      href={appUrl("/ativar-tv")}
                      onClick={() => setMenu(null)}
                      className="block px-4 py-2 text-white/90 transition hover:underline"
                    >
                      Ativar minha TV
                    </Link>
                    {/* tudoTV: liga/desliga o modo TV (navegação por setas
                        + foco 10-foot). Não fecha o menu, para o ✓ ficar
                        visível na hora. */}
                    <button
                      type="button"
                      onClick={() => setTvMode(tvEnabled ? "off" : "on")}
                      aria-pressed={tvEnabled}
                      className="flex w-full items-center justify-between px-4 py-2 text-left text-white/90 transition hover:underline"
                    >
                      <span>Modo TV</span>
                      <span aria-hidden="true">{tvEnabled ? "✓" : ""}</span>
                    </button>
                    <a
                      href={appUrl("/cineplus.apk")}
                      download
                      data-tv-hide
                      onClick={() => setMenu(null)}
                      className="block px-4 py-2 text-white/90 transition hover:underline"
                    >
                      Baixar aplicativo
                    </a>
                    {support && (
                      <button
                        type="button"
                        onClick={() => {
                          setMenu(null);
                          window.dispatchEvent(new CustomEvent("nf:open-support"));
                        }}
                        className="block w-full px-4 py-2 text-left text-white/90 transition hover:underline"
                      >
                        Suporte
                      </button>
                    )}
                    {/* tudo58 (QR suporte TV): "Ajuda / Suporte" SÓ no
                        modo TV (tvEnabled) e só com contato no admin —
                        abre o painel de suporte com o QR (tudoMineTV5),
                        não mais o wa.me direto. Elemento focável normal
                        (<button>): alcançável pelas setas do controle
                        como qualquer item do menu. */}
                    {tvEnabled && support && (
                      <button
                        type="button"
                        onClick={() => {
                          setMenu(null);
                          window.dispatchEvent(new CustomEvent("nf:open-support"));
                        }}
                        className="block w-full px-4 py-2 text-left text-white/90 transition hover:underline"
                      >
                        Ajuda / Suporte
                      </button>
                    )}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </nav>

      {/* tudo49: menu do hambúrguer (só abaixo de xl) — os 7 links + baixar
          app + suporte. Fecha ao navegar (o useEffect de pathname zera o
          menu) e ao tocar num item. */}
      <AnimatePresence>
        {menu === "mobile" && (
          <motion.div
            initial={{ opacity: 1, y: 0 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.18 }}
            data-tv-menu-open
            className="border-t border-white/10 bg-[#0f1220]/98 px-4 pb-4 pt-2 shadow-2xl backdrop-blur-xl xl:hidden"
          >
            {/* tudo56: "Entrar" no menu do hambúrguer (mobile) — no menu
                antigo nem o link do avatar existia aqui. */}
            {showLoginButton && (
              <Link
                href={appUrl("/login")}
                onClick={() => setMenu(null)}
                className="mb-1 flex items-center justify-center rounded-md btn-neon px-3 py-2.5 text-[15px] font-bold transition"
              >
                Entrar
              </Link>
            )}
            {NAV_LINKS.map((link) => {
              // "Início" (href /app) só é ativo na home: pathname é "/" no
              // 1º carregamento (Traefik tira o /app) e "/app" após navegar.
              // startsWith("/app") marcaria Início em TODAS as páginas.
              const active =
                link.href === appUrl("/")
                  ? pathname === "/" || pathname === appUrl("/")
                  : pathname.startsWith(link.href);
              return (
                <Link
                  key={link.href}
                  href={link.href}
                  onClick={() => setMenu(null)}
                  className={cn(
                    "block rounded-md px-2 py-2.5 text-[15px] transition hover:bg-white/5",
                    active ? "font-semibold text-white" : "text-white/85",
                  )}
                >
                  {link.label}
                </Link>
              );
            })}
            <a
              href={appUrl("/cineplus.apk")}
              download
              data-tv-hide
              onClick={() => setMenu(null)}
              className="mt-1 flex items-center gap-2 rounded-md bg-white px-3 py-2.5 text-[14px] font-bold text-black transition hover:bg-white/85"
            >
              <DownloadIcon width={16} height={16} />
              Baixar aplicativo
            </a>
            {/* Renovar VISÍVEL no celular: no menu do hambúrguer (a barra
                não cabe o botão), abre o QR de renovação direto. */}
            {panelUser && (
              <button
                type="button"
                onClick={() => {
                  setMenu(null);
                  setRenewOpen(true);
                }}
                className="mt-1 flex w-full items-center justify-center rounded-md btn-neon px-3 py-2.5 text-[15px] font-bold transition"
              >
                Renovar
              </button>
            )}
            {support && (
              <button
                type="button"
                onClick={() => {
                  setMenu(null);
                  window.dispatchEvent(new CustomEvent("nf:open-support"));
                }}
                className="mt-1 block w-full rounded-md px-2 py-2.5 text-left text-[15px] text-white/85 transition hover:bg-white/5"
              >
                Suporte
              </button>
            )}
          </motion.div>
        )}
      </AnimatePresence>
      </header>
      {/* Renovar VISÍVEL: o modal do QR vive aqui (barra superior) para o
          botão "Renovar" abrir de qualquer página. */}
      <RenewQrModal open={renewOpen} onClose={() => setRenewOpen(false)} />
    </>
  );
}
