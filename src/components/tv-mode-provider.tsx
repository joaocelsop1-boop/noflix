"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import {
  isTvUserAgent,
  readTvFlag,
  TV_FOCUS_TITLE_EVENT,
  TvModeContext,
  writeStoredMode,
  TV_MODE_STORAGE_KEY,
  type TvFocusTitleDetail,
  type TvMode,
} from "@/lib/tv-mode";
import { tvHistoryInstall } from "@/lib/tv-history";

/**
 * tudoTV2 (motor do modo TV): provider + navegação espacial + foco que
 * nunca se perde + Enter que sempre ativa + Voltar por histórico.
 *
 * - Calcula o modo no mount (?tv=1/0 vence e persiste; depois a
 *   preferência do localStorage; senão o user-agent) e aplica/remove a
 *   classe `tv-mode` em <html>. Fora do modo TV, nada aqui faz efeito:
 *   sem classe, sem listener, sem histórico.
 * - `TvSpatialNav` não renderiza nada: só instala os listeners enquanto
 *   o modo TV está ativo.
 *
 * Contratos com os outros builders (atributos data-*):
 * - `data-tv-scope`: região que prende a navegação (modal de detalhe /
 *   player / sheet). Havendo mais de um, vale o ÚLTIMO na ordem do
 *   documento. Abrir um escopo move o foco para dentro dele; fechar
 *   restaura o foco no elemento que o abriu.
 * - `data-tv-player`: presente no DOM = o player é dono das setas E do
 *   Enter (±10s/volume/play-pause no native-player). A navegação
 *   espacial NÃO intercepta.
 * - `data-tv-player-overlay`: sheet/menu aberto por cima do player — o
 *   native-player devolve as teclas para a navegação espacial.
 * - `data-tv-card`: cartão do catálogo — o CSS do modo TV dá o zoom de
 *   foco nele; ao pousar o foco, dispara `tv:focus-title` com os dados
 *   dos atributos data-* do cartão (o herói do visual ouve o evento).
 * - `data-tv-primary`: alvo do foco inicial quando o modo TV ativa e
 *   nada está focado (ex.: botão "Assistir Agora" / primeiro card).
 * - `data-tv-no-focus`: opt-out — o elemento (e os filhos) nunca entra
 *   nos candidatos do modo TV (ex.: indicador sem ação visível).
 * - `data-tv-preview`: prévia do cartão (o blur do cartão não a fecha).
 */

const CANDIDATE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])';

type Rect = { left: number; top: number; right: number; bottom: number; cx: number; cy: number };

function rectOf(el: Element): Rect | null {
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return null;
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
}

/**
 * O foco NUNCA pode parar num elemento sem ação visível (foi o Enter
 * que "não fez nada" no teste ao vivo). Excluídos dos candidatos:
 * - sliders (`input[type=range]` do volume e `div[role=slider]` da
 *   busca): o Enter não faz nada neles — as setas já são nativas ali e
 *   o volume/avanço vive nas teclas ↑/↓ e ←/→ com o vídeo focado;
 * - `[data-tv-no-focus]`: opt-out explícito de outros builders;
 * - dentro de ancestral com opacidade COMPUTADA 0 (classe `.opacity-0`
 *   ou inline — o chrome do player some com opacity quando esconde; os
 *   botões continuam no DOM com retângulo, mas não são visíveis nem
 *   acionáveis; o `focus-within:opacity-100` do chrome os revela de
 *   novo quando o foco já está neles, então só a ENTRADA por setas é
 *   bloqueada). tudoTV4: a checagem é COMPUTADA, não por classe — o
 *   link "Explorar tudo" nasce com `.opacity-0` mas o CSS do modo TV
 *   força opacity 1 nele, então ele passa e vira candidato;
 * - dentro de `#nf-boot` (splash), `aria-hidden`, `[inert]` ou com
 *   `visibility: hidden` / `display: none`.
 * As "bolinhas" do herói NÃO estão aqui: são botões reais (HeroThumb no
 * panel-home, botões no billboard) com onClick que troca o slide — têm
 * ação. O único caso sem efeito visível é clicar na miniatura do slide
 * já ativo (nada muda porque já se está nele).
 */
function isActionableCandidate(el: Element, ignoreAncestorOpacity = false): boolean {
  if (el.matches('input[type="range"], [role="slider"]')) return false;
  if (el.closest("[data-tv-no-focus]")) return false;
  if (el.closest("#nf-boot")) return false;
  if (el.closest('[aria-hidden="true"]')) return false;
  if (el.closest("[inert]")) return false;
  // tudoTV4: ancestral com opacidade 0 COMPUTADA (classe ou inline —
  // ex. animação de entrada do framer-motion e o chrome do player).
  // Antes era só `el.closest(".opacity-0")`, o que excluía o link
  // "Explorar tudo" mesmo com o CSS da TV forçando opacity 1 nele.
  // `ignoreAncestorOpacity` é só para o [data-tv-primary] (fix 6).
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const ps = getComputedStyle(p);
    if ((!ignoreAncestorOpacity && ps.opacity === "0") || ps.visibility === "hidden") return false;
  }
  if ((el as HTMLElement).offsetParent === null && getComputedStyle(el).position !== "fixed") return false;
  const style = getComputedStyle(el);
  if (style.visibility === "hidden" || style.display === "none" || style.opacity === "0") return false;
  return rectOf(el) !== null;
}

/**
 * tudoTV4 (fix 6): o [data-tv-primary] vale mesmo dentro do chrome
 * auto-escondido do player (play/pause) — ignora SÓ a regra do ancestral
 * com opacity 0; o resto (visibilidade, display, opacidade do próprio
 * elemento, retângulo) continua valendo. Seguro porque o container do
 * chrome já tem `focus-within:opacity-100`: focar o botão revela o chrome.
 */
function isPrimaryFocusable(el: Element): boolean {
  if ((el as HTMLButtonElement).disabled) return false;
  return isActionableCandidate(el, true);
}

function collectCandidates(scope: Element | Document): Element[] {
  const scopeRoot = scope === document ? document : scope;
  const nodes = Array.from(scopeRoot.querySelectorAll(CANDIDATE_SELECTOR));
  return nodes.filter((el) => isActionableCandidate(el));
}

/** Último [data-tv-scope] no documento (modal / sheet / detalhe) ou o documento. */
function currentScope(): Element | Document {
  const scopes = Array.from(document.querySelectorAll("[data-tv-scope]"));
  return scopes.length > 0 ? scopes[scopes.length - 1] : document;
}

function isStillFocusable(el: HTMLElement): boolean {
  if (!el.isConnected) return false;
  if ((el as HTMLButtonElement).disabled) return false;
  if (!isActionableCandidate(el)) return false;
  return true;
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

function readCardDetail(card: Element): TvFocusTitleDetail {
  const d = (card as HTMLElement).dataset;
  /* tudoTV4: o cartão escreve os atributos com o prefixo `data-tv-*`
     (dataset.tvTitle, tvSynopsis, tvRating, tvYear, tvDuration,
     tvBackdrop, tvKind, tvKey) — o leitor lia as chaves SEM o prefixo,
     então o payload chegava vazio e o herói focado descartava. Não há
     `data-tv-panel-key` no cartão: panelKey não é lido (nunca inventar
     o atributo). */
  const rating = d.tvRating !== undefined && d.tvRating !== "" ? Number(d.tvRating) : undefined;
  const year = d.tvYear !== undefined && d.tvYear !== "" ? Number(d.tvYear) : undefined;
  return {
    key: d.tvKey || undefined,
    title: d.tvTitle || undefined,
    synopsis: d.tvSynopsis || undefined,
    rating: rating !== undefined && Number.isFinite(rating) ? rating : undefined,
    year: year !== undefined && Number.isFinite(year) ? year : undefined,
    duration: d.tvDuration || undefined,
    backdrop: d.tvBackdrop || undefined,
    kind: d.tvKind || undefined,
  };
}

function TvSpatialNav({ enabled }: { enabled: boolean }) {
  const pathname = usePathname();
  /** Último elemento focado que ainda existe — para onde o foco volta. */
  const lastKnownRef = useRef<HTMLElement | null>(null);
  /** Escopos conhecidos → elemento que estava focado quando cada um abriu. */
  const knownScopesRef = useRef(new Set<Element>());
  const openerByScopeRef = useRef(new Map<Element, Element | null>());
  /** Último cartão que emitiu `tv:focus-title` (não repete o evento). */
  const lastCardRef = useRef<Element | null>(null);

  const emitFocusTitle = useCallback((el: Element) => {
    const card = el.closest("[data-tv-card]");
    if (!card || lastCardRef.current === card) return;
    lastCardRef.current = card;
    window.dispatchEvent(
      new CustomEvent<TvFocusTitleDetail>(TV_FOCUS_TITLE_EVENT, { detail: readCardDetail(card) }),
    );
  }, []);

  const focusElement = useCallback(
    (el: HTMLElement | null | undefined): boolean => {
      if (!el) return false;
      el.focus({ preventScroll: true });
      el.scrollIntoView({ block: "nearest", inline: "nearest" });
      lastKnownRef.current = el;
      emitFocusTitle(el);
      return true;
    },
    [emitFocusTitle],
  );

  /**
   * Foco que nunca se perde: se o foco está num alvo válido, fica;
   * se caiu no body / sumiu (elemento desmontado, fileira recarregada),
   * volta para o último conhecido, para o [data-tv-primary] do escopo
   * atual ou para o 1º candidato visível. Nunca cai em elemento
   * invisível, desabilitado ou dentro de #nf-boot.
   */
  const ensureFocus = useCallback(() => {
    const active = document.activeElement as HTMLElement | null;
    if (active && active !== document.body && isStillFocusable(active)) {
      lastKnownRef.current = active;
      return;
    }
    const last = lastKnownRef.current;
    if (last && last.isConnected && isStillFocusable(last)) {
      focusElement(last);
      return;
    }
    const scope = currentScope();
    const primary =
      scope === document
        ? (document.querySelector("[data-tv-primary]") as HTMLElement | null)
        : (scope.querySelector("[data-tv-primary]") as HTMLElement | null);
    /* tudoTV4 (fix 6): o primary vale mesmo dentro do chrome
       auto-escondido (isPrimaryFocusable ignora só o ancestral opacity 0). */
    if (primary && isPrimaryFocusable(primary)) {
      focusElement(primary);
      return;
    }
    const first = collectCandidates(scope)[0] as HTMLElement | undefined;
    if (first) focusElement(first);
  }, [focusElement]);

  // Foco inicial em TODA tela (login, home, busca, detalhe, player,
  // sheets): no mount do modo TV e a cada troca de rota, com um pequeno
  // atraso pós-hidratação / pós-chegada das fileiras. Nunca rouba o
  // foco de um input (o ensureFocus só age com o foco no body/perdido).
  useEffect(() => {
    if (!enabled) return;
    const t1 = window.setTimeout(ensureFocus, 120);
    const t2 = window.setTimeout(ensureFocus, 450);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [enabled, pathname, ensureFocus]);

  // Observa o DOM: fileiras chegando (carregamento assíncrono), modal/
  // sheet abrindo e fechando. Ao abrir um escopo, o foco vai para
  // dentro dele ([data-tv-primary] ou 1º candidato); ao fechar,
  // RESTAURA o foco no elemento que o abriu (guardado na abertura) ou
  // no 1º candidato. Se o foco estiver perdido, refoca.
  useEffect(() => {
    if (!enabled) return;
    let timer: number | null = null;
    const onMutations = () => {
      if (timer !== null) return;
      timer = window.setTimeout(() => {
        timer = null;
        const scopesNow = new Set(Array.from(document.querySelectorAll("[data-tv-scope]")));
        for (const scope of scopesNow) {
          if (knownScopesRef.current.has(scope)) continue;
          knownScopesRef.current.add(scope);
          const opener = document.activeElement as Element | null;
          openerByScopeRef.current.set(
            scope,
            opener && !scope.contains(opener) ? opener : null,
          );
          const primary = scope.querySelector("[data-tv-primary]") as HTMLElement | null;
          const target =
            primary && isPrimaryFocusable(primary)
              ? primary
              : (collectCandidates(scope)[0] as HTMLElement | undefined);
          if (target) focusElement(target);
        }
        for (const scope of Array.from(knownScopesRef.current)) {
          if (scopesNow.has(scope)) continue;
          knownScopesRef.current.delete(scope);
          const opener = openerByScopeRef.current.get(scope);
          openerByScopeRef.current.delete(scope);
          const active = document.activeElement as HTMLElement | null;
          if (!active || active === document.body || !active.isConnected || scope.contains(active)) {
            const openerEl = opener as HTMLElement | null;
            if (openerEl && openerEl.isConnected && isStillFocusable(openerEl)) {
              focusElement(openerEl);
            } else {
              ensureFocus();
            }
          }
        }
        ensureFocus();
      }, 120);
    };
    const observer = new MutationObserver(onMutations);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      if (timer !== null) window.clearTimeout(timer);
      knownScopesRef.current.clear();
      openerByScopeRef.current.clear();
    };
  }, [enabled, ensureFocus, focusElement]);

  // focusin: atualiza o último conhecido e emite o evento do cartão.
  // focusout para o vazio (elemento desmontado): refoca com atraso.
  useEffect(() => {
    if (!enabled) return;
    const onFocusIn = (event: FocusEvent) => {
      const el = event.target as HTMLElement | null;
      if (!el || el === document.body) return;
      if (isStillFocusable(el)) lastKnownRef.current = el;
      emitFocusTitle(el);
    };
    const onFocusOut = (event: FocusEvent) => {
      if (event.relatedTarget) return;
      window.setTimeout(ensureFocus, 120);
    };
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    return () => {
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
    };
  }, [enabled, emitFocusTitle, ensureFocus]);

  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      // Evento já tratado por outro handler.
      if (event.defaultPrevented) return;
      if (event.isComposing) return;
      const target = event.target as HTMLElement | null;
      // Digitando: as teclas pertencem ao campo.
      const isTyping =
        !!target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if (isTyping) return;

      // OK / ENTER (o DPAD_CENTER do controle chega como Enter): ativa o
      // elemento focado em TODAS as telas — principalmente "Assistir
      // Agora" e episódios. O player é dono do Enter (play/pause) e o
      // native-player resolve lá; aqui nunca se duplica.
      if (event.key === "Enter") {
        // Player tocando sem overlay: o Enter é play/pause (native-player).
        if (document.querySelector("[data-tv-player]")) return;
        const active = document.activeElement as HTMLElement | null;
        // Sliders (volume/busca): o Enter não é deles — o native-player decide.
        if (active && active.matches('input[type="range"], [role="slider"]')) return;
        // Foco no body/perdido: o Enter foca o primeiro candidato em vez
        // de não fazer nada.
        if (!active || active === document.body) {
          event.preventDefault();
          ensureFocus();
          return;
        }
        // Botão/link/input nativo: a ativação nativa já acontece sozinha
        // no Enter — NÃO sintetize (dispararia duas vezes).
        if (active.matches("button, a, input, select, textarea")) return;
        // Div focável (ex.: [data-tv-card] em div): o Enter nativo não
        // faz nada nela — sintetiza o clique.
        event.preventDefault();
        active.click();
        return;
      }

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
      // Só setas e Enter; Escape não é tratado aqui (modal fecha
      // sozinho; o player é dono do Escape; na home não há volta).
      if (!dir) return;
      // Player aberto: ele é dono das setas (±10s/volume) — nunca duplique.
      if (document.querySelector("[data-tv-player]")) return;

      // Escopo: último [data-tv-scope] no documento (modal / sheet / detalhe).
      const scope = currentScope();
      const candidates = collectCandidates(scope);
      if (candidates.length === 0) return;

      const active = document.activeElement as HTMLElement | null;
      // Sem foco atual: foca o primeiro candidato.
      if (!active || active === document.body || !isStillFocusable(active)) {
        const first = candidates[0] as HTMLElement;
        event.preventDefault();
        focusElement(first);
        return;
      }
      const current = rectOf(active);
      if (!current) return;
      const next = pickNext(current, candidates, dir);
      if (!next) return;
      event.preventDefault();
      focusElement(next as HTMLElement);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [enabled, ensureFocus, focusElement]);

  return null;
}

export function TvModeProvider({ children }: { children: ReactNode }) {
  const [mode, setModeState] = useState<TvMode>("auto");
  const [enabled, setEnabled] = useState(false);
  const enabledRef = useRef(false);
  enabledRef.current = enabled;

  // Mount: flag de URL vence e persiste; depois a preferência do
  // localStorage; sem ela, a detecção por user-agent.
  useEffect(() => {
    const flag = readTvFlag();
    if (flag === "on" || flag === "off") {
      writeStoredMode(flag);
      setModeState(flag);
      setEnabled(flag === "on");
      return;
    }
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

  // Pilha de Voltar do modo TV: instala com o modo ativo (a guarda já
  // nasce armada) e desinstala ao desligar. Fora do modo TV, o Voltar
  // segue o comportamento antigo (guarda do player do tudo54).
  useEffect(() => {
    if (!enabled) return;
    const uninstall = tvHistoryInstall(() => enabledRef.current);
    return uninstall;
  }, [enabled]);

  const value = useMemo(() => ({ enabled, mode, setMode }), [enabled, mode, setMode]);

  return (
    <TvModeContext.Provider value={value}>
      <TvSpatialNav enabled={enabled} />
      {children}
    </TvModeContext.Provider>
  );
}
