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
import { tvHistoryEnsureGuard, tvHistoryInstall } from "@/lib/tv-history";

/**
 * tudoTV2 (motor do modo TV): provider + navegação espacial + foco que
 * nunca se perde + Enter que sempre ativa + Voltar por histórico.
 * tudoTV5: a navegação por setas nas fileiras deixou de ser geométrica
 * (o score primary + 2.5*secondary pulava casas) e passou a ser
 * DETERMINÍSTICA linha/coluna (ver `collectRows` / `rowNavResult`);
 * o pickNext geométrico continua só como fallback onde não há fileiras.
 * Candidatos dentro de `[data-tv-preview]` NUNCA são alvos das setas
 * (a prévia do cartão não é navegável — era o → que caía no botão
 * "Mais informações" dentro dela em vez do próximo cartão).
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
 * - `data-tv-row`: container de uma fileira (a <section> da fileira, com
 *   o cabeçalho + os cartões). tudoTV5: o motor de navegação é
 *   DETERMINÍSTICO linha/coluna sobre essas fileiras — ←/→ movem
 *   exatamente um cartão (±1) e param nas pontas; ↑/↓ trocam de fileira
 *   mantendo a coluna (clamp no tamanho da destino); ↑ da 1ª fileira vai
 *   para o [data-tv-primary] do herói; ↑ do herói vai para a navegação do
 *   topo ([data-tv-nav]); ↓ do topo volta pela memória de coluna. Sem
 *   fileiras no escopo (login, modal, etc.), vale o pickNext geométrico.
 * - `data-tv-explore`: link "Explorar tudo" da fileira — alvo no fim da
 *   fileira, depois do último cartão (e destino do ↑/↓ quando a coluna
 *   era o "Explorar tudo"). Pode viver no cabeçalho da <section> ou
 *   preceder a prateleira: o motor associa ao [data-tv-row] seguinte.
 * - `data-tv-nav`: lista de links da navegação do topo (Início, Séries,
 *   Filmes...); ←/→ andam um link por vez e param nas pontas.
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
  // tudoTV5: nada dentro da prévia do cartão ([data-tv-preview]) é alvo
  // das setas — os botões dela (Play / "Mais informações") só existem
  // para o mouse; no modo TV o → de um cartão ia parar neles em vez de
  // ir para o próximo cartão. Não depende só do marcador: o motor
  // exclui aqui, e o modelo linha/coluna nem os lista como células.
  return nodes.filter((el) => !el.closest("[data-tv-preview]") && isActionableCandidate(el));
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

type NavDir = "left" | "right" | "up" | "down";

function pickNext(current: Rect, candidates: Element[], dir: NavDir): Element | null {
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

/* ------------------------------------------------------------------ *
 * tudoTV5 — modelo DETERMINÍSTICO linha/coluna (estilo Netflix TV).
 *
 * O pickNext geométrico pulava casas: o score misturava distância na
 * direção com distância lateral, então ↓ de "Assistir Agora" caía no
 * 1º cartão da 1ª fileira e o ↓ seguinte no 1º da fileira abaixo
 * (pulando o 2º cartão da fileira atual), ↑ de um cartão ia parar em
 * "Filmes" no topo (pulando herói/Início/Séries) e → numa fileira caía
 * no botão "Mais informações" dentro da prévia do cartão. Aqui não há
 * geometria: a posição é (fileira, coluna) na ordem do DOM.
 *
 * - Uma fileira é um `[data-tv-row]` com ≥1 célula; as células são os
 *   `[data-tv-card]` em ordem do DOM + o `[data-tv-explore]` no fim.
 * - ←/→ movem exatamente ±1 dentro da fileira e PARAM nas pontas (sem
 *   enrolar, sem sair da fileira, sem cair em controle da prévia).
 * - ↑/↓ trocam de fileira mantendo a coluna (clamp no nº de cartões da
 *   destino; se a coluna era o "Explorar tudo", a destino usa o seu
 *   "Explorar tudo" se existir, senão o último cartão).
 * - ↑ da 1ª fileira → [data-tv-primary] do herói; ↓ dele → 1º cartão da
 *   1ª fileira (coluna 0); ↑ do herói → 1º link de [data-tv-nav]; ↓ do
 *   topo → posição lembrada da fileira (memória de coluna) ou o herói.
 * - Sem fileiras no escopo, o resultado é "fallback" e o pickNext
 *   geométrico de antes continua valendo (login, modal sem fileiras).
 * ------------------------------------------------------------------ */

type RowCell = { el: HTMLElement; explore: boolean };
type RowInfo = { rowEl: Element; cells: RowCell[] };
type RowPosition = { rowIndex: number; colIndex: number; explore: boolean };
/** Última posição numa fileira — para o ↓ do topo não perder o lugar. */
type RowMemory = { rowEl: Element; colIndex: number; explore: boolean };

type RowNavResult =
  | { kind: "target"; el: HTMLElement }
  | { kind: "stop" } // ponta da fileira / fim — não move, não cai no geométrico
  | { kind: "fallback" }; // sem resposta no modelo — tenta o geométrico

/**
 * Checagem leve para célula de fileira: igual à de candidato, MENOS o
 * retângulo e o offsetParent. As fileiras usam `content-visibility:
 * auto` (`.row-shell`): fora da tela o conteúdo ainda não tem caixa
 * (rect 0, offsetParent null) — exigir retângulo apagaria a fileira
 * seguinte da navegação e o ↓ pararia na última fileira visível. O
 * cartão existe no DOM e o foco/scroll nele força a renderização; só o
 * estilo computado vale aqui (display/visibilidade/opacidade).
 */
function isRowCell(el: Element): boolean {
  if (el.matches('input[type="range"], [role="slider"]')) return false;
  if (el.closest("[data-tv-no-focus]")) return false;
  if (el.closest("#nf-boot")) return false;
  if (el.closest('[aria-hidden="true"]')) return false;
  if (el.closest("[inert]")) return false;
  if (el.closest("[data-tv-preview]")) return false;
  if ((el as HTMLButtonElement).disabled) return false;
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const ps = getComputedStyle(p);
    if (ps.opacity === "0" || ps.visibility === "hidden") return false;
  }
  const style = getComputedStyle(el);
  if (style.visibility === "hidden" || style.display === "none" || style.opacity === "0") return false;
  return true;
}

function rowCells(rowEl: Element): RowCell[] {
  const cards = Array.from(rowEl.querySelectorAll("[data-tv-card]")).filter(
    (el): el is HTMLElement => el instanceof HTMLElement && isRowCell(el),
  );
  const cells: RowCell[] = cards.map((el) => ({ el, explore: false }));
  const explore = rowEl.querySelector("[data-tv-explore]");
  if (explore instanceof HTMLElement && isRowCell(explore)) {
    cells.push({ el: explore, explore: true });
  }
  return cells;
}

/**
 * Fileiras do escopo, em ordem do DOM. O "Explorar tudo" vive no
 * cabeçalho da fileira: se o `data-tv-row` está na <section>, ele já
 * entra por `rowCells`; se está só na prateleira, o link é o
 * `[data-tv-explore]` que PRECEDE a fileira na ordem do documento —
 * associa ao primeiro `[data-tv-row]` seguinte a ele.
 */
function collectRows(scope: Element | Document): RowInfo[] {
  const root = scope === document ? document : scope;
  const rows: RowInfo[] = [];
  for (const rowEl of Array.from(root.querySelectorAll("[data-tv-row]"))) {
    const cells = rowCells(rowEl);
    if (cells.length > 0) rows.push({ rowEl, cells });
  }
  const explores = Array.from(root.querySelectorAll("[data-tv-explore]")).filter(
    (el): el is HTMLElement => el instanceof HTMLElement && isRowCell(el),
  );
  for (const exp of explores) {
    if (rows.some((r) => r.cells.some((c) => c.el === exp))) continue; // já incluído
    const following = rows.find(
      (r) => Boolean(r.rowEl.compareDocumentPosition(exp) & Node.DOCUMENT_POSITION_PRECEDING),
    );
    if (following) following.cells.push({ el: exp, explore: true });
  }
  return rows;
}

/** Posição (fileira, coluna) do elemento focado, ou null se fora de fileira. */
function findRowPosition(el: Element, rows: RowInfo[]): RowPosition | null {
  const card = el.closest("[data-tv-card]");
  const exploreEl = el.closest("[data-tv-explore]");
  for (let i = 0; i < rows.length; i++) {
    const cells = rows[i].cells;
    for (let j = 0; j < cells.length; j++) {
      if ((card && cells[j].el === card) || (exploreEl && cells[j].el === exploreEl)) {
        return { rowIndex: i, colIndex: j, explore: cells[j].explore };
      }
    }
  }
  return null;
}

/**
 * Célula da fileira destino para ↑/↓. Vindo de um cartão: mesma coluna,
 * com clamp no nº de CARTÕES (nunca cai no "Explorar tudo" por clamp —
 * ele só é destino quando a origem era ele). Vindo do "Explorar tudo":
 * o "Explorar tudo" da destino se existir, senão o último cartão.
 */
function cellAtColumn(row: RowInfo, pos: RowPosition): HTMLElement {
  if (pos.explore) {
    const exp = row.cells.find((c) => c.explore);
    if (exp) return exp.el;
    return row.cells[row.cells.length - 1].el;
  }
  const cards = row.cells.filter((c) => !c.explore);
  return cards[Math.min(pos.colIndex, cards.length - 1)].el;
}

/** [data-tv-primary] do escopo (herói na home; play no modal). */
function heroPrimary(scope: Element | Document): HTMLElement | null {
  const root = scope === document ? document : scope;
  const el = root.querySelector("[data-tv-primary]");
  if (el instanceof HTMLElement && isPrimaryFocusable(el)) return el;
  return null;
}

/** Links da navegação do topo ([data-tv-nav]), em ordem do DOM. */
function topNavCells(): HTMLElement[] {
  const nav = document.querySelector("[data-tv-nav]");
  if (!nav) return [];
  return Array.from(nav.querySelectorAll(CANDIDATE_SELECTOR)).filter(
    (el): el is HTMLElement => el instanceof HTMLElement && isActionableCandidate(el),
  );
}

/** Resolve a memória de coluna para um elemento ainda válido, ou null. */
function resolveMemory(memory: RowMemory | null, scope: Element | Document): HTMLElement | null {
  if (!memory || !memory.rowEl.isConnected) return null;
  const row = collectRows(scope).find((r) => r.rowEl === memory.rowEl);
  if (!row || row.cells.length === 0) return null;
  if (memory.explore) {
    const exp = row.cells.find((c) => c.explore);
    if (exp) return exp.el;
    return row.cells[row.cells.length - 1].el;
  }
  const cards = row.cells.filter((c) => !c.explore);
  return cards[Math.min(memory.colIndex, cards.length - 1)].el;
}

/**
 * Uma seta no modelo linha/coluna. "stop" = ponta da fileira (não move
 * e NÃO cai no geométrico — o geométrico é o que saía da fileira);
 * "fallback" = o modelo não cobre este caso (herói sem fileiras, topo
 * sem nav, etc.) e o pickNext geométrico decide.
 */
function rowNavResult(args: {
  rows: RowInfo[];
  scope: Element | Document;
  active: HTMLElement;
  dir: NavDir;
  memory: RowMemory | null;
}): RowNavResult {
  const { rows, scope, active, dir, memory } = args;
  const pos = findRowPosition(active, rows);
  if (pos) {
    const row = rows[pos.rowIndex];
    if (dir === "left") {
      if (pos.colIndex <= 0) return { kind: "stop" };
      return { kind: "target", el: row.cells[pos.colIndex - 1].el };
    }
    if (dir === "right") {
      if (pos.colIndex >= row.cells.length - 1) return { kind: "stop" };
      return { kind: "target", el: row.cells[pos.colIndex + 1].el };
    }
    if (dir === "up") {
      if (pos.rowIndex === 0) {
        const hero = heroPrimary(scope);
        return hero ? { kind: "target", el: hero } : { kind: "fallback" };
      }
      return { kind: "target", el: cellAtColumn(rows[pos.rowIndex - 1], pos) };
    }
    // down
    if (pos.rowIndex >= rows.length - 1) return { kind: "stop" };
    return { kind: "target", el: cellAtColumn(rows[pos.rowIndex + 1], pos) };
  }

  const hero = heroPrimary(scope);
  const isHero = hero !== null && active === hero;
  if (isHero) {
    if (dir === "up") {
      // O topo só existe fora de escopo (modal não tem navegação do topo).
      if (scope !== document) return { kind: "fallback" };
      const nav = topNavCells();
      return nav.length > 0 ? { kind: "target", el: nav[0] } : { kind: "fallback" };
    }
    if (dir === "down") {
      if (rows.length > 0) return { kind: "target", el: rows[0].cells[0].el };
      return { kind: "fallback" };
    }
    return { kind: "fallback" }; // ←/→ no herói: geométrico decide
  }

  if (scope === document && active.closest("[data-tv-nav]")) {
    const nav = topNavCells();
    const idx = nav.indexOf(active);
    if (idx !== -1) {
      if (dir === "left") {
        if (idx <= 0) return { kind: "stop" };
        return { kind: "target", el: nav[idx - 1] };
      }
      if (dir === "right") {
        if (idx >= nav.length - 1) return { kind: "stop" };
        return { kind: "target", el: nav[idx + 1] };
      }
      if (dir === "down") {
        // Volta para onde estava na fileira (memória de coluna); sem
        // memória, para o herói; sem herói, o geométrico decide.
        const remembered = resolveMemory(memory, scope);
        if (remembered) return { kind: "target", el: remembered };
        return hero ? { kind: "target", el: hero } : { kind: "fallback" };
      }
      return { kind: "fallback" }; // up: nada acima do topo
    }
  }

  return { kind: "fallback" };
}

/* ------------------------------------------------------------------ *
 * tudoTV5 — o cartão focado rola INTEIRO para dentro da tela.
 *
 * O `scrollIntoView({ block: "nearest" })` de antes media a caixa SEM
 * o zoom do foco: no modo TV o cartão focado ganha `scale(1.12)` + anel
 * de 4px (globals.css) e o zoom cresce DEPOIS do scroll — o cartão
 * terminava parcialmente abaixo da dobra. E o `scroll-behavior: smooth`
 * do html deixava a medida correr durante a animação. Agora: scroll
 * instantâneo + correção ancestral por ancestral (prateleira horizontal
 * + página/modal) com a caixa já inflada pelo zoom e pela legenda.
 * ------------------------------------------------------------------ */

/**
 * Retângulo do alvo de foco já prevendo o estado final: a caixa do
 * elemento inflada pelo zoom do foco (~8% de cada lado + anel) e
 * estendida até a legenda abaixo do botão, quando ela é o próximo
 * irmão (o "cartão" visual é botão + legenda).
 */
function focusTargetRect(el: HTMLElement): Rect {
  const r = el.getBoundingClientRect();
  const padX = Math.ceil(r.width * 0.08) + 10;
  const padY = Math.ceil(r.height * 0.08) + 10;
  let bottom = r.bottom + padY;
  const caption = el.nextElementSibling;
  if (caption instanceof HTMLElement) {
    const cr = caption.getBoundingClientRect();
    if (cr.width > 0 && cr.top >= r.bottom - 1 && cr.top <= r.bottom + 16) {
      bottom = Math.max(bottom, cr.bottom + 8);
    }
  }
  return {
    left: r.left - padX,
    top: r.top - padY,
    right: r.right + padX,
    bottom,
    cx: r.left + r.width / 2,
    cy: r.top + r.height / 2,
  };
}

function ensureFullyVisible(el: HTMLElement) {
  // 1) scrollIntoView instantâneo: força a renderização de fileiras com
  //    content-visibility:auto, rola a prateleira e a página, e respeita
  //    o scroll-padding-top (110px no modo TV). "instant" (e não "auto")
  //    para o CSS smooth não animar o scroll nem a medida seguinte.
  el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
  // 2) correção ancestral por ancestral (do mais interno ao mais
  //    externo): o scrollIntoView mediu a caixa sem o zoom do foco.
  const TOP_CLEARANCE = 116; // cabeçalho fixo da TV (88px) + respiro
  const EDGE = 12;
  let ancestor: HTMLElement | null = el.parentElement;
  const seen = new Set<HTMLElement>();
  while (ancestor && !seen.has(ancestor)) {
    seen.add(ancestor);
    if (ancestor === document.body) {
      ancestor = ancestor.parentElement;
      continue; // em standards mode quem rola é o <html>, não o <body>
    }
    const isRoot = ancestor === document.documentElement;
    const canScrollY = isRoot || ancestor.scrollHeight > ancestor.clientHeight + 1;
    const canScrollX = isRoot || ancestor.scrollWidth > ancestor.clientWidth + 1;
    if (canScrollY || canScrollX) {
      const r = focusTargetRect(el);
      let top: number;
      let bottom: number;
      let left: number;
      let right: number;
      if (isRoot) {
        top = 0;
        bottom = window.innerHeight;
        left = 0;
        right = window.innerWidth;
      } else {
        const b = ancestor.getBoundingClientRect();
        top = b.top;
        bottom = b.bottom;
        left = b.left;
        right = b.right;
      }
      const topLimit = isRoot ? TOP_CLEARANCE : top + EDGE;
      const bottomLimit = bottom - EDGE;
      const leftLimit = left + EDGE;
      const rightLimit = right - EDGE;
      let dy = 0;
      let dx = 0;
      if (canScrollY) {
        if (r.top < topLimit) dy = r.top - topLimit;
        else if (r.bottom > bottomLimit) dy = r.bottom - bottomLimit;
      }
      if (canScrollX) {
        if (r.left < leftLimit) dx = r.left - leftLimit;
        else if (r.right > rightLimit) dx = r.right - rightLimit;
      }
      if (dx !== 0 || dy !== 0) {
        if (isRoot) window.scrollBy({ left: dx, top: dy, behavior: "instant" });
        else ancestor.scrollBy({ left: dx, top: dy, behavior: "instant" });
      }
    }
    ancestor = ancestor.parentElement;
  }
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
  /** tudoTV5: última posição numa fileira — o ↓ da navegação do topo
   * volta para ela (em vez de perder o lugar no herói / coluna 0). */
  const colMemoryRef = useRef<RowMemory | null>(null);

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
      // tudoTV5: rola o cartão INTEIRO para dentro da tela (ver
      // ensureFullyVisible) — o scrollIntoView simples deixava o cartão
      // parcialmente abaixo da dobra por causa do zoom do foco.
      ensureFullyVisible(el);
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
    // tudoTV5: trocar de rota invalida a memória de coluna da página anterior.
    colMemoryRef.current = null;
    // tudoTV5: trocar de rota (ex.: detalhe → home com router.push) cria
    // uma entrada nova SEM guarda (pushState não dispara popstate) — se a
    // guarda morreu na travessia, o Voltar seguinte voltaria à rota do
    // detalhe em vez de sair. Re-arma aqui quando não há camada aberta.
    tvHistoryEnsureGuard();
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
      // tudoTV5: primeiro o modelo DETERMINÍSTICO linha/coluna (fileiras
      // marcadas com data-tv-row) — antes do geométrico. "target" move;
      // "stop" é ponta da fileira: não move e NÃO cai no geométrico (era
      // ele que saía da fileira / pulava casas / caía na prévia);
      // "fallback" é onde não há fileiras (login, modal, etc.) e o
      // pickNext geométrico de antes continua valendo.
      const rows = collectRows(scope);
      const rowResult = rowNavResult({
        rows,
        scope,
        active,
        dir,
        memory: colMemoryRef.current,
      });
      if (rowResult.kind === "target") {
        event.preventDefault();
        // Memória de coluna: pousou numa fileira → guarda o pouso; saiu
        // de uma fileira (para o herói/topo) → guarda a origem.
        const toPos = findRowPosition(rowResult.el, rows);
        if (toPos) {
          colMemoryRef.current = {
            rowEl: rows[toPos.rowIndex].rowEl,
            colIndex: toPos.colIndex,
            explore: toPos.explore,
          };
        } else {
          const fromPos = findRowPosition(active, rows);
          if (fromPos) {
            colMemoryRef.current = {
              rowEl: rows[fromPos.rowIndex].rowEl,
              colIndex: fromPos.colIndex,
              explore: fromPos.explore,
            };
          }
        }
        focusElement(rowResult.el);
        return;
      }
      if (rowResult.kind === "stop") return;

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
