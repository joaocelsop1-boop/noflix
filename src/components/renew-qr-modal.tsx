"use client";

import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { appUrl, renewPlansUrl } from "@/lib/paths";
import { usePanelMe } from "@/lib/use-panel-me";

/**
 * tudoRenovarQR: modal de renovação por QR.
 *
 * Na TV, a opção "Renovar" abria o site no navegador da TV — e muitas
 * TVs não têm navegador/Google instalado, então a renovação morria ali.
 * Agora o clique mostra um QR GRANDE na tela: o cliente escaneia com o
 * celular e cai na página de planos com o e-mail já preenchido, escolhe
 * o plano e paga com Pix no celular.
 *
 * O QR é gerado no cliente com o encoder local `qrcode` (o mesmo do
 * login e do suporte) — nada de serviço externo. A URL é a NOSSA
 * (cineplus.shop/app/planos?email=...), nunca a do fornecedor.
 * Fail-closed: sem e-mail da conta logada, não há QR — mostra o caminho
 * para entrar. Fechar: botão grande (autofoco p/ controle remoto),
 * Escape, Back do controle (evento tv:close-menus) ou toque fora.
 */
export function RenewQrModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { me } = usePanelMe();
  const email = (me?.loggedIn ? me.user?.email : null) ?? null;
  const url = email ? renewPlansUrl(email) : null;
  const [qr, setQr] = useState<string | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  /* QR gerado ao abrir, com o e-mail da conta logada. */
  useEffect(() => {
    if (!open || !url) {
      setQr(null);
      return;
    }
    let alive = true;
    void QRCode.toDataURL(url, { errorCorrectionLevel: "M", margin: 1, width: 512 })
      .then((dataUrl) => {
        if (alive) setQr(dataUrl);
      })
      .catch(() => {
        if (alive) setQr(null);
      });
    return () => {
      alive = false;
    };
  }, [open, url]);

  /* Fechar: Escape, Back do controle (tv:close-menus) e autofoco no
     botão Fechar para o OK/Enter do controle fechar direto. */
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("tv:close-menus", onClose);
    closeRef.current?.focus();
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("tv:close-menus", onClose);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Renovar pelo celular"
      className="fixed inset-0 z-[70] grid place-items-center bg-black/85 px-4 py-6"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-lg rounded-[18px] border border-[#222842] bg-[#0f1220] p-6 text-center shadow-2xl md:p-8">
        <p className="text-[11px] font-semibold uppercase tracking-[0.24em] text-[#ff2bd6]">
          CinePlus · Renovar
        </p>
        <h2 className="mt-2 font-display text-[clamp(1.5rem,4vw,2.2rem)] leading-none text-white">
          Renovar pelo celular
        </h2>

        {!email || !url ? (
          <>
            <p className="mt-4 text-[14px] leading-relaxed text-white/70">
              Entre com sua conta para gerar o QR de renovação.
            </p>
            <a
              href={appUrl("/login")}
              className="mt-6 inline-flex rounded-md btn-neon px-6 py-3 text-sm font-bold"
            >
              Entrar
            </a>
          </>
        ) : !qr ? (
          <p className="mt-8 text-[14px] text-white/60">Gerando QR…</p>
        ) : (
          <>
            <p className="mt-3 text-[14px] leading-relaxed text-white/70">
              Escaneie com a câmera do celular para abrir a página de planos
              com seu e-mail já preenchido.
            </p>
            <span className="mx-auto mt-5 block w-fit rounded-[16px] bg-white p-3">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={qr}
                alt="QR code para renovar o plano pelo celular"
                width={280}
                height={280}
                className="h-[240px] w-[240px] md:h-[280px] md:w-[280px]"
              />
            </span>
            <p className="mt-4 break-all text-[12px] leading-relaxed text-white/50">{url}</p>
            <p className="mt-1 text-[13px] font-semibold text-white/80">{email}</p>
            <p className="mt-3 text-[12px] text-white/45">
              No celular, escolha o plano e pague com Pix — o acesso libera na hora.
            </p>
          </>
        )}

        <div className="mt-6 flex flex-col items-center justify-center gap-2 sm:flex-row">
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            className="rounded-md btn-neon px-6 py-3 text-sm font-bold transition focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#22e6ff]/60"
          >
            Fechar
          </button>
          <a
            href={appUrl("/planos")}
            className="rounded-md border border-white/25 px-6 py-3 text-sm font-semibold text-white/85 transition hover:border-white/60 hover:text-white"
          >
            Abrir no navegador
          </a>
        </div>
      </div>
    </div>
  );
}
