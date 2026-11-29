"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  isTvUserAgent,
  TvModeContext,
  writeStoredMode,
  TV_MODE_STORAGE_KEY,
  type TvMode,
} from "@/lib/tv-mode";

/**
 * tudoTV (núcleo do modo TV): provider + navegação espacial por setas.
 *
 * - Calcula o modo no mount (override do localStorage vence; senão UA)
 *   e aplica/remove a classe `tv-mode` em <html>. Fora do modo TV,
 *   nada aqui faz efeito: sem classe, sem listener de setas.
 * - `TvSpatialNav` não renderiza nada: só instala o listener de setas
 *   enquanto o modo TV está ativo.
 *
 * Contratos com os outros builders (atributos data-*):
 * - `data-tv-scope`: região que prende a navegação (modal de detalhe /
 *   player). Havendo mais de um, vale o ÚLTIMO na ordem do documento.
 * - `data-tv-player`: presente no DOM = o player é dono das setas
 *   (±10s/volume no native-player). A navegação espacial NÃO intercepta.
 * - `data-tv-card`: cartão do catálogo — o CSS do modo TV dá o zoom de
 *   foco (scale 1.08) nele.
 * - `data-tv-primary`: alvo do foco inicial quando o modo TV ativa e
 *   nada está focado (ex.: botão "Assistir Agora" / primeiro card).
 */

const CANDIDATE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])';

type Rect = { left: number; top: number; right: number; bottom: number; cx: number; cy: number };

function rectOf(el: Element): Rect | null {
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return null;
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
}

function collectCandidates(scope: Element | Document): Element[] {
  const scopeRoot = scope === document ? document : scope;
  const nodes = Array.from(scopeRoot.querySelectorAll(CANDIDATE_SELECTOR));
  return nodes.filter((el) => {
    if (el.closest("#nf-boot")) return false;
    if (el.closest('[aria-hidden="true"]')) return false;
    if (el.closest("[inert]")) return false;
    if ((el as HTMLElement).offsetParent === null && getComputedStyle(el).position !== "fixed") return false;
    const style = getComputedStyle(el);
    if (style.visibility === "hidden" || style.display === "none") return false;
    return rectOf(el) !== null;
  });
}

function pickNext(current: Rect, candidates: Element[], dir: "left" | "right" | "up" | "down"): Element | null {
  let best: Element | null = null;
  let bestScore = Infinity;
  for (const el of candidates) {
    const r = rectOf(el);
    if (!r) continue;
    // O elemento atual não compete consigo mesmo.
    if (Math.abs(r.cx - current.cx) < 1 && Math.abs(r.cy - current.cy) < 1) continue;
    let primary = 0;
    let secondary = 0;
    if (dir === "left") {
      if (!(r.cx < current.left - 4)) continue;
      primary = current.left - r.cx;
      secondary = Math.abs(r.cy - current.cy);
    } else if (dir === "right") {
      if (!(r.cx > current.right + 4)) continue;
      primary = r.cx - current.right;
      secondary = Math.abs(r.cy - current.cy);
    } else if (dir === "up") {
      if (!(r.cy < current.top - 4)) continue;
      primary = current.top - r.cy;
      secondary = Math.abs(r.cx - current.cx);
    } else {
      if (!(r.cy > current.bottom + 4)) continue;
      primary = r.cy - current.bottom;
      secondary = Math.abs(r.cx - current.cx);
    }
    const score = primary + 2.5 * secondary;
    if (score < bestScore) {
      bestScore = score;
      best = el;
    }
  }
  return best;
}

function TvSpatialNav({ enabled }: { enabled: boolean }) {
  const didInitialFocus = useRef(false);

  // Foco inicial: uma vez por carregamento, quando o modo TV ativa e
  // nada está focado (body/nulo) — [data-tv-primary] ou 1º candidato.
  // Nunca rouba o foco de um input; pequeno atraso pós-hidratação.
  useEffect(() => {
    if (!enabled || didInitialFocus.current) return;
    const t = window.setTimeout(() => {
      didInitialFocus.current = true;
      const active = document.activeElement as HTMLElement | null;
      if (active && active !== document.body) return;
      const target =
        (document.querySelector("[data-tv-primary]") as HTMLElement | null) ??
        (collectCandidates(document)[0] as HTMLElement | undefined);
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }, 350);
    return () => window.clearTimeout(t);
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const dir =
        event.key === "ArrowLeft"
          ? "left"
          : event.key === "ArrowRight"
            ? "right"
            : event.key === "ArrowUp"
              ? "up"
              : event.key === "ArrowDown"
                ? "down"
                : null;
      // Só setas; Enter/Espaço ficam com o comportamento nativo (ativam
      // botão/link focado) e Escape não é tratado aqui (modal fecha
      // sozinho; o player é dono do Escape; na home não há volta).
      if (!dir) return;
      // Evento já tratado por outro handler.
      if (event.defaultPrevented) return;
      if (event.isComposing) return;
      const target = event.target as HTMLElement | null;
      // Digitando: as setas pertencem ao campo.
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) return;
      // Player aberto: ele é dono das setas (±10s/volume) — nunca duplique.
      if (document.querySelector("[data-tv-player]")) return;

      // Escopo: último [data-tv-scope] no documento (modal / player).
      const scopes = Array.from(document.querySelectorAll("[data-tv-scope]"));
      const scope = scopes.length > 0 ? scopes[scopes.length - 1] : document;
      const candidates = collectCandidates(scope);
      if (candidates.length === 0) return;

      const active = document.activeElement as HTMLElement | null;
      // Sem foco atual: foca o primeiro candidato da direção.
      if (!active || active === document.body) {
        const first = candidates[0] as HTMLElement;
        event.preventDefault();
        first.focus({ preventScroll: true });
        first.scrollIntoView({ block: "nearest", inline: "nearest" });
        return;
      }
      const current = rectOf(active);
      if (!current) return;
      const next = pickNext(current, candidates, dir);
      if (!next) return;
      event.preventDefault();
      (next as HTMLElement).focus({ preventScroll: true });
      (next as HTMLElement).scrollIntoView({ block: "nearest", inline: "nearest" });
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [enabled]);

  return null;
}

export function TvModeProvider({ children }: { children: ReactNode }) {
  const [mode, setModeState] = useState<TvMode>("auto");
  const [enabled, setEnabled] = useState(false);

  // Mount: lê a preferência e resolve (override vence; senão UA).
  useEffect(() => {
    let stored: TvMode = "auto";
    try {
      const raw = window.localStorage.getItem(TV_MODE_STORAGE_KEY);
      if (raw === "on" || raw === "off" || raw === "auto") stored = raw;
    } catch {
      /* storage indisponível — auto */
    }
    setModeState(stored);
    setEnabled(stored === "on" || (stored === "auto" && isTvUserAgent(window.navigator?.userAgent ?? "")));
  }, []);

  const setMode = useCallback((next: TvMode) => {
    writeStoredMode(next);
    setModeState(next);
    setEnabled(next === "on" || (next === "auto" && isTvUserAgent(window.navigator?.userAgent ?? "")));
  }, []);

  // Aplica/remove a classe `tv-mode` em <html> — é ela que liga o CSS
  // 10-foot e o foco espacial; fora do modo, a classe some e nada muda.
  useEffect(() => {
    document.documentElement.classList.toggle("tv-mode", enabled);
    return () => {
      document.documentElement.classList.remove("tv-mode");
    };
  }, [enabled]);

  const value = useMemo(() => ({ enabled, mode, setMode }), [enabled, mode, setMode]);

  return (
    <TvModeContext.Provider value={value}>
      <TvSpatialNav enabled={enabled} />
      {children}
    </TvModeContext.Provider>
  );
}
