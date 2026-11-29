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
 *
 * tudoTV5 (item 8 — loop Voltar na home → login na TV real): a guarda
 * e o gancho `window.__cineplusTv` agora nascem na AVALIAÇÃO do módulo
 * (carregamento do bundle), não no efeito do provider. Antes, entre a
 * primeira tinta (SSR) e a hidratação, não havia guarda nem gancho —
 * um Voltar nessa janela caía no fallback goBack() do APK e pousava na
 * entrada /login que o redirect de login deixou na pilha
 * (window.location.href EMPURRA), e o login persistente devolvia para
 * a home: login → home → login → home, uma entrada a mais por ciclo.
 * Com a guarda armada no módulo e o gancho respondendo desde o
 * carregamento do bundle, o Voltar nessa janela já é engolido (web)
 * ou vira finish() (APK, hasLayers false) — nunca goBack para /login.
 * O redirect de login continuar empurrando a entrada é o segundo
 * defeito, fora deste arquivo (ver relatório): trocar por
 * window.location.replace em src/app/login/page.tsx mata a entrada
 * /login debaixo da home.
 */

import { resolveTvMode } from "./tv-mode";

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
/** tudoTV4 (frente B, 1c): contador em módulo das guardas vivas — o
 * marcador `history.state.nfTv` sozinho confunde: o Next preserva chaves
 * customizadas no restore (preserveCustomHistoryState), então o marcador
 * pode sobreviver numa entrada que já NÃO é a guarda. A guarda só é
 * considerada no topo quando o marcador está lá E o contador diz que há
 * uma guarda viva (incrementa em cada push real, decrementa quando um
 * popstate tira a guarda do topo). Se o contador divergir para baixo, o
 * pior caso é empilhar uma guarda a mais (um Voltar a mais engolido) —
 * nunca uma fuga da rota. */
let guardCount = 0;
/** O provider injeta o `enabled` atual — o listener não pode fechar sobre um valor velho. */
let enabledGetter: () => boolean = () => false;
let rearmTimer: number | null = null;

function isGuardOnTop(): boolean {
  try {
    const state = window.history.state as Record<string, unknown> | null;
    /* tudoTV4 (1c): marcador E contador — o marcador sozinho pode ser um
       resto do restore do Next numa entrada que não é a guarda. */
    return Boolean(state && state[GUARD_KEY]) && guardCount > 0;
  } catch {
    return false;
  }
}

/** Empilha a guarda no topo — ou reaproveita, se ela já está lá. */
function armGuard(): void {
  try {
    if (isGuardOnTop()) return;
    window.history.pushState({ [GUARD_KEY]: true }, "");
    guardCount += 1;
  } catch {
    /* sem histórico (iframe?): o Voltar segue o comportamento antigo */
  }
}

/**
 * Gancho para o APK (WebView) — as mesmas funções que o install
 * publica, mas definidas aqui para o módulo instalá-las na avaliação
 * (antes da hidratação). `hasLayers`/`depth` leem o array do módulo,
 * então respondem certo mesmo antes do install.
 */
function installTvHook(): void {
  try {
    (window as unknown as { __cineplusTv?: unknown }).__cineplusTv = {
      hasLayers: tvHistoryHasLayers,
      depth: tvHistoryDepth,
      /* tudoTV5 (item 8): o APK (e diagnósticos) pode perguntar se a
         guarda está no topo — sem ela, um Voltar não tem para onde ir
         no web e o app deve sair em vez de navegar. */
      guardArmed: tvHistoryGuardArmed,
    };
  } catch {
    /* ignore */
  }
}

/* tudoTV5 (item 8): nasce na AVALIAÇÃO do módulo, não no efeito do
   provider — é o que fecha a janela entre a primeira tinta (SSR, home
   já visível e parecendo usável) e a hidratação, quando o Voltar do
   usuário caía no goBack() do APK e pousava no /login.
   - O gancho responde desde o carregamento do bundle: o APK lê
     hasLayers() === false e dá finish() em vez do fallback goBack().
   - A guarda é armada aqui quando o modo TV já se resolve no
     carregamento (?tv=1 na URL, preferência "on" gravada, ou UA de TV
     — a mesma resolução do provider). O install depois reaproveita
     (armGuard é no-op com a guarda no topo).
   - Não adota um marcador nfTv já presente no topo (pode ser resto do
     restore do Next numa entrada que não é a guarda — tudoTV4 1c):
     empilha uma guarda nova; o pior caso é uma guarda a mais (um
     Voltar a mais engolido após um reload com a guarda no topo) —
     nunca uma fuga da rota.
   Só roda no navegador ("use client" também avalia no servidor). */
if (typeof window !== "undefined") {
  installTvHook();
  try {
    if (resolveTvMode() === "on") armGuard();
  } catch {
    /* detecção indisponível — o install do provider arma depois */
  }
}

function onPopState(): void {
  if (!enabledGetter()) return;
  /* tudoTV4 (1c): o popstate tirou a entrada do topo — se o novo topo
     não tem o marcador, a entrada comida era a guarda (ou uma entrada
     real por cima dela, e a guarda já tinha ido antes): o contador cai. */
  try {
    const state = window.history.state as Record<string, unknown> | null;
    if (guardCount > 0 && !(state && state[GUARD_KEY])) guardCount -= 1;
  } catch {
    /* ignore */
  }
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
  /* O gancho já nasceu na avaliação do módulo; republica aqui (mesmo
     objeto) para o caso de algo tê-lo sobrescrito no meio do caminho. */
  installTvHook();
  return tvHistoryUninstall;
}

export function tvHistoryUninstall(): void {
  if (!installed) return;
  installed = false;
  guardCount = 0;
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

/** `true` quando a entrada de guarda está no topo da pilha. */
export function tvHistoryGuardArmed(): boolean {
  return isGuardOnTop();
}

/**
 * tudoTV5 (item 8): re-arma a guarda quando não há camada aberta e ela
 * não está no topo — o caso é o Voltar do detalhe, que sai da rota com
 * router.push (player.tsx): a entrada nova nasce sem guarda e o próximo
 * Voltar na home cairia na rota do detalhe em vez de ser engolido. Não
 * faz nada fora do modo TV (o getter de `enabled` só existe após o
 * install) nem com camada aberta. O provider deve chamá-lo a cada
 * troca de rota com o modo ativo (patch descrito no relatório —
 * tv-mode-provider.tsx não é deste front).
 */
export function tvHistoryEnsureGuard(): void {
  if (typeof window === "undefined") return;
  if (!enabledGetter()) return;
  if (layers.length === 0) armGuard();
}

export function tvHistoryTopKind(): TvLayerKind | null {
  return layers.length > 0 ? layers[layers.length - 1].kind : null;
}
