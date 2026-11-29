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
 * Detecta TVs pelo user-agent.
 *
 * Tokens (ordem de checagem):
 * - Fire TV: `AFT` (ex.: `AFTMM`, `AFTKA`, `AFTSS` — sempre junto de
 *   `Android`/`Silk`, por isso o token curto `AFT` é o sinal).
 * - Android TV / Google TV: `Android TV`, `GoogleTV`, `Google TV`.
 * - TV boxes e TVs Android genéricas (tudoTV2 — o UA delas traz o
 *   MODELO, não "Android TV"): `ADT-` (ADT-3, ADT-1, ADT-2), `BRAVIA`
 *   (Sony), `SHIELD` (Nvidia Shield TV), `MiBOX` / `Mi Box` (Xiaomi),
 *   `TV Box` genérico, `H96`, `X96`, `Tanix` (boxes Amlogic), `Smart TV`
 *   com espaço, `googletv` minúsculo (casa no /GoogleTV/i).
 * - Samsung Tizen: `Tizen`, `Smart-TV` / `SmartTV` com `Samsung`,
 *   `Maple` (player Samsung antigo).
 * - LG webOS: `Web0S`, `WebOS`, `NetCast` (webOS antigo).
 * - Genérico: `SmartTV`, `HbbTV`, `Viera` (Panasonic), `Opera TV`,
 *   ` TV` (token ` TV` com espaço à esquerda, ex.: `...; TV ...` —
 *   evita casar "TV" dentro de outra palavra; casa Apple TV também).
 *
 * Exemplos reais (todos casam — verificado em Node, 2026-11-29):
 * - Fire TV Stick 4K: `...; AFTMM Build/PS7225; wv) ...` → AFTMM
 * - Sony Bravia: `...; BRAVIA 4K GB Build/...` → BRAVIA
 * - Nvidia Shield: `...; SHIELD Android TV Build/...` → SHIELD
 * - Xiaomi Mi Box: `...; MiBOX Build/PI; wv) ...` → MiBOX
 * - Xiaomi Mi Box S: `...; Mi Box S Build/PI; wv) ...` → "Mi Box"
 * - ADT-3: `...; ADT-3 Build/SC; wv) ...` → ADT-
 * - H96 Max: `...; H96 Max Build/...` → H96
 * - X96 Max+: `...; X96 Max+ Build/...` → X96
 * - Tanix TX3: `...; Tanix TX3 Build/...` → Tanix
 * - Box genérica: `...; TV Box Build/...` → "TV Box"
 * - Chromecast com Google TV: `...; Chromecast with Google TV) ...` → "Google TV"
 * - Samsung Tizen: `(SMART-TV; Linux; Tizen 6.0) ...` → Tizen
 * - LG webOS: `(Web0S; Linux) ...` → Web0S
 * - Apple TV: `(Apple TV; U; CPU OS 9_0 ...) ...` → " TV;"
 *
 * NÃO casam (verificado): Chrome/Edge/Firefox/Safari no Windows e no
 * macOS, Chrome no Android (celular/tablet), Safari no iPhone/iPad —
 * nenhum traz esses tokens (um celular Android traz `Android 14`, nunca
 * `Android TV`; "Smart TV" e "TV Box" não existem em UA de PC/celular).
 */
export function isTvUserAgent(ua: string): boolean {
  if (!ua) return false;
  // Fire TV: tokens AFT* (AFTMM, AFTKA, AFTSS, AFTB...).
  if (/\bAFT[A-Z]{0,3}\b/i.test(ua)) return true;
  // Android TV / Google TV.
  if (/Android\s?TV/i.test(ua)) return true;
  if (/GoogleTV/i.test(ua)) return true;
  if (/Google\sTV/i.test(ua)) return true;
  // TV boxes e TVs Android genéricas — o UA traz o MODELO, não "Android TV".
  if (/ADT-/i.test(ua)) return true;
  if (/BRAVIA/i.test(ua)) return true;
  if (/SHIELD/i.test(ua)) return true;
  if (/MiBOX/i.test(ua)) return true;
  if (/Mi Box/i.test(ua)) return true;
  if (/TV\sBox/i.test(ua)) return true;
  if (/H96/i.test(ua)) return true;
  if (/X96/i.test(ua)) return true;
  if (/Tanix/i.test(ua)) return true;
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
  if (/Smart\sTV/i.test(ua)) return true;
  if (/HbbTV/i.test(ua)) return true;
  if (/Viera/i.test(ua)) return true;
  if (/Opera TV/i.test(ua)) return true;
  if (/ TV[;)]/i.test(ua)) return true;
  return false;
}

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
