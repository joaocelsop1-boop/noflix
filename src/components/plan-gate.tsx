"use client";

import { useState } from "react";
import Link from "next/link";
import { appUrl } from "@/lib/paths";
import { RenewQrModal } from "@/components/renew-qr-modal";

/**
 * CTA de plano (frameXTV): mostrado no lugar do player quando o usuário
 * não tem plano ativo (canWatch=false) ou o stream responde 403
 * plan-required. Não é um erro — é o caminho para assinar.
 * tudoRenovarQR: o botão principal agora abre o QR de renovação (o
 * cliente escaneia com o celular e cai nos planos com o e-mail já
 * preenchido) — antes o "Ver planos" abria o site no navegador da TV,
 * e muitas TVs não têm navegador instalado. "Ver planos" continua como
 * caminho secundário para quem está no navegador.
 */
export function PlanGate({ reason }: { reason?: string }) {
  const [renewOpen, setRenewOpen] = useState(false);
  return (
    <div className="absolute inset-0 z-40 grid place-items-center bg-black px-6 text-center">
      <div className="max-w-md">
        <p className="text-[11px] font-semibold uppercase tracking-[0.24em] text-[#ff2bd6]">
          You&apos;re watching · CinePlus
        </p>
        <h2 className="mt-3 text-2xl font-bold text-white md:text-3xl">
          Ative um plano para assistir
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-white/60">
          {reason ??
            "Este conteúdo faz parte do seu painel e precisa de um plano ativo. Escolha um plano, pague com Pix e libere na hora."}
        </p>
        <div className="mt-6 flex flex-col items-center justify-center gap-2 sm:flex-row">
          <button
            type="button"
            onClick={() => setRenewOpen(true)}
            className="rounded-md btn-neon px-6 py-3 text-sm font-bold transition"
          >
            Renovar pelo celular
          </button>
          <Link
            href={appUrl("/planos")}
            className="rounded-md border border-white/25 px-6 py-3 text-sm font-semibold text-white/85 transition hover:border-white/60 hover:text-white"
          >
            Ver planos
          </Link>
          <Link
            href={appUrl("/login")}
            className="rounded-md border border-white/25 px-6 py-3 text-sm font-semibold text-white/85 transition hover:border-white/60 hover:text-white"
          >
            Entrar
          </Link>
        </div>
      </div>
      <RenewQrModal open={renewOpen} onClose={() => setRenewOpen(false)} />
    </div>
  );
}
