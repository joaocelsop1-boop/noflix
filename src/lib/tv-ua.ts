/**
 * Detecção de TVs pelo user-agent — fonte ÚNICA da lista de tokens.
 *
 * Módulo SEM "use client": é puro (só recebe a string do UA), então o
 * layout do servidor (tudoTV3, para mostrar a abertura animada ao
 * cliente logado na TV) importa daqui direto, e o cliente importa via
 * o re-export em ./tv-mode. Uma só lista — sem duplicar e divergir.
 */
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
