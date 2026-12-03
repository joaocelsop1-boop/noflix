"use client";

import { useState } from "react";
import { apiUrl } from "@/lib/paths";

export type ReportBrokenInfo = {
  /** nome do título como aparece no detalhe */
  title: string;
  kind: "movie" | "series";
  year?: number;
  /** id do painel (filmes/séries do painel) — identifica o título no anti-spam */
  panelId?: number;
  season?: number;
  episode?: number;
};

/**
 * Chave do anti-spam no front (1 aviso por título por sessão): a mesma
 * ideia existe no servidor (a sessão PHP guarda a chave), então nem
 * recarregar a página nem abrir outro navegador furam o limite — o
 * servidor é a trava de verdade, isto aqui só deixa o botão certo na hora.
 */
export function reportBrokenKey(info: ReportBrokenInfo): string {
  const id =
    info.panelId && info.panelId > 0
      ? `panel-${info.panelId}`
      : `title-${info.title.trim().toLowerCase()}|${info.year ?? 0}`;
  const ep =
    info.kind === "series" && info.season && info.episode
      ? `:S${info.season}E${info.episode}`
      : "";
  return `nf-reported-broken:${info.kind}:${id}${ep}`;
}

function alreadyReported(info: ReportBrokenInfo): boolean {
  try {
    return window.sessionStorage.getItem(reportBrokenKey(info)) === "1";
  } catch {
    return false;
  }
}

function markReported(info: ReportBrokenInfo): void {
  try {
    window.sessionStorage.setItem(reportBrokenKey(info), "1");
  } catch {
    /* armazenamento indisponível — o servidor continua sendo a trava */
  }
}

/**
 * tudo39: traduz a resposta do PHP ({ok, error, http, detail}) para uma
 * frase que o cliente (e o dono, no teste) entende — sem ela, um 403
 * ("bot bloqueado / sem /start") e um 401 ("token inválido") pareciam
 * o mesmo "não foi possível enviar".
 */
function describeFailure(
  data: { error?: string; http?: number; detail?: string } | null,
): string {
  if (!data) return "Não foi possível enviar agora — tente de novo.";
  if (data.error === "not_configured")
    return "Telegram não configurado no admin — preencha o token e o ID do chat em Servidor Sigma → Notificações Telegram.";
  const http = data.http ?? 0;
  const detail = (data.detail ?? "").trim();
  if (http === 401)
    return "Token do bot inválido (HTTP 401) — revise o token no admin.";
  if (http === 403)
    return (
      "O bot não consegue te escrever no Telegram (HTTP 403) — abra o bot no Telegram e toque em Iniciar." +
      (detail ? ` (${detail})` : "")
    );
  if (http === 400)
    return (
      "O Telegram recusou a mensagem (HTTP 400)." +
      (detail ? ` ${detail}` : "")
    );
  if (http > 0)
    return `O Telegram devolveu HTTP ${http}.` + (detail ? ` ${detail}` : "");
  return "Não foi possível enviar agora — tente de novo.";
}

/**
 * tudo29: botão "Avisar que não funcionou" — só aparece na tela de erro
 * de reprodução, e só quando o dono configurou o Telegram no admin
 * (`me.report_broken` = true). Depois do clique vira "Aviso enviado ✓"
 * e não deixa enviar de novo para o mesmo título na mesma sessão.
 *
 * tudo34: botão GRANDE e chamativo (largura total, texto grande, vermelho
 * de destaque) com frase clara convidando a avisar o suporte — impossível
 * de passar despercebido na tela de erro. Depois do clique continua
 * virando "✓ Aviso enviado".
 *
 * Se o envio falhar, a página NÃO quebra: mostra "Não foi possível
 * enviar agora" e deixa tentar de novo (nada foi marcado como enviado,
 * nem no front nem no servidor).
 */
export function ReportBrokenButton({
  info,
  enabled,
}: {
  info: ReportBrokenInfo;
  enabled: boolean;
}) {
  const [state, setState] = useState<"idle" | "sending" | "sent" | "failed">(() =>
    alreadyReported(info) ? "sent" : "idle",
  );
  /* tudo39: o motivo real da falha, em linguagem simples — antes o botão
     só dizia "Não foi possível enviar" e o erro (HTTP + detalhe do
     Telegram, que o PHP já devolve) ficava invisível, então ninguém
     sabia se era token inválido, bot sem /start ou outra coisa. */
  const [failDetail, setFailDetail] = useState<string | null>(null);

  if (!enabled) return null;

  const send = async () => {
    if (state === "sending" || state === "sent") return;
    setState("sending");
    setFailDetail(null);
    try {
      const res = await fetch(apiUrl("/api/report-broken"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          title: info.title,
          kind: info.kind,
          year: info.year ?? 0,
          panel_id: info.panelId ?? 0,
          season: info.season ?? 0,
          episode: info.episode ?? 0,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        http?: number;
        detail?: string;
      } | null;
      if (res.ok && data?.ok === true) {
        markReported(info);
        setState("sent");
      } else {
        setFailDetail(describeFailure(data));
        setState("failed");
      }
    } catch {
      setFailDetail("Sem conexão com o servidor — tente de novo.");
      setState("failed");
    }
  };

  if (state === "sent") {
    return (
      <span className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-5 py-3.5 text-[15px] font-bold text-white">
        ✓ Aviso enviado
      </span>
    );
  }

  return (
    <span className="flex w-full flex-col items-center gap-1">
      <button
        type="button"
        onClick={(event) => {
          /* tudo39: o clique NÃO pode subir para o player — a superfície
             de toque (play/pause) e o poke dos controles ficam acima/ao
             redor, e um toque que chegasse lá fazia a tela "piscar" e
             voltar para a mesma tela de erro. */
          event.stopPropagation();
          void send();
        }}
        onPointerUp={(event) => event.stopPropagation()}
        onTouchStart={(event) => event.stopPropagation()}
        disabled={state === "sending"}
        className="w-full rounded-xl bg-[linear-gradient(90deg,#22e6ff,#ff2bd6)] px-5 py-3.5 text-[15px] font-bold leading-snug text-[#07080f] shadow-lg transition hover:brightness-110 active:scale-[0.99] disabled:opacity-60"
      >
        {state === "sending"
          ? "Enviando aviso…"
          : "⚠️ Não conseguiu assistir? Toque aqui e avise o suporte!"}
      </button>
      {state === "failed" && (
        <span className="text-[12px] leading-relaxed text-white/60">
          {failDetail ?? "Não foi possível enviar agora — tente de novo."}
        </span>
      )}
    </span>
  );
}
