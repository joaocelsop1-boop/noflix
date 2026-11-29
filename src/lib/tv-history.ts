"use client";

/**
 * tudoTV2 — pilha de histórico do modo TV (Voltar em todos os níveis).
 *
 * Cada camada aberta no modo TV — modal de detalhe, página de detalhe,
 * player, sheet de episódios, menu do player — é uma camada empilhada
 * aqui. O Voltar (Back do Android via WebView.goBack, Escape do
 * navegador/TV) desempilha na ordem inversa: episódios → player →
 * detalhe → sair da rota; modal → home.
 *
 * Desenho (o mesmo da guarda do tudo54, generalizado): UMA só entrada de
 * guarda no topo da pilha do navegador, marcada com `{ nfTv: true }` no
 * state. As camadas vivem só na memória (array `layers`); a guarda é o
 * que faz o navegador entregar o Voltar para nós em vez de navegar.
 * - Abrir camada: empilha na memória; se o topo ainda não é a guarda,
 *   empilha a guarda (pushState cru, SEM url — o App Router não dispara
 *   restore e a entrada nasce sem re-render).
 * - Voltar com camada aberta: o popstate tira a camada do topo e chama
 *   o `close` dela; havendo mais camadas, re-arma a guarda.
 * - Voltar sem camada aberta: a guarda é comida e re-armada na hora —
 *   o Voltar NÃO faz nada no web (na home, sem camada, não há para onde
 *   ir). No APK, o app fecha (o APK trata o Back nativamente).
 * - Fechar por UI (X, Escape, clique): só tira da memória — a guarda
 *   FICA no topo, então o próximo Voltar continua caindo aqui.
 * - Última camada fechada PELO Voltar: o `close` pode navegar (a camada
 *   "detail" sai da rota com router.back()); se não navegar (modal), a
 *   guarda é re-armada com 150 ms de atraso, só se a URL não mudou — sem
 *   isso, o Voltar seguinte sairia da home.
 *
 * Fora do modo TV este módulo não é instalado (o provider só instala
 * com o modo ativo) e nada aqui roda: o Voltar segue o comportamento
 * antigo (a guarda do player do tudo54 continua dona dele).
 */

export type TvLayerKind = "modal" | "detail" | "player" | "episodes" | "menu";

export type TvLayer = {
  id: number;
  /** Chave estável da camada (ex.: "modal-panel", "player", "episodes"). */
  key: string;
  kind: TvLayerKind;
  /** Fecha a camada (o mesmo passo do Escape/botão — sem tocar no histórico). */
  close: () => void;
};

const GUARD_KEY = "nfTv";

let layers: TvLayer[] = [];
let nextId = 1;
let installed = false;
/** O provider injeta o `enabled` atual — o listener não pode fechar sobre um valor velho. */
let enabledGetter: () => boolean = () => false;
let rearmTimer: number | null = null;

function isGuardOnTop(): boolean {
  try {
    const state = window.history.state as Record<string, unknown> | null;
    return Boolean(state && state[GUARD_KEY]);
  } catch {
    return false;
  }
}

/** Empilha a guarda no topo — ou reaproveita, se ela já está lá. */
function armGuard(): void {
  try {
    if (isGuardOnTop()) return;
    window.history.pushState({ [GUARD_KEY]: true }, "");
  } catch {
    /* sem histórico (iframe?): o Voltar segue o comportamento antigo */
  }
}

function onPopState(): void {
  if (!enabledGetter()) return;
  if (layers.length === 0) {
    /* Voltar sem camada aberta: engole — re-arma para o próximo também não fazer nada. */
    armGuard();
    return;
  }
  const layer = layers.pop();
  if (!layer) return;
  try {
    layer.close();
  } catch {
    /* o close de uma camada nunca pode quebrar o Voltar */
  }
  if (layers.length > 0) {
    armGuard();
    return;
  }
  /* Última camada fechada pelo Voltar: o close pode navegar (a camada
     "detail" sai da rota). Se navegar, o popstate da travessia re-arma
     sozinho (ramo vazio acima). Se NÃO navegar (modal fechado), re-arma
     com atraso — só se a URL não mudou (a travessia ainda não completou
     quando o timer dispara, então o href igual é o sinal de "ficou"). */
  const hrefBefore = window.location.href;
  if (rearmTimer !== null) window.clearTimeout(rearmTimer);
  rearmTimer = window.setTimeout(() => {
    rearmTimer = null;
    if (layers.length === 0 && window.location.href === hrefBefore) armGuard();
  }, 150);
}

/**
 * Instala o listener de popstate do modo TV (uma só vez; chamadas
 * repetidas devolvem o mesmo desinstalador). Arma a guarda na instalação
 * para o Voltar já nascer engolido na home, antes de qualquer camada.
 */
export function tvHistoryInstall(isEnabled: () => boolean): () => void {
  enabledGetter = isEnabled;
  if (installed) return tvHistoryUninstall;
  installed = true;
  window.addEventListener("popstate", onPopState);
  armGuard();
  /* Gancho para o APK (WebView): o app nativo pode perguntar se há
     camada aberta antes de decidir entre goBack e fechar o app. */
  try {
    (window as unknown as { __cineplusTv?: unknown }).__cineplusTv = {
      hasLayers: tvHistoryHasLayers,
      depth: tvHistoryDepth,
    };
  } catch {
    /* ignore */
  }
  return tvHistoryUninstall;
}

export function tvHistoryUninstall(): void {
  if (!installed) return;
  installed = false;
  window.removeEventListener("popstate", onPopState);
  if (rearmTimer !== null) {
    window.clearTimeout(rearmTimer);
    rearmTimer = null;
  }
}

/**
 * Empilha uma camada. Mesma chave duas vezes só atualiza o `close`
 * (nunca duplica a camada nem a guarda).
 */
export function tvHistoryPushLayer(key: string, kind: TvLayerKind, close: () => void): void {
  if (typeof window === "undefined") return;
  const existing = layers.find((l) => l.key === key);
  if (existing) {
    existing.close = close;
    return;
  }
  layers.push({ id: nextId++, key, kind, close });
  armGuard();
}

/**
 * Tira uma camada da memória (fechamento por UI/Escape/desmonte).
 * NÃO toca no histórico: a guarda fica no topo e o próximo Voltar cai
 * no ramo vazio (não faz nada) ou na próxima camada.
 */
export function tvHistoryRemoveLayer(key: string): void {
  const index = layers.findIndex((l) => l.key === key);
  if (index >= 0) layers.splice(index, 1);
}

export function tvHistoryHasLayers(): boolean {
  return layers.length > 0;
}

export function tvHistoryDepth(): number {
  return layers.length;
}

export function tvHistoryTopKind(): TvLayerKind | null {
  return layers.length > 0 ? layers[layers.length - 1].kind : null;
}
