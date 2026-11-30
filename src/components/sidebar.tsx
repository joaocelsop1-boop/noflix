"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { SearchIcon } from "@/components/icons";
import { Wordmark } from "@/components/wordmark";
import { ProfileAvatar } from "@/components/avatar";
import { useStore } from "@/components/store";
import { usePanelMe } from "@/lib/use-panel-me";
import { formatDateBR, panelLogout } from "@/lib/panel";
import { supportUrl } from "@/lib/support";
import { cn } from "@/lib/cn";
import { appUrl } from "@/lib/paths";

/**
 * tudoMineTV: barra lateral estilo MineTV — cartão flutuante arredondado
 * com margens (216px, 20px de cada lado — tudoMineTV2: antes era um
 * painel de altura total encostado nas bordas, 245px; o MineTV usa o
 * cartão flutuante ~216px, x≈20–236), menu em ~15px, conteúdo à direita
 * (o deslocamento de 236px vive no globals.css). Fonte única dos links
 * do menu (o Navbar importa daqui — um só lugar para os 7 links).
 *
 * Visibilidade: `hidden lg:flex` (só desktop) + `html.tv-mode
 * .nf-sidebar { display: none }` no globals.css — no modo TV a lateral
 * some e a navegação por setas continua só com o menu superior, que o
 * motor espacial já conhece. Os links são <a> normais, então fora do
 * modo TV funcionam com mouse/teclado como qualquer link.
 */
export const NAV_LINKS = [
  { href: appUrl("/"), label: "Início" },
  { href: appUrl("/tv-shows"), label: "Séries" },
  { href: appUrl("/movies"), label: "Filmes" },
  { href: appUrl("/anime"), label: "Anime" },
  { href: appUrl("/new-popular"), label: "Novidades" },
  { href: appUrl("/browse"), label: "Navegar" },
  { href: appUrl("/my-list"), label: "Minha Lista" },
];

export function Sidebar() {
  const pathname = usePathname();
  const router = useRouter();
  const { profile, hydrated, setSearchOpen } = useStore();
  const { me } = usePanelMe();
  const panelUser = me?.loggedIn ? me.user : null;
  const support = supportUrl(me?.support?.whatsapp, me?.support?.telegram);

  return (
    <aside className="nf-sidebar fixed bottom-5 left-5 top-5 z-40 hidden w-[216px] flex-col rounded-2xl border border-white/10 bg-[#0f1220] shadow-[0_16px_40px_rgba(0,0,0,0.55)] lg:flex">
      <div className="flex h-[68px] shrink-0 items-center px-5">
        <Wordmark className="text-[24px]" />
      </div>

      <nav className="mt-2 flex flex-col gap-0.5 px-3" aria-label="Navegação principal">
        <button
          type="button"
          onClick={() => setSearchOpen(true)}
          className="mb-1 flex items-center gap-3 rounded-md px-3 py-2.5 text-left text-[15px] text-white/75 transition hover:bg-white/5 hover:text-white"
        >
          <SearchIcon width={18} height={18} />
          Buscar
        </button>
        {NAV_LINKS.map((link) => {
          const active =
            link.href === appUrl("/")
              ? pathname === "/" || pathname === appUrl("/")
              : pathname.startsWith(link.href);
          return (
            <Link
              key={link.href}
              href={link.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "rounded-md px-3 py-2.5 text-[15px] transition",
                active
                  ? "bg-white/10 font-semibold text-white"
                  : "text-white/75 hover:bg-white/5 hover:text-white",
              )}
            >
              {link.label}
            </Link>
          );
        })}
      </nav>

      <div className="mt-auto border-t border-white/10 p-3">
        {panelUser ? (
          <div className="mb-2 flex items-center gap-3 rounded-md px-2 py-2">
            <ProfileAvatar
              avatar={hydrated && profile ? profile.avatar : "robot"}
              accent={hydrated && profile ? profile.accent : "#e50914"}
              rounded="rounded"
              className="h-9 w-9 shrink-0"
              kids={hydrated && profile?.kids}
            />
            <span className="min-w-0">
              <span className="block truncate text-[14px] font-semibold text-white">
                {panelUser.name}
              </span>
              <span className="block truncate text-[12px] text-white/50">
                {panelUser.plan_name
                  ? `${panelUser.plan_name} · até ${formatDateBR(panelUser.expires_at)}`
                  : "Sem plano ativo"}
              </span>
            </span>
          </div>
        ) : (
          <Link
            href={appUrl("/login")}
            className="mb-2 flex items-center justify-center rounded-md btn-neon px-3 py-2.5 text-[14px] font-bold transition"
          >
            Entrar
          </Link>
        )}
        <Link
          href={appUrl("/settings")}
          className="block rounded-md px-3 py-2 text-[14px] text-white/75 transition hover:bg-white/5 hover:text-white"
        >
          Configurações
        </Link>
        <Link
          href={appUrl("/ativar-tv")}
          className="block rounded-md px-3 py-2 text-[14px] text-white/75 transition hover:bg-white/5 hover:text-white"
        >
          Ativar minha TV
        </Link>
        {support && (
          <button
            type="button"
            onClick={() => window.dispatchEvent(new CustomEvent("nf:open-support"))}
            className="block w-full rounded-md px-3 py-2 text-left text-[14px] text-white/75 transition hover:bg-white/5 hover:text-white"
          >
            Suporte
          </button>
        )}
        {panelUser && (
          <button
            type="button"
            onClick={() => {
              void panelLogout().then(() => {
                router.replace(appUrl("/login"));
              });
            }}
            className="block w-full rounded-md px-3 py-2 text-left text-[14px] text-white/75 transition hover:bg-white/5 hover:text-white"
          >
            Sair
          </button>
        )}
      </div>
    </aside>
  );
}
