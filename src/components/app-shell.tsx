"use client";

import { AnimatePresence, motion } from "framer-motion";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { TitleModal } from "@/components/title-modal";
import { SearchOverlay } from "@/components/search-overlay";
import { SoundNotice } from "@/components/sound-notice";
import { CloudSync } from "@/components/cloud-sync";
import { InteractionWatchdog } from "@/components/interaction-watchdog";
import { SessionWatchdog } from "@/components/session-watchdog";
import { NfDiagnostics } from "@/components/nf-diagnostics";
import { useStore } from "@/components/store";
import { ChatIcon, CloseIcon } from "@/components/icons";
import { supportOptions } from "@/lib/support";
import { SupportQr } from "@/components/support-qr";
import { isSupportFloatHidden } from "@/lib/support-float";
import { usePanelMe } from "@/lib/use-panel-me";

/* tudo26: botão flutuante de suporte — SEMPRE visível, em todas as
   páginas (o botão ficava escondido dentro do menu do perfil, atrás de
   um clique). Só aparece quando há contato preenchido no admin (regra
   atual — não inventa contato): WhatsApp verde, Telegram azul. */
function SupportFloat() {
  const { me } = usePanelMe();
  const pathname = usePathname();
  /* tudo33 (b): some também quando um modal/overlay está aberto (detalhe
     do título ou busca) — o flutuante (z-130) fica POR CIMA do modal
     (z-80) e cobre o botão de fechar / o play. O estado vem da store,
     não só do pathname: o player vive em rota (/play, /watch), mas o
     modal abre sem trocar a rota. */
  const { activeSlug, activePanel, searchOpen } = useStore();
  const modalOpen = Boolean(activeSlug || activePanel) || searchOpen;
  /* tudo32: some no player e em tela cheia (ver isSupportFloatHidden). */
  const [isFullscreen, setIsFullscreen] = useState(false);
  useEffect(() => {
    const update = () => setIsFullscreen(Boolean(document.fullscreenElement));
    update();
    document.addEventListener("fullscreenchange", update);
    return () => document.removeEventListener("fullscreenchange", update);
  }, []);
  /* tudo34: o botão abre um menu com as DUAS opções (WhatsApp e Telegram)
     — o cliente escolhe qual quer usar. Só entram as configuradas no admin
     (support_whatsapp / support_telegram); sem nenhuma, o botão não aparece.
     O comportamento de sumir continua igual (tudo33): some no player, com
     modal/busca abertos e em tela cheia. */
  const options = supportOptions(me?.support?.whatsapp, me?.support?.telegram);
  const hidden =
    options.length === 0 || modalOpen || isSupportFloatHidden(pathname, isFullscreen);
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => {
    if (hidden) setMenuOpen(false);
  }, [hidden]);
  /* tudoMineTV5: "Suporte" do menu da conta e da lateral abre ESTE painel
     (com o QR) em vez de um link direto — navbar/sidebar disparam o
     evento nf:open-support. O listener vive aqui porque é este componente
     que guarda o estado do menu. */
  useEffect(() => {
    const open = () => {
      if (hidden) return;
      setMenuOpen(true);
    };
    window.addEventListener("nf:open-support", open);
    return () => window.removeEventListener("nf:open-support", open);
  }, [hidden]);
  if (hidden) return null;
  return (
    <>
      {menuOpen && (
        <button
          type="button"
          aria-label="Fechar menu de suporte"
          onClick={() => setMenuOpen(false)}
          className="fixed inset-0 z-[129] cursor-default"
        />
      )}
      {menuOpen && (
        <div className="fixed bottom-20 right-4 z-[130] w-60 rounded-2xl border border-white/10 bg-[#0f1220]/98 p-2 shadow-2xl backdrop-blur-xl md:bottom-24 md:right-5">
          <p className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-[0.16em] text-white/40">
            Falar com o suporte
          </p>
          {/* tudoQR: o MESMO QR do login, agora dentro do app — o cliente
              aponta a câmera sem sair do app. Só WhatsApp e só com número
              no admin (fail-closed); os links continuam abaixo. */}
          <SupportQr whatsapp={me?.support?.whatsapp} />
          {options.map((opt) => (
            <a
              key={opt.kind}
              href={opt.url}
              target="_blank"
              rel="noreferrer"
              onClick={() => setMenuOpen(false)}
              className="mt-1 flex items-center gap-3 rounded-xl px-4 py-3 text-[14px] font-bold text-white transition hover:brightness-110 active:scale-[0.99]"
              style={{
                backgroundColor: opt.kind === "whatsapp" ? "#25d366" : "#229ED9",
                color: opt.kind === "whatsapp" ? "#06281a" : "#fff",
              }}
            >
              <ChatIcon width={20} height={20} />
              {opt.label}
            </a>
          ))}
        </div>
      )}
      <button
        type="button"
        onClick={() => setMenuOpen((v) => !v)}
        aria-label={menuOpen ? "Fechar menu de suporte" : "Falar com o suporte"}
        aria-expanded={menuOpen}
        title="Falar com o suporte"
        className="fixed bottom-4 right-4 z-[130] flex h-12 items-center gap-2 rounded-full bg-[linear-gradient(90deg,#22e6ff,#ff2bd6)] px-4 text-[14px] font-bold text-[#07080f] shadow-2xl transition-transform hover:scale-105 md:bottom-5 md:right-5 md:h-14 md:px-5"
      >
        {menuOpen ? <CloseIcon width={24} height={24} /> : <ChatIcon width={26} height={26} />}
        <span>Suporte</span>
      </button>
    </>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const { toasts } = useStore();
  /* tudo41: o portão de perfis ("Bem-vindo à CinePlus / Crie sua conta")
     foi REMOVIDO — ele aparecia na entrada, o cliente digitava o nome e
     depois caía em OUTRA tela para fazer o cadastro. O perfil agora é só
     um detalhe interno: a store cria um padrão silencioso na hidratação
     (tudo40) e nenhum lugar abre mais essa tela. */
  return (
    <InteractionWatchdog>
      {children}

      <CloudSync />
      <SessionWatchdog />

      <SupportFloat />

      <SoundNotice />
      <TitleModal />
      <SearchOverlay />
      <NfDiagnostics />

      <div className="pointer-events-none fixed bottom-6 left-1/2 z-[120] flex -translate-x-1/2 flex-col items-center gap-2">
        <AnimatePresence>
          {toasts.map((t) => (
            <motion.div
              key={t.id}
              initial={{ opacity: 0, y: 18, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 10, scale: 0.98 }}
              transition={{ type: "spring", stiffness: 380, damping: 30 }}
              className="rounded-md border border-white/10 bg-[#1f1f1f]/95 px-5 py-3 text-sm font-medium text-white shadow-2xl backdrop-blur"
            >
              {t.message}
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </InteractionWatchdog>
  );
}
