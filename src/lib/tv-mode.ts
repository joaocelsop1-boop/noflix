"use client";

import { createContext, useContext } from "react";

/**
 * tudoTV (núcleo do modo TV): detecção + preferência + contexto.
 *
 * O modo TV só muda o app quando está ATIVO: fora dele, celular/desktop
 * não mudam em nada — o provider só aplica a classe `tv-mode` no
 * <html> quando enabled, e o CSS/foco espacial vivem atrás dela.
 * Tudo aqui é client-side: nada roda no servidor (guards `typeof window`).
 */

/** Chave do localStorage que guarda a preferência manual do usuário. */
export const TV_MODE_STORAGE_KEY = "nf_tv_mode";

export type TvMode = "auto" | "on" | "off";

/**
 * Detecta TVs pelo user-agent. Padrões (ordem de checagem):
 * - Fire TV: `AFT` (ex.: `AFTMM`, `AFTKA`, `AFTSS` — sempre junto de
 *   `Android`/`Silk`, por isso o token curto `AFT` é o sinal).
 * - Android TV / Google TV: `Android TV`, `GoogleTV`, `Google TV`,
 *   `AndroidTV`.
 * - Samsung Tizen: `Tizen`, `Smart-TV` / `SmartTV` com `Samsung`,
 *   `Maple` (player Samsung antigo).
 * - LG webOS: `Web0S`, `WebOS`, `NetCast` (webOS antigo).
 * - Genérico: `SmartTV`, `Smart-TV`, `HbbTV`, `Viera` (Panasonic),
 *   `NetCast`, `Opera TV`, ` TV` (token ` TV` com espaço à esquerda,
 *   ex.: `...; TV ...` — evita casar "TV" dentro de outra palavra).
 * Navegador desktop/mobile comum (Chrome, Safari, Firefox) não casa
 * nenhum desses padrões.
 */
export function isTvUserAgent(ua: string): boolean {
  if (!ua) return false;
  // Fire TV: tokens AFT* (AFTMM, AFTKA, AFTSS, AFTB...).
  if (/\bAFT[A-Z]{0,3}\b/i.test(ua)) return true;
  // Android TV / Google TV.
  if (/Android\s?TV/i.test(ua)) return true;
  if (/GoogleTV/i.test(ua)) return true;
  if (/Google\sTV/i.test(ua)) return true;
  // Samsung Tizen / Maple.
  if (/Tizen/i.test(ua)) return true;
  if (/Maple/i.test(ua)) return true;
  if (/Smart-TV/i.test(ua)) return true;
  if (/Samsung/i.test(ua) && /SmartTV/i.test(ua)) return true;
  // LG webOS / NetCast.
  if (/Web0S/i.test(ua)) return true;
  if (/WebOS/i.test(ua)) return true;
  if (/NetCast/i.test(ua)) return true;
  // Genéricos de TV.
  if (/SmartTV/i.test(ua)) return true;
  if (/HbbTV/i.test(ua)) return true;
  if (/Viera/i.test(ua)) return true;
  if (/Opera TV/i.test(ua)) return true;
  if (/ TV[;)]/i.test(ua)) return true;
  return false;
}

function readStoredMode(): TvMode {
  if (typeof window === "undefined") return "auto";
  try {
    const raw = window.localStorage.getItem(TV_MODE_STORAGE_KEY);
    if (raw === "on" || raw === "off" || raw === "auto") return raw;
  } catch {
    /* storage indisponível — cai para auto */
  }
  return "auto";
}

export function writeStoredMode(mode: TvMode): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(TV_MODE_STORAGE_KEY, mode);
  } catch {
    /* storage indisponível — a preferência só vale na sessão */
  }
}

/**
 * Resolve o modo efetivo: o override manual do localStorage vence;
 * sem override ("auto" ou ausente), vale a detecção por user-agent.
 * No servidor (sem window) devolve "auto" — o provider recalcula no
 * mount do cliente, sem piscar conteúdo.
 */
export function resolveTvMode(ua?: string): TvMode {
  const stored = readStoredMode();
  if (stored === "on" || stored === "off") return stored;
  if (typeof window === "undefined") return "auto";
  const agent = ua ?? window.navigator?.userAgent ?? "";
  return isTvUserAgent(agent) ? "on" : "auto";
}

/** `true` quando o modo TV está efetivamente ativo (modo resolvido "on"). */
export function isTvModeEnabled(mode: TvMode, ua?: string): boolean {
  if (mode === "on") return true;
  if (mode === "off") return false;
  return resolveTvMode(ua) === "on";
}

export type TvModeContextValue = {
  /** Modo TV efetivamente ativo (classe `tv-mode` aplicada). */
  enabled: boolean;
  /** Preferência bruta: "auto" | "on" | "off". */
  mode: TvMode;
  /** Grava a preferência (persiste em localStorage) e aplica na hora. */
  setMode: (mode: TvMode) => void;
};

export const TvModeContext = createContext<TvModeContextValue | null>(null);

/** Hook do modo TV — usar dentro de `<TvModeProvider>`. */
export function useTvMode(): TvModeContextValue {
  const ctx = useContext(TvModeContext);
  if (!ctx) throw new Error("useTvMode must be used inside <TvModeProvider>");
  return ctx;
}
