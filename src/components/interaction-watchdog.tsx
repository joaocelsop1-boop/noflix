"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { LAST_ERROR_KEY } from "@/lib/auto-reload";

/**
 * tudoMineTV4 (item 4): detector de controles mortos por INTERAÇÃO.
 *
 * A sonda de hidratação do tudoMineTV3 só cobre "o React nunca
 * hidratou" (load + 8s). O bug de 29/11 é outro: a página hidrata, o
 * herói gira (React vivo), e DEPOIS os controles param de responder —
 * a sonda nunca dispara porque __nfHydrated já é true.
 *
 * Como detecta: um listener NATIVO (não-React) de pointerdown em
 * captura na window registra cada toque num elemento interativo; um
 * onClickCapture do React no wrapper confirma que o sistema de eventos
 * do React processou o clique. Se um toque num botão/link não for
 * seguido de um onClickCapture do React em 600ms (alvo ainda no DOM,
 * sem navegação no meio) → a entrega de eventos do React morreu:
 * grava o diagnóstico em sessionStorage['nf-last-error'] e recarrega
 * com orçamento próprio (3 por URL, 6 no total — nunca entra em loop;
 * sem orçamento, só registra e para de tentar).
 *
 * O wrapper é display:contents — não gera caixa (o layout não muda),
 * mas continua sendo um limite do React, então o onClickCapture
 * dispara para qualquer clique dentro do app (inclusive em portais,
 * pois os eventos do React borbulham pela árvore React, não pelo DOM).
 */
const INTERACTIVE_SELECTOR =
  'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [role="button"]';
const RELOAD_COUNT_PREFIX = "nf-dead-controls-reload:";
const RELOAD_TOTAL_KEY = "nf-dead-controls-total";
const MAX_RELOADS_PER_URL = 3;
const MAX_RELOADS_TOTAL = 6;
const MIN_RELOAD_GAP_MS = 2000;
const DELIVERY_WINDOW_MS = 600;
const CHECK_EVERY_MS = 2000;

function bumpCount(key: "pointerdown" | "click" | "reactClick") {
  try {
    const raw = window.sessionStorage.getItem("nf-event-counts") ?? "{}";
    const counts = JSON.parse(raw) as Record<string, number>;
    counts[key] = (counts[key] ?? 0) + 1;
    window.sessionStorage.setItem("nf-event-counts", JSON.stringify(counts));
  } catch {
    /* sem contagem, o diagnóstico continua */
  }
}

/* fixbusca-t1 (item 2 — instrumentação, não correção): a anomalia da
   aba t1 deixou os contadores congelados mesmo após reload, e o código
   não explica como os ouvintes parariam — o login usa
   window.location.replace (reload total) e nada remove estes listeners.
   Para o próximo teste provar em qual camada o toque morre, o watchdog
   registra que o efeito MONTou (quantas vezes) e um BATIMENTO a cada
   tick do intervalo (2s): o painel mostra os dois. Montagens 0 =
   o efeito nunca rodou; batimento parado = o intervalo morreu;
   montagens ≥1 + batimento fresco + contadores parados = o toque não
   chega à página (causa fora do código). */
const WATCHDOG_MOUNTS_KEY = "nf-watchdog-mounts";
const WATCHDOG_ALIVE_KEY = "nf-watchdog-alive";

function markWatchdogMount() {
  try {
    const n = Number(window.sessionStorage.getItem(WATCHDOG_MOUNTS_KEY) ?? "0") || 0;
    window.sessionStorage.setItem(WATCHDOG_MOUNTS_KEY, String(n + 1));
    window.sessionStorage.setItem(WATCHDOG_ALIVE_KEY, String(Date.now()));
  } catch {
    /* sem marcação, o diagnóstico continua */
  }
}

function markWatchdogAlive() {
  try {
    window.sessionStorage.setItem(WATCHDOG_ALIVE_KEY, String(Date.now()));
  } catch {
    /* ignore */
  }
}

function describeElementAt(x: number, y: number): string {
  try {
    const el = document.elementFromPoint(x, y) as HTMLElement | null;
    if (!el) return "nada (ponto fora da página)";
    const tag = el.tagName.toLowerCase();
    const cls = typeof el.className === "string" ? el.className.slice(0, 60) : "";
    const text = (el.textContent ?? "").trim().slice(0, 40);
    return [tag, cls ? `cls=${cls}` : "", text ? `"${text}"` : ""].filter(Boolean).join(" ");
  } catch {
    return "—";
  }
}

function recordTap(type: string, event: { clientX: number; clientY: number }, target: Element) {
  try {
    window.sessionStorage.setItem(
      "nf-last-tap",
      JSON.stringify({
        type,
        at: new Date().toISOString().slice(11, 19),
        target: describeTarget(target),
        x: event.clientX,
        y: event.clientY,
        under: describeElementAt(event.clientX, event.clientY),
      }),
    );
  } catch {
    /* ignore */
  }
}

function describeTarget(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const text = (el.textContent ?? "").trim().slice(0, 60);
  const cls = typeof (el as HTMLElement).className === "string" ? (el as HTMLElement).className.slice(0, 80) : "";
  const aria = el.getAttribute("aria-label") ?? "";
  return [tag, aria ? `aria=${aria}` : "", text ? `"${text}"` : "", cls ? `cls=${cls}` : ""].filter(Boolean).join(" ");
}

export function InteractionWatchdog({ children }: { children: ReactNode }) {
  const pendingRef = useRef<{ at: number; target: Element; href: string } | null>(null);
  const lastReactClickRef = useRef(0);

  useEffect(() => {
    markWatchdogMount();
    const onPointerDown = (event: PointerEvent) => {
      // Botão direito/meio não gera click — sem filtro, todo
      // clique-direito seria um falso positivo.
      if (event.button !== 0) return;
      const target = (event.target as Element | null)?.closest?.(INTERACTIVE_SELECTOR) as Element | null;
      if (!target) return;
      bumpCount("pointerdown");
      recordTap("pointerdown", event, target);
      pendingRef.current = { at: Date.now(), target, href: window.location.href };
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    const onNativeClick = (event: MouseEvent) => {
      if (event.button !== 0) return;
      const target = (event.target as Element | null)?.closest?.(INTERACTIVE_SELECTOR) as Element | null;
      if (!target) return;
      bumpCount("click");
      recordTap("click", event, target);
      // Só arma se não houve pointerdown recente para o mesmo alvo: o clique
      // sintético (sem pointerdown) também precisa ser diagnosticado.
      pendingRef.current = { at: Date.now(), target, href: window.location.href };
    };
    window.addEventListener("click", onNativeClick, true);
    const timer = window.setInterval(() => {
      markWatchdogAlive();
      const pending = pendingRef.current;
      if (!pending) return;
      if (Date.now() - pending.at < DELIVERY_WINDOW_MS) return;
      pendingRef.current = null;
      // A navegação aconteceu (o clique funcionou e saiu da página).
      if (window.location.href !== pending.href) return;
      // O React processou o clique (capture do wrapper disparou).
      if (lastReactClickRef.current >= pending.at) return;
      // O alvo sumiu do DOM (menu fechou, modal abriu): o clique agiu.
      if (!pending.target.isConnected) return;
      // Controles mortos: o toque chegou ao elemento (evento nativo) e
      // o React não processou nada em 600ms.
      try {
        window.sessionStorage.setItem(
          LAST_ERROR_KEY,
          JSON.stringify({
            message: "tudoMineTV4: controles sem resposta — toque nativo sem onClick do React em 600ms",
            target: describeTarget(pending.target),
            url: pending.href,
            at: new Date().toISOString(),
            ua: window.navigator.userAgent,
          }),
        );
      } catch {
        /* sem diagnóstico, a recuperação continua */
      }
      // eslint-disable-next-line no-console
      console.error("[cineplus] controles sem resposta — recarregando:", describeTarget(pending.target));
      try {
        const now = Date.now();
        const at = Number(window.sessionStorage.getItem("nf-dead-controls-at") ?? "0") || 0;
        if (now - at < MIN_RELOAD_GAP_MS) return;
        const urlKey = `${RELOAD_COUNT_PREFIX}${pending.href}`;
        const n = Number(window.sessionStorage.getItem(urlKey) ?? "0") || 0;
        if (n >= MAX_RELOADS_PER_URL) return;
        const total = Number(window.sessionStorage.getItem(RELOAD_TOTAL_KEY) ?? "0") || 0;
        if (total >= MAX_RELOADS_TOTAL) return;
        window.sessionStorage.setItem(urlKey, String(n + 1));
        window.sessionStorage.setItem(RELOAD_TOTAL_KEY, String(total + 1));
        window.sessionStorage.setItem("nf-dead-controls-at", String(now));
      } catch {
        return;
      }
      window.location.reload();
    }, CHECK_EVERY_MS);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("click", onNativeClick, true);
      window.clearInterval(timer);
    };
  }, []);

  return (
    <div
      style={{ display: "contents" }}
      onClickCapture={() => {
        bumpCount("reactClick");
        lastReactClickRef.current = Date.now();
      }}
    >
      {children}
    </div>
  );
}
