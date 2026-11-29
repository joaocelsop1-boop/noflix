"use client";

import { createContext, useContext } from "react";

/**
 * tudoTV2 (núcleo do modo TV): detecção + flag de URL + preferência + contexto.
 *
 * O modo TV só muda o app quando está ATIVO: fora dele, celular/desktop
 * não mudam em nada — o provider só aplica a classe `tv-mode` no
 * <html> quando enabled, e o CSS/foco espacial vivem atrás dela.
 * Tudo aqui é client-side: nada roda no servidor (guards `typeof window`).
 *
 * Precedência de ativação (maior → menor):
 *   1. flag de URL `?tv=1` / `?tv=0` (explícita por visita; persiste no
 *      localStorage, então vale nas próximas visitas até ser trocada);
 *   2. preferência manual em localStorage (`nf_tv_mode` = "on" | "off");
 *   3. detecção automática por user-agent (sem preferência gravada).
 */

/** Chave do localStorage que guarda a preferência manual do usuário. */
export const TV_MODE_STORAGE_KEY = "nf_tv_mode";

/** Nome do evento disparado quando o foco pousa num cartão do catálogo. */
export const TV_FOCUS_TITLE_EVENT = "tv:focus-title";

/** Dados do título focado — lidos dos atributos data-* do cartão. */
export type TvFocusTitleDetail = {
  key?: string;
  title?: string;
  synopsis?: string;
  rating?: number;
  year?: number;
  duration?: string;
  backdrop?: string;
  kind?: string;
  panelKey?: string;
};

export type TvMode = "auto" | "on" | "off";

/**
 * Detecção de TVs pelo user-agent — implementação em ./tv-ua (sem
 * "use client", para o layout do servidor importar a mesma lista).
 * O import local mantém o uso interno (resolveTvMode); o export mantém
 * os importadores atuais (tv-mode-provider) funcionando sem mudar nada.
 */
import { isTvUserAgent } from "./tv-ua";

export { isTvUserAgent };

/**
 * Flag de URL `?tv=1` / `?tv=0`: força o modo TV (ou desliga) e persiste
 * a escolha em localStorage, para qualquer navegador de TV cair no modo
 * TV com o link — mesmo quando o UA não é detectado. Aceita `1`/`true`/
 * `on` e `0`/`false`/`off`; qualquer outro valor é ignorado (null).
 * `search` é `window.location.search` por padrão (ex.: "?tv=1&x=2").
 */
export function readTvFlag(search?: string): "on" | "off" | null {
  let raw: string | null = null;
  try {
    const query =
      search ?? (typeof window !== "undefined" ? window.location.search : "");
    raw = new URLSearchParams(query).get("tv");
  } catch {
    return null;
  }
  if (raw === null) return null;
  const value = raw.trim().toLowerCase();
  if (value === "1" || value === "true" || value === "on") return "on";
  if (value === "0" || value === "false" || value === "off") return "off";
  return null;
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
 * Resolve o modo efetivo: a flag de URL vence; depois o override manual
 * do localStorage; sem override ("auto" ou ausente), vale a detecção por
 * user-agent. No servidor (sem window) devolve "auto" — o provider
 * recalcula no mount do cliente, sem piscar conteúdo.
 */
export function resolveTvMode(ua?: string): TvMode {
  const flag = readTvFlag();
  if (flag === "on" || flag === "off") return flag;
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

/**
 * `true` quando o modo TV está ativo — sem lançar erro fora do provider
 * (componentes que podem renderizar sem ele, como o Player, usam este).
 */
export function useTvModeEnabled(): boolean {
  const ctx = useContext(TvModeContext);
  return ctx?.enabled ?? false;
}
