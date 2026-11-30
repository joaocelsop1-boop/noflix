"use client";

import { useEffect, useState } from "react";

/**
 * tudoMineTV5 (diagnóstico): o teste ao vivo NÃO tem console nem DevTools,
 * então o diagnóstico precisa aparecer NA TELA. O painel mostra, ao vivo,
 * os contadores de eventos (nativo vs React) e os valores do sessionStorage
 * — é ele que discrimina as três camadas: (1) o toque nem chega à página
 * (contadores nativos parados), (2) chega mas o React não processa (nativo
 * sobe, React parado), (3) o React processa mas nada visível acontece
 * (os dois sobem — aí o problema é o handler/navegação, não o evento).
 *
 * Visível SOMENTE quando há algo a mostrar: ?diag=1 na URL, ou
 * sessionStorage['nf-last-error'] existe, ou o watchdog detectou um toque
 * morto. Nunca aparece no uso normal. O painel nasce EXPANDIDO quando há
 * erro detectado (ler sem precisar tocar — se os controles estão mortos,
 * o botão de expandir também pode estar). Fecha com o botão (grava
 * nf-diag-hidden=1 na sessão; reabre com ?diag=1).
 */

type TapRecord = { type: string; at: string; target: string; x: number; y: number; under: string };

function readTap(): TapRecord | null {
  try {
    const raw = window.sessionStorage.getItem("nf-last-tap");
    return raw ? (JSON.parse(raw) as TapRecord) : null;
  } catch {
    return null;
  }
}

function readStr(key: string): string {
  try {
    return window.sessionStorage.getItem(key) ?? "—";
  } catch {
    return "—";
  }
}

/* fixbusca-t1 (item 2): há quanto tempo o watchdog bateu pela última
   vez — o intervalo dele roda a cada 2s, então "há 2s" é fresco e
   qualquer valor alto (ou "sem batimento") diz que o efeito/intervalo
   morreu naquela aba. */
function watchdogAliveAgo(): string {
  try {
    const raw = window.sessionStorage.getItem("nf-watchdog-alive");
    if (!raw) return "sem batimento";
    const ms = Date.now() - Number(raw);
    if (!Number.isFinite(ms) || ms < 0) return "—";
    if (ms < 1000) return "agora mesmo";
    return `há ${Math.round(ms / 1000)}s`;
  } catch {
    return "—";
  }
}

export function NfDiagnostics() {
  const [visible, setVisible] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const asked = params.get("diag") === "1";
    let dismissed = false;
    try {
      dismissed = window.sessionStorage.getItem("nf-diag-hidden") === "1";
    } catch {
      /* ignore */
    }
    if (asked) {
      try {
        window.sessionStorage.removeItem("nf-diag-hidden");
      } catch {
        /* ignore */
      }
      setHidden(false);
      setVisible(true);
    } else if (!dismissed) {
      try {
        if (window.sessionStorage.getItem("nf-last-error")) setVisible(true);
      } catch {
        /* ignore */
      }
    }
    // Mostra sozinho quando o watchdog gravar um erro (o painel assina o
    // storage a cada 500ms — sem depender de clique para aparecer).
    const t = window.setInterval(() => {
      setTick((n) => n + 1);
      try {
        if (window.sessionStorage.getItem("nf-last-error")) setVisible(true);
      } catch {
        /* ignore */
      }
    }, 500);
    return () => window.clearInterval(t);
  }, []);

  if (!visible || hidden) return null;

  const lastError = (() => {
    try {
      const raw = window.sessionStorage.getItem("nf-last-error");
      if (!raw) return null;
      return JSON.parse(raw) as { message?: string; target?: string; url?: string; at?: string };
    } catch {
      return null;
    }
  })();
  const tap = readTap();
  const hydrated =
    (window as unknown as { __nfHydrated?: boolean }).__nfHydrated === true ? "sim" : "não";
  const counts = (() => {
    try {
      return JSON.parse(window.sessionStorage.getItem("nf-event-counts") ?? "{}") as {
        pointerdown?: number;
        click?: number;
        reactClick?: number;
      };
    } catch {
      return {};
    }
  })();

  const close = () => {
    try {
      window.sessionStorage.setItem("nf-diag-hidden", "1");
    } catch {
      /* ignore */
    }
    setHidden(true);
  };

  return (
    <div
      data-nf-diag
      className="fixed bottom-3 left-3 z-[200] w-[min(340px,calc(100vw-24px))] rounded-lg border border-red-500/60 bg-black/90 p-3 font-mono text-[11px] leading-relaxed text-white shadow-2xl"
    >
      <div className="mb-1 flex items-center justify-between">
        <strong className="text-[12px] text-red-400">Diagnóstico CinePlus</strong>
        <button
          type="button"
          onClick={close}
          className="rounded bg-white/10 px-2 py-0.5 text-white"
        >
          fechar
        </button>
      </div>
      <p>React hidratado (__nfHydrated): {hydrated}</p>
      <p>
        Toques nativos — pointerdown: {counts.pointerdown ?? 0} · click: {counts.click ?? 0} ·
        React onClick: {counts.reactClick ?? 0}
      </p>
      <p>
        Ouvintes: montagens {readStr("nf-watchdog-mounts")} · último batimento:{" "}
        {watchdogAliveAgo()}
      </p>
      <p>
        Reloads — chunk p/ URL: {readStr("nf-chunk-reload-count:" + window.location.pathname + window.location.search)}{" "}
        · controles mortos total: {readStr("nf-dead-controls-total")} · hidratação total:{" "}
        {readStr("nf-hydration-reload-total")}
      </p>
      <p>Modo TV: {document.documentElement.classList.contains("tv-mode") ? "ligado" : "desligado"} · largura: {window.innerWidth}px · aba: {document.visibilityState}</p>
      {tap && (
        <p>
          Último toque ({tap.type} {tap.at}): {tap.target} em ({tap.x},{tap.y}) — sob o ponto:{" "}
          {tap.under}
        </p>
      )}
      {lastError ? (
        <p className="mt-1 break-words text-red-300">
          Último erro: {lastError.message} — alvo: {lastError.target} — {lastError.at}
        </p>
      ) : (
        <p className="mt-1 text-white/60">Nenhum erro gravado em nf-last-error.</p>
      )}
      <p className="mt-1 text-white/40">tick {tick} — atualiza a cada 500ms</p>
    </div>
  );
}
