"use client";

import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { waHelpUrlFor } from "@/lib/support";

/**
 * tudoQR (QR dentro do app): o MESMO QR de suporte do login — mesmo
 * wa.me (número do admin via me.support.whatsapp + mensagem
 * pré-preenchida), mesmo encoder local `qrcode`, mesma caption.
 * Fail-closed: sem número no admin, não há URL, nada é gerado nem
 * renderizado. O número nunca é fixo aqui.
 */
export function SupportQr({
  whatsapp,
  size = 120,
}: {
  whatsapp?: string | null;
  size?: number;
}) {
  const url = waHelpUrlFor(whatsapp);
  const [qr, setQr] = useState<string | null>(null);

  /* QR gerado no cliente com o encoder local `qrcode` (já em
     package.json, o mesmo do login) — nada de serviço externo. */
  useEffect(() => {
    if (!url) {
      setQr(null);
      return;
    }
    let alive = true;
    void QRCode.toDataURL(url, { errorCorrectionLevel: "M", margin: 1, width: 256 })
      .then((dataUrl) => {
        if (alive) setQr(dataUrl);
      })
      .catch(() => {
        if (alive) setQr(null);
      });
    return () => {
      alive = false;
    };
  }, [url]);

  if (!url || !qr) return null;
  return (
    <div className="flex flex-col items-center px-3 pb-1 pt-2">
      <span className="rounded-[10px] bg-white p-1.5">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={qr}
          alt="QR code para falar com o suporte no WhatsApp"
          width={size}
          height={size}
        />
      </span>
      <p className="mt-2 text-center text-[12px] font-semibold leading-snug text-white/80">
        Precisa de ajuda? Aponte a câmera e fale com o suporte no WhatsApp
      </p>
    </div>
  );
}
