import { apiUrl } from "@/lib/paths";
import type { CatalogueEntry } from "@/lib/catalogue";
import type { WatchProgress } from "@/components/store";

/**
 * tudo55 — prefetch do stream.
 *
 * Quando o detalhe/modal de um título abre, o app já resolve o stream que
 * o "Assistir Agora" abriria e aquece o início do vídeo — para o play ser
 * instantâneo no clique, em vez de só começar a resolver ali. O que hoje é
 * lento é a resolução (/api/stream chama o painel, resolve episódio, etc.),
 * então é ESSA parte que se antecipa.
 *
 * Como funciona:
 *   1. O modal (title-modal.tsx) chama prefetchStream() com EXATAMENTE os
 *      parâmetros que o Player vai pedir em player.tsx — mesma montagem
 *      (panel=1&type=&id=&season=&episode=). Uma chave canônica (parâmetros
 *      ordenados) casa os dois lados.
 *   2. O fetch vai para /api/stream e o resultado fica guardado 10 min
 *      (mesmo TTL do cache do servidor em /api/stream/route.ts). Só
 *      resolução com SUCESSO fica guardada: falha some, e o Player faz o
 *      fetch normal — é ele que continua dono do gate de plano e dos erros.
 *   3. O Player consome o resultado com consumeStreamPrefetch() em vez de
 *      chamar /api/stream de novo. Consumo é de USO ÚNICO: "Tentar
 *      novamente" (tudo51 K1) sempre re-resolve de verdade.
 *   4. Se a primeira fonte for MP4, um <video> de 1px no DOM (nunca na
 *      tela, nunca com play()) pré-carrega o início do arquivo — aquece
 *      a conexão com o painel/proxy e o cache do navegador (tudo58:
 *      solto, fora do DOM, ele pode nunca baixar nada). Ele vive até o
 *      1º quadro do Player (que o derruba) ou 30s — NUNCA morre no
 *      fechar do modal nem no consumo: fechar o modal é o caminho do
 *      play, e matá-lo ali abortava o download do início do vídeo e o
 *      Player começava do zero (tudo57 FALHA 3 — era por isso que o
 *      filme levava 10–18s mesmo com o prefetch: a resolução era
 *      reusada, o vídeo não).
 *
 * Falha silenciosa, por desenho: sem plano / sem login o /api/stream
 * devolve 403 — o prefetch só some, sem erro na tela e sem tocar no
 * paywall. O gate continua sendo o do Player, no fetch normal.
 *
 * NUNCA mexe em history (nada de pushState/replaceState/back aqui) — a
 * guarda nfGuard do tudo54 é do Player e não é tocada.
 */

export type StreamPrefetchBody = {
  ok?: boolean;
  reason?: string;
  sources?: Array<Record<string, unknown>>;
};

type PrefetchHit = { status: number; body: StreamPrefetchBody | null };

/** mesmo TTL do cache do servidor em /api/stream/route.ts */
const TTL_MS = 10 * 60 * 1000;
const MAX_ENTRIES = 20;
/** o <video> de aquecimento vive no máximo isto — depois, só gasta banda.
    tudoGoldPlay: 30s → 90s — o painel leva ~30s só para o primeiro byte
    de um filme grande, e com 30s o aquecimento morria antes de baixar o
    início; com 90s ele sobrevive à leitura do detalhe e o play abre com
    o prefixo já em cache. */
const MEDIA_TTL_MS = 90_000;

const entries = new Map<string, { at: number; promise: Promise<PrefetchHit | null> }>();
let warmVideo: HTMLVideoElement | null = null;
let warmTimer: number | null = null;

/** chave canônica: os mesmos parâmetros em qualquer ordem casam. */
export function streamKey(params: URLSearchParams | string): string {
  const p = typeof params === "string" ? new URLSearchParams(params) : params;
  return new URLSearchParams([...p.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))).toString();
}

/**
 * Dispara a resolução do stream em segundo plano. Deduplica: se a mesma
 * chave já está em voo (ou resolvida com sucesso), não dispara de novo.
 * Nunca rejeita e nunca mostra nada — erro some em silêncio.
 */
export function prefetchStream(params: URLSearchParams): void {
  if (typeof window === "undefined") return;
  const key = streamKey(params);
  const existing = entries.get(key);
  if (existing && Date.now() - existing.at < TTL_MS) return;

  if (entries.size >= MAX_ENTRIES) {
    const oldest = entries.keys().next().value;
    if (oldest) entries.delete(oldest);
  }

  const promise: Promise<PrefetchHit | null> = fetch(apiUrl(`/api/stream?${params.toString()}`))
    .then(async (res) => {
      const body = (await res.json().catch(() => null)) as StreamPrefetchBody | null;
      return { status: res.status, body };
    })
    .catch(() => null);
  entries.set(key, { at: Date.now(), promise });

  void promise.then((hit) => {
    /* só a resolução com SUCESSO fica guardada para o Player consumir.
       403 (sem plano / sem login), ok:false e erro de rede somem — o
       Player faz o fetch normal e reproduz o tratamento de sempre. */
    const usable =
      hit &&
      hit.status === 200 &&
      hit.body?.ok &&
      Array.isArray(hit.body.sources) &&
      hit.body.sources.length > 0;
    if (!usable) {
      if (entries.get(key)?.promise === promise) entries.delete(key);
      return;
    }
    warmMedia(hit.body?.sources ?? []);
  });
}

/**
 * Pega a resolução pré-carregada para estes parâmetros, ou null quando não
 * há (nunca houve prefetch, expirou, ou o prefetch falhou). Uso ÚNICO: a
 * entrada é apagada — um segundo consumo (ou o "Tentar novamente") volta
 * a resolver no servidor. O <video> de aquecimento NÃO morre aqui
 * (tudo57 FALHA 3): ele continua baixando o início do vídeo para o
 * pedido do Player reaproveitar o prefixo em cache — morre no 1º quadro
 * do Player (player.tsx) ou em 30s (MEDIA_TTL).
 */
export function consumeStreamPrefetch(
  params: URLSearchParams,
): Promise<PrefetchHit | null> | null {
  const key = streamKey(params);
  const entry = entries.get(key);
  if (!entry) return null;
  if (Date.now() - entry.at >= TTL_MS) {
    entries.delete(key);
    return null;
  }
  entries.delete(key);
  return entry.promise;
}

/**
 * Parâmetros EXATOS que o Player vai pedir para este título do painel —
 * mesma montagem do efeito de stream em player.tsx (panel=1&type=&id=;
 * série leva season=&episode=, filme não). Série: S01E01, não o episódio
 * de retomada — o prefetch só é consumido pelo fluxo modal → detalhe do
 * player, e o "Assistir Agora" do detalhe toca o 1º episódio da
 * temporada (o de retomada só é tocado pelo card "Continuar assistindo",
 * que navega direto com ?s=&e= e nunca passa pelo modal). Prefetch do
 * episódio de retomada nunca casava com a chave do Player e morria sem
 * uso (tudo57 FALHA 3). O `ext` não entra: o catálogo não o traz e o
 * Player só o manda quando a URL já o trouxe.
 */
export function panelStreamParams(
  entry: CatalogueEntry,
  progress: Record<string, WatchProgress>,
): URLSearchParams {
  const panel = entry.panel;
  const type = panel?.type ?? entry.kind;
  const id = panel?.id ?? entry.tmdbId;
  const params = new URLSearchParams({ panel: "1" });
  params.set("type", type);
  params.set("id", String(id));
  if (type === "series") {
    params.set("season", "1");
    params.set("episode", "1");
  }
  return params;
}

/** Prefetch do alvo que o "Assistir Agora" deste título abriria. Só títulos
 * do painel — o modal só toca por lá (tudo51 A3). */
export function prefetchPanelStream(
  entry: CatalogueEntry,
  progress: Record<string, WatchProgress>,
): void {
  if (!entry.panel) return;
  prefetchStream(panelStreamParams(entry, progress));
}

/**
 * Aquece o início do vídeo: um <video> com preload auto na primeira fonte
 * MP4 (é a 1ª tentativa do Player para VOD — o painel não serve HLS para
 * VOD, tudo22). HLS não aquece aqui: sem hls.js o elemento não carrega
 * .m3u8 fora do Safari. O elemento fica referenciado no módulo para o
 * navegador não descartá-lo; some em 30s, no consumo ou no fechamento
 * do modal.
 *
 * tudo58 (FALHA 2): o <video> vai PARA O DOM (1px, fixo, invisível) em
 * vez de solto — um elemento destacado é o principal suspeito de o
 * aquecimento nunca baixar nada (o teste ao vivo do tudo57 mostrou o
 * filme via modal levando 9–17s, igual a antes do prefetch existir: a
 * resolução era reusada, mas o vídeo começava do zero). No DOM, com
 * load() explícito, o navegador trata o aquecimento como mídia de
 * verdade e baixa o prefixo — o pedido do Player reaproveita os bytes
 * em cache (mesma URL, Cache-Control public do stream.php). Sem ele,
 * o Player abre a própria conexão com o painel e paga o primeiro byte
 * lento de novo.
 */
function warmMedia(sources: Array<Record<string, unknown>>): void {
  if (typeof document === "undefined" || !document.body) return;
  const first = sources.find(
    (entry) =>
      entry && typeof entry === "object" && entry.type === "mp4" && typeof entry.url === "string" && entry.url.length > 0,
  );
  const url = first ? (first.url as string) : null;
  if (!url) return;
  discardPrefetchMedia();
  try {
    const video = document.createElement("video");
    video.preload = "auto";
    video.muted = true;
    video.playsInline = true;
    video.setAttribute("referrerpolicy", "no-referrer");
    video.setAttribute("aria-hidden", "true");
    video.style.cssText =
      "position:fixed!important;left:0;top:0;width:1px!important;height:1px!important;opacity:0!important;pointer-events:none!important;";
    video.addEventListener("error", () => discardPrefetchMedia(), { once: true });
    video.src = url;
    video.load();
    document.body.appendChild(video);
    warmVideo = video;
    warmTimer = window.setTimeout(() => discardPrefetchMedia(), MEDIA_TTL_MS);
  } catch {
    /* sem aquecimento: o player carrega normal, sem quebrar nada */
  }
}

/** Derruba o <video> de aquecimento: 1º quadro do Player (player.tsx)
 * ou expirou (MEDIA_TTL). NÃO chamar no fechar do modal nem no consumo
 * do prefetch (tudo57 FALHA 3 — ver o ponto 4 do cabeçalho): o
 * aquecimento tem que sobreviver à navegação modal → player para o
 * pedido do Player reaproveitar o início já baixado. Não apaga a
 * resolução guardada — ela continua valendo para o Player consumir. */
export function discardPrefetchMedia(): void {
  if (warmTimer) {
    window.clearTimeout(warmTimer);
    warmTimer = null;
  }
  if (warmVideo) {
    try {
      /* tudo58 (FALHA 2): o vídeo agora vive no DOM — tira de lá antes
         de limpar a fonte, senão o 1px invisível fica para sempre. */
      warmVideo.remove();
      warmVideo.removeAttribute("src");
      warmVideo.load();
    } catch {
      /* ignore */
    }
    warmVideo = null;
  }
}
