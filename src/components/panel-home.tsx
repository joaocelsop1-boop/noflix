"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { AnimatePresence, motion } from "framer-motion";
import { createPortal } from "react-dom";
import { artUrl } from "@/lib/img";
import {apiUrl, appUrl} from "@/lib/paths";
import { ensureSessionAlive, fetchPanelInfo, fetchPanelMe, sessionEndedLoginUrl } from "@/lib/panel";
import { prefetchPanelStream } from "@/lib/stream-prefetch";
import { cleanTitle, titleKey } from "@/lib/title-clean";
import { useInViewOnce, useTmdbMeta, useTmdbMetas } from "@/lib/tmdb-client";
import type { TmdbMeta } from "@/lib/tmdb-types";
import { cn } from "@/lib/cn";
import { Footer } from "@/components/footer";
import { Navbar } from "@/components/navbar";
import { ShelfStrip } from "@/components/shelf-strip";
import { ChevronDownIcon, ChevronRightIcon, PlayIcon } from "@/components/icons";
import { ContinueRow } from "@/components/row";
import { useStore } from "@/components/store";
import { useTvMode } from "@/lib/tv-mode";
import type { CatalogueEntry } from "@/lib/catalogue";
import { MOVIE_GENRES, SERIES_GENRES } from "@/lib/discover";

/** id TMDB -> nome do genero (pilulas do heroi). */
const GENRE_NAME = new Map<number, string>([
  ...MOVIE_GENRES.map((g) => [g.id, g.name] as const),
  ...SERIES_GENRES.map((g) => [g.id, g.name] as const),
]);

function heroGenres(entry: CatalogueEntry): string[] {
  const names: string[] = [];
  for (const id of entry.genres ?? []) {
    const name = GENRE_NAME.get(id);
    if (name && !names.includes(name)) names.push(name);
    if (names.length >= 3) break;
  }
  return names;
}

/**
 * Miniatura circular do heroi (estilo Pobreflix): o poster do destaque
 * num circulo; a ativa ganha anel branco. Clicar troca o heroi na hora.
 * Capa quebrada some em vez de mostrar um circulo vazio.
 */
function HeroThumb({
  entry,
  active,
  onSelect,
}: {
  entry: CatalogueEntry;
  active: boolean;
  onSelect: () => void;
}) {
  const [broken, setBroken] = useState(false);
  const src = artUrl(entry.poster ?? entry.backdrop);
  /* tudo25: reset quando a imagem muda — a miniatura que falhou uma vez
     nunca tentava a próxima imagem. */
  useEffect(() => setBroken(false), [src]);
  if (!src || broken) return null;
  return (
    /* tudoMineTV2: alvo de toque ≥44px no celular — a bolinha visual
       continua com 36px (h-9), mas o botão tem 44px (h-11) com a imagem
       centralizada: o toque acerta sem a bolinha crescer. No desktop o
       botão e a imagem têm 52px, como antes. */
    <button
      type="button"
      onClick={onSelect}
      aria-label={`Mostrar ${cleanTitle(entry.name).title}`}
      aria-current={active}
      className="grid h-11 w-11 shrink-0 place-items-center rounded-full transition md:h-[52px] md:w-[52px]"
    >
      <span
        className={cn(
          "block h-9 w-9 overflow-hidden rounded-full md:h-[52px] md:w-[52px]",
          active
            ? "ring-2 ring-white ring-offset-2 ring-offset-black/60"
            : "opacity-70 ring-1 ring-white/30 hover:opacity-100 hover:ring-white/60",
        )}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={src}
          alt=""
          loading="eager"
          fetchPriority="high"
          onError={() => setBroken(true)}
          className="h-full w-full object-cover"
        />
      </span>
    </button>
  );
}

/**
 * tudoMineTV2: encolhe o título do herói conforme o tamanho do nome —
 * título longo em 56px estourava as 2 linhas e perdia palavra
 * ("Academia Sobrenatural: Nascimento da Marca do Dragão"). Até 30
 * caracteres vai no tamanho cheio; 31–50 um degrau abaixo; acima de 50
 * o menor. Junto com o teto de 3 linhas (.hero-title-lines), o título
 * completo fica visível em qualquer caso.
 */
function heroTitleSizeClass(name: string): string {
  if (name.length > 50) return "text-[clamp(1.35rem,2vw,2.25rem)]";
  if (name.length > 30) return "text-[clamp(1.5rem,2.4vw,2.75rem)]";
  return "text-[clamp(1.75rem,2.9vw,3.5rem)]";
}

/**
 * tudoMineTV3 (item 5): títulos longos de cartão cortavam no meio da
 * palavra com "…" mesmo com line-clamp-2 ("Detetive Conan: O Pentagrama
 * de Milhões de D…"). O line-clamp corta na borda da linha; com 2 linhas
 * e 15px, um título longo enche as 2 linhas e a última palavra é cortada
 * no meio. No celular agora são 3 linhas + degrau de tamanho (mesmo
 * padrão do heroTitleSizeClass): >45 caracteres dois degraus abaixo,
 * 31–45 um degrau abaixo. No desktop nada muda (1 linha com "…").
 * Ressalva honesta: não há garantia absoluta contra corte no meio da
 * palavra — é o comportamento do line-clamp quando o texto enche
 * exatamente a última linha — mas com 3 linhas + fonte menor, os títulos
 * reais do catálogo cabem.
 */
function captionTitleClass(name: string): string {
  if (name.length > 45)
    return "line-clamp-3 text-[13px] font-bold leading-tight text-white/90 md:line-clamp-none md:truncate md:text-[15px]";
  if (name.length > 30)
    return "line-clamp-3 text-[14px] font-bold leading-tight text-white/90 md:line-clamp-none md:truncate md:text-[15px]";
  return "line-clamp-3 text-[15px] font-bold leading-tight text-white/90 md:line-clamp-none md:truncate";
}

/** Mesma regra do captionTitleClass, com base 14px (Continuar assistindo). */
function continueTitleClass(name: string): string {
  if (name.length > 45)
    return "line-clamp-3 text-[12px] font-bold leading-tight text-white/90 md:line-clamp-none md:truncate md:text-[14px]";
  if (name.length > 30)
    return "line-clamp-3 text-[13px] font-bold leading-tight text-white/90 md:line-clamp-none md:truncate md:text-[14px]";
  return "line-clamp-3 text-[14px] font-bold leading-tight text-white/90 md:line-clamp-none md:truncate";
}

/**
 * tudoMineTV2: pôster vertical do destaque à direita do título do herói,
 * igual ao MineTV (~237×355px, só em telas ≥1280px). É um filho direto
 * da <section> do herói (fora do bloco de texto, que tem teto e
 * overflow-hidden) — a base alinha com a base do texto (bottom 21%) e
 * o topo passa raspando o cabeçalho a 540px de herói, sem cobri-lo.
 * Sem capa, some (nunca mostra um quadro vazio).
 */
function HeroPoster({ poster }: { poster?: string | null }) {
  const [broken, setBroken] = useState(false);
  const src = poster ? artUrl(poster) : undefined;
  useEffect(() => setBroken(false), [src]);
  if (!src || broken) return null;
  return (
    <div className="absolute bottom-[21%] right-12 z-10 hidden w-[237px] shrink-0 xl:block">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt=""
        loading="lazy"
        onError={() => setBroken(true)}
        className="aspect-[2/3] w-full rounded-lg object-cover shadow-[0_24px_60px_-12px_rgba(0,0,0,0.85)] ring-1 ring-white/20"
      />
    </div>
  );
}

export type PanelHomeData = {
  movies: CatalogueEntry[];
  series: CatalogueEntry[];
  /** Filmes da categoria "Lancamentos" do painel — prioridade do herói. */
  heroMovies: CatalogueEntry[];
  /** 10 séries em destaque (Lancamentos, Pedidos, Netflix, na ordem do painel). */
  topSeries: CatalogueEntry[];
  /** 10 filmes em destaque (Lancamentos, Pedidos, Cinema, na ordem do painel). */
  topMovies: CatalogueEntry[];
};

type CatalogueResponse = {
  results?: CatalogueEntry[];
  total?: number;
  source?: string;
};

async function fetchCatalogueTab(
  tab: "movie" | "series" | "anime",
  limit: number,
): Promise<CatalogueEntry[]> {
  try {
    const res = await fetch(apiUrl(`/api/catalogue?tab=${tab}&offset=0&limit=${limit}`), {
      cache: "no-store",
    });
    if (!res.ok) return [];
    const data = (await res.json()) as CatalogueResponse;
    return Array.isArray(data.results) ? data.results : [];
  } catch {
    return [];
  }
}

type PanelCategoriesResponse = { categories?: { id: string; slug: string }[] };

async function fetchCategoryIds(
  kind: "movie" | "series",
  slugs: string[],
): Promise<string[]> {
  try {
    const res = await fetch(apiUrl(`/api/panel/categories?kind=${kind}`), { cache: "no-store" });
    if (!res.ok) return [];
    const data = (await res.json()) as PanelCategoriesResponse;
    const list = Array.isArray(data.categories) ? data.categories : [];
    return slugs
      .map((slug) => list.find((c) => c.slug === slug)?.id)
      .filter((id): id is string => Boolean(id));
  } catch {
    return [];
  }
}

async function fetchCatalogueCategory(
  tab: "movie" | "series",
  categoryId: string,
  limit: number,
): Promise<CatalogueEntry[]> {
  try {
    const res = await fetch(
      apiUrl(`/api/catalogue?tab=${tab}&category=${encodeURIComponent(categoryId)}&offset=0&limit=${limit}`),
      { cache: "no-store" },
    );
    if (!res.ok) return [];
    const data = (await res.json()) as CatalogueResponse;
    return Array.isArray(data.results) ? data.results : [];
  } catch {
    return [];
  }
}

/** Filmes da categoria "Lancamentos" do painel (prioridade do herói). */
async function fetchLancamentosMovies(): Promise<CatalogueEntry[]> {
  const [id] = await fetchCategoryIds("movie", ["lancamentos"]);
  if (!id) return [];
  return fetchCatalogueCategory("movie", id, 24);
}

/**
 * Top 10 de uma aba: itens das categorias de maior destaque do painel, na
 * ordem dos slugs dados — sem inventar título e sem TMDB. Completa com os
 * itens do painel em ordem quando as categorias não rendem 10. A ordem é
 * a do painel, não "mais assistidas" (o painel não manda visualizações).
 * Filmes: Lancamentos, Pedidos, Cinema. Séries: Lancamentos, Pedidos, Netflix.
 */
async function fetchTop10(
  kind: "movie" | "series",
  slugs: string[],
  fallback: CatalogueEntry[],
): Promise<CatalogueEntry[]> {
  const ids = await fetchCategoryIds(kind, slugs);
  const seen = new Set<string>();
  /* tudo25: dedup por título limpo + ano — "The K2" e "THE K2 (LEG)" são
     entradas diferentes no painel (stream_id diferente) e apareciam como
     dois itens; mesmo título limpo + mesmo ano = um só. */
  const seenTitles = new Set<string>();
  const push = (entry: CatalogueEntry): boolean => {
    if (seen.has(entry.key)) return false;
    const tk = titleKey(entry.name, entry.year);
    if (seenTitles.has(tk)) return false;
    seen.add(entry.key);
    seenTitles.add(tk);
    out.push(entry);
    return true;
  };
  const out: CatalogueEntry[] = [];
  const lists = await Promise.all(
    ids.map((id) => fetchCatalogueCategory(kind === "movie" ? "movie" : "series", id, 10)),
  );
  for (const list of lists) {
    for (const entry of list) {
      push(entry);
      if (out.length >= 10) return out;
    }
  }
  for (const entry of fallback) {
    if (out.length >= 10) break;
    push(entry);
  }
  return out.slice(0, 10);
}

/**
 * Busca o catálogo do painel para a Início. Devolve se o usuário está
 * logado e, quando sim, os dados — para a Início NUNCA cair para o
 * catálogo curado (TMDB) silenciosamente quando o painel falha: logado
 * sem painel mostra erro, não filme em inglês.
 *
 * tudo27 (item 5): em DOIS estágios — a base (filmes + séries +
 * lançamentos) primeiro, o Top 10 depois. Antes, a home esperava TUDO
 * (base + 2 Top 10, cada um com suas chamadas de categoria) antes de
 * mostrar qualquer coisa: 20–30 s de "Carregando seu catálogo…". Agora
 * o herói e as fileiras aparecem assim que a base chega, e as fileiras
 * Top 10 entram depois (a fileira some com lista vazia e aparece quando
 * os dados chegam — PanelRow/PanelTop10Row retornam null sem entradas).
 */
export async function fetchPanelHomeData(): Promise<{
  loggedIn: boolean;
  data: PanelHomeData | null;
}> {
  const base = await fetchPanelHomeBase();
  if (!base.data) return base;
  const top = await fetchPanelHomeTop10(base.data.movies, base.data.series);
  return { loggedIn: true, data: { ...base.data, ...top } };
}

/** Estágio 1 — base da home (herói + fileiras). Top 10 vem vazio. */
export async function fetchPanelHomeBase(): Promise<{
  loggedIn: boolean;
  data: PanelHomeData | null;
}> {
  const me = await fetchPanelMe();
  if (!me?.loggedIn) return { loggedIn: false, data: null };
  /* tudo26: sem buscar anime na home (a fileira saiu; a aba Anime busca
     sozinha quando aberta). Uma chamada a menos no painel = home mais rápida. */
  const [movies, series, heroMovies] = await Promise.all([
    fetchCatalogueTab("movie", 72),
    fetchCatalogueTab("series", 72),
    fetchLancamentosMovies(),
  ]);
  if (movies.length === 0 && series.length === 0) return { loggedIn: true, data: null };
  return { loggedIn: true, data: { movies, series, heroMovies, topSeries: [], topMovies: [] } };
}

/** Estágio 2 — Top 10 (filmes e séries) para completar a home. */
export async function fetchPanelHomeTop10(
  movies: CatalogueEntry[],
  series: CatalogueEntry[],
): Promise<{ topMovies: CatalogueEntry[]; topSeries: CatalogueEntry[] }> {
  const [topMovies, topSeries] = await Promise.all([
    fetchTop10("movie", ["lancamentos", "pedidos", "cinema"], movies),
    fetchTop10("series", ["lancamentos", "pedidos", "netflix"], series),
  ]);
  return { topMovies, topSeries };
}

/** URL de play do painel — exportada para o modal de detalhe (title-modal)
 * usar o mesmo destino que o cartão (tudo49). */
export function panelPlayUrl(entry: CatalogueEntry): string {
  const type = entry.panel?.type ?? entry.kind;
  const id = entry.panel?.id ?? entry.tmdbId;
  // tudo22: leva o ano do catálogo na URL — sem ele a página de detalhe
  // começava com o ano atual (2026) e piscava ao corrigir para o do painel.
  // tudo24: leva o título LIMPO ([Lançamento] e "(AAAA)" fora) — o detalhe
  // e o TMDB recebem o nome certo de primeira.
  const cleaned = cleanTitle(entry.name);
  const year = entry.year ?? cleaned.year;
  const yearParam = year ? `&year=${year}` : "";
  /* tudo51 (B4): filme pula o detalhe direto para o play — sem
     `&resume=1`, o player nascia com picked=false e o fetch do stream
     nunca rodava (o overlay "Buscando o stream…" ficava para sempre; só
     o 2º clique tocava). Série NÃO leva resume: precisa escolher o
     episódio no detalhe. "Continuar assistindo" já fazia isso. */
  const resumeParam = type === "movie" ? "&resume=1" : "";
  return appUrl(`/play/0?panel=1&type=${type}&id=${id}&title=${encodeURIComponent(cleaned.title)}${yearParam}${resumeParam}`);
}

/**
 * Cartão de pôster do painel, estilo Pobreflix: cantos arredondados e,
 * sempre visível embaixo do pôster, o título + estrela amarela com a nota.
 * (O painel não manda áudio por título, então não há selo DUBLADO/LEGENDADO
 * — mostrar um seria inventar dado.)
 */
/* tudo26: minutos restantes -> "Faltam 45 min" / "Faltam 1h05". */
function formatRemaining(seconds?: number, duration?: number): string | undefined {
  if (seconds === undefined || !duration || duration <= seconds) return undefined;
  const left = Math.max(0, Math.round((duration - seconds) / 60));
  if (left <= 0) return undefined;
  if (left >= 60) return `Faltam ${Math.floor(left / 60)}h${String(left % 60).padStart(2, "0")}`;
  return `Faltam ${left} min`;
}

export function PanelPosterCard({
  entry,
  showCaption = true,
  /* tudo26: "Continuar assistindo" — barra de progresso vermelha na base
     do pôster (estilo Netflix) + texto de onde parou. */
  progress,
  progressLabel,
  /* tudo26: URL de play custom (retomada com ?s=&e= ou &resume=1). Sem
     ela, usa a URL padrão do painel. */
  playUrl,
}: {
  entry: CatalogueEntry;
  showCaption?: boolean;
  progress?: number;
  progressLabel?: string;
  playUrl?: string;
}) {
  const router = useRouter();
  /* tudo49: o clique abre o DETALHE (modal) — o cartão logado ia direto
     para o play e o usuário nunca via a tela de detalhe (o visitante,
     com o PosterCard do TMDB, sempre viu). A retomada ("Continuar
     assistindo", que passa playUrl) continua indo direto para o play,
     no minuto/episódio certo. */
  const { openPanel, settings, progress: watchProgress } = useStore();
  /* tudoTV: só vale quando o modo TV está ativo — fora dele, todos os
     handlers de foco abaixo são no-ops e nada muda. */
  const { enabled: tvMode } = useTvMode();
  /* tudo36: só resolve o TMDB quando o card entra na tela — a home
     montava ~200 cards de uma vez e a rajada estourava o limite do TMDB
     (40 req/10s); os 429 viravam null cacheado e a prateleira "Séries"
     ficava sem ★/ano. Fora da tela, passa null (não enfileira). */
  const { ref: inViewRef, inView } = useInViewOnce<HTMLDivElement>();
  /* tudo24: dados de exibição do TMDB (capa, nota) por cima do painel —
     o cartão mostra a arte do TMDB quando há match, senão a do painel. */
  const meta: TmdbMeta | null | undefined = useTmdbMeta(
    inView
      ? {
          key: entry.key,
          title: entry.name,
          year: entry.year,
          kind: entry.kind,
          /* tudoTV4: details SÓ no modo TV — sem ele o servidor nunca
             busca o runtime e o data-tv-duration não existe (o herói
             nunca mostra duração). Fora da TV, sem custo extra. */
          details: tvMode,
        }
      : null,
  );
  /* tudo51 (K5/C6): o cleanTitle pode esvaziar o nome — usa o nome cru
     em vez de ficar vazio (a inicial virava "?"). */
  const displayName = cleanTitle(entry.name).title || entry.name.trim();
  const img = artUrl(meta?.poster ?? entry.poster);
  /* tudo58: a nota SERVIDA manda (entry.rating — nota do painel, ou a do
     TMDB pré-resolvida no servidor quando estava no cache em disco). O
     resolve do cliente só PREENCHE quando o servidor não tem nota. Antes
     era o contrário (TMDB ao vivo por cima do servidor) e o card piscava
     painel -> TMDB a cada carga fria (8.0 -> 8.2 no "Toy Story 5"): o
     servidor serve a nota do cache em disco (até 7 dias) e o cliente
     resolvia o vote_average AO VIVO — duas leituras do TMDB em momentos
     diferentes. Com a nota do servidor mandando, o valor é estável entre
     as cargas; só muda quando o cache em disco refresca (o próprio TMDB
     movendo o vote_average), nunca dentro da sessão. O K3 continua: sem
     nota em nenhuma fonte, o card fica sem ★ (nunca inventada). */
  const rating = entry.rating ?? meta?.rating;
  const year = entry.year ?? meta?.year;
  /* tudoTV2: sinopse e arte que o herói focado lê — só dados que o cartão
     já tem (painel ou TMDB resolvido); sem dado, o atributo some. */
  const synopsis = entry.overview ?? meta?.overview;
  const initial = (displayName.trim()[0] ?? "?").toUpperCase();
  /* capa morta no servidor de imagens: mostra o fallback na hora, sem
     esperar o erro de rede segurar a fileira */
  const [broken, setBroken] = useState(false);
  /* tudo25: reset quando a imagem muda — a capa quebrada do painel
     marcava broken=true e o pôster bom do TMDB, que chegava depois,
     nunca era tentado. */
  useEffect(() => setBroken(false), [img]);
  const pct = typeof progress === "number" ? Math.min(1, Math.max(0, progress)) : undefined;
  /* tudo55: o 1º clique no card às vezes não navegava (só focava/mostrava
     o hover) — o ShelfStrip, que envolve a fileira, arrasta com o mouse e
     começa a rolar com >4px de movimento, então um clique comum (a mão
     mexe alguns px entre apertar e soltar) rola a fileira e o `click`
     cai no ancestral comum em vez do botão — ou é engolido de vez
     (>8px, `swallowClick`). Não há decisão de "dois cliques" no card:
     o onClick sempre navegou; quem comia o clique era o arrasto.
     O cartão garante o próprio tap: captura o ponteiro no pointerdown
     (só mouse/caneta — o toque continua nativo, sem tocar no swipe) e
     navega no pointerup quando o ponteiro mexeu ≤10px; arrasto de
     verdade (>10px) continua sem navegar. O onClick vira fallback
     (teclado, toque e quando a captura falha) e ignora o clique que
     vem logo após o pointerup já ter navegado. Hover, modal de detalhe
     (openPanel) e retomada (playUrl) não mudam. */
  const downPos = useRef<{ x: number; y: number } | null>(null);
  const tapHandled = useRef(false);
  const tapTimer = useRef<number | null>(null);
  const go = () => {
    if (playUrl) {
      /* tudoMineTV4 (item 2): sessão derrubada só aparecia no reload —
         o toque ia para um play cuja sessão já morreu e nada acontecia.
         Revalida antes de navegar (cache de 60s em ensureSessionAlive);
         sessão encerrada → aviso imediato, sem tocar no play. */
      void ensureSessionAlive().then((alive) => {
        if (!alive) {
          window.location.replace(sessionEndedLoginUrl());
          return;
        }
        prefetchPanelStream(entry, watchProgress);
        router.push(playUrl);
      });
    } else openPanel(entry);
  };
  const onCardPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.pointerType === "touch") return;
    downPos.current = { x: e.clientX, y: e.clientY };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* sem captura o click nativo continua valendo (fallback abaixo) */
    }
  };
  const onCardPointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    const d = downPos.current;
    downPos.current = null;
    if (!d || e.pointerType === "touch") return;
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) <= 10) {
      tapHandled.current = true;
      if (tapTimer.current) window.clearTimeout(tapTimer.current);
      tapTimer.current = window.setTimeout(() => {
        tapHandled.current = false;
      }, 350);
      go();
    }
  };
  const onCardPointerCancel = () => {
    downPos.current = null;
  };
  const onCardClick = () => {
    if (tapHandled.current) {
      tapHandled.current = false;
      return;
    }
    go();
  };
  /* tudo57 (2): PRÉVIA no hover — o cartão do painel NÃO tinha prévia
     nenhuma (só o PosterCard do TMDB, em row.tsx, tinha): passar o mouse
     sobre Moana 2 / Resident Evil na home logada não abria nada. Mesma
     mecânica do PosterCard: abre com 420 ms de hover (só mouse, só com
     hoverPreviews ligado), fecha ao rolar/mudar a viewport/sair da tela,
     nunca cobre o "Assistir Agora" do herói (regra da primeira fileira)
     e mostra o backdrop NÍTIDO (tudo56 B4), sem borrão. Play toca pelo
     painel (ou pela URL de retomada, quando há); o chevron abre o
     detalhe. O modal de detalhe (title-modal.tsx) não muda. */
  const [hovered, setHovered] = useState(false);
  const showTimer = useRef<number | null>(null);
  const hideTimer = useRef<number | null>(null);
  const [preview, setPreview] = useState<{ left: number; top: number; width: number } | null>(null);
  const cardRef = useRef<HTMLButtonElement>(null);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
    return () => {
      if (showTimer.current) window.clearTimeout(showTimer.current);
      if (hideTimer.current) window.clearTimeout(hideTimer.current);
    };
  }, []);

  const closePreviewNow = useCallback(() => {
    if (showTimer.current) window.clearTimeout(showTimer.current);
    if (hideTimer.current) window.clearTimeout(hideTimer.current);
    setHovered(false);
  }, []);

  /* tudoTV: openPreview vive ANTES do efeito abaixo — o ramo de TV do
     efeito chama openPreview para reposicionar a prévia no scroll, e
     usá-lo antes da declaração quebra o tsc (TS2448). Lógica idêntica. */
  const openPreview = useCallback(() => {
    const el = cardRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const width = Math.min(Math.max(rect.width * 1.75, 300), 360, window.innerWidth - 24);
    const height = width * 1.18;
    const centered = rect.left + rect.width / 2 - width / 2;
    const left = Math.min(Math.max(centered, 12), window.innerWidth - width - 12);
    /* mesma regra do PosterCard (tudo56 B3): só vai para cima quando há
       folga real acima do card NA viewport (descontando a navbar) E o
       card não é da primeira fileira — a primeira fileira nasce logo
       abaixo do herói (80–88svh), então a prévia acima dela cairia por
       cima da sinopse e do "Assistir Agora". Nos demais casos vai para
       baixo do card; o clamp vertical garante a prévia inteira na tela. */
    const NAV_CLEARANCE = 76;
    const docTop = rect.top + window.scrollY;
    const firstRow = docTop < window.innerHeight + 120;
    const above = !firstRow && rect.top - height - 12 >= NAV_CLEARANCE;
    const top = Math.min(
      Math.max(above ? rect.top - height + 18 : rect.bottom - 12, 12),
      Math.max(window.innerHeight - height - 12, 12),
    );
    setPreview({ left, top, width });
    setHovered(true);
  }, []);

  useEffect(() => {
    if (!hovered) return;
    if (tvMode) {
      /* tudoTV (prévia no foco): no modo TV o fechamento por scroll NÃO
         vale — o motor espacial rola a fileira/página (scrollIntoView)
         DEPOIS do focus, e o scroll fecharia a prévia que o foco acabou
         de abrir. Em vez de fechar, a prévia é REPOSICIONADA a cada
         scroll/resize (o rect do focus estava desatualizado antes do
         scroll), grudada no cartão. O fechamento no modo TV é por blur
         (onCardBlur/onPreviewBlur) — quando o foco sai dos cartões. */
      const reposition = () => openPreview();
      window.addEventListener("scroll", reposition, { capture: true, passive: true });
      window.addEventListener("resize", reposition);
      return () => {
        window.removeEventListener("scroll", reposition, { capture: true });
        window.removeEventListener("resize", reposition);
      };
    }
    const onViewportChange = () => closePreviewNow();
    window.addEventListener("scroll", onViewportChange, { capture: true, passive: true });
    window.addEventListener("resize", onViewportChange);
    let observer: IntersectionObserver | null = null;
    const el = cardRef.current;
    if (el && typeof IntersectionObserver !== "undefined") {
      observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => !entry.isIntersecting)) closePreviewNow();
        },
        { threshold: 0 },
      );
      observer.observe(el);
    }
    return () => {
      window.removeEventListener("scroll", onViewportChange, { capture: true });
      window.removeEventListener("resize", onViewportChange);
      observer?.disconnect();
    };
  }, [hovered, closePreviewNow, tvMode, openPreview]);

  const scheduleOpen = (event: React.PointerEvent) => {
    /* tudoTV5 (item 2): no modo TV a prévia NÃO abre — ela cobria o
       cartão focado (só restavam finas linhas vermelhas nas bordas) e o
       herói já mostra as infos do título focado (padrão Netflix TV). O
       hover de mouse também não abre no modo TV; fora dele, nada muda. */
    if (tvMode) return;
    if (event.pointerType !== "mouse" || !settings.hoverPreviews) return;
    if (hideTimer.current) window.clearTimeout(hideTimer.current);
    if (showTimer.current) window.clearTimeout(showTimer.current);
    showTimer.current = window.setTimeout(openPreview, 420);
  };

  const scheduleClose = () => {
    if (showTimer.current) window.clearTimeout(showTimer.current);
    if (hideTimer.current) window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setHovered(false), 160);
  };

  const keepOpen = () => {
    if (hideTimer.current) window.clearTimeout(hideTimer.current);
  };

  /* tudoTV (prévia no foco): SUPRIMIDA no modo TV (tudoTV5, item 2) —
     a prévia cobria o cartão focado e o foco sumia (só finas linhas
     vermelhas nas bordas); o herói já mostra título/sinopse/nota/
     duração do título focado, que é o padrão Netflix TV. Fora do modo
     TV estes handlers não fazem nada. O blur continua fechando a prévia
     caso ela tenha aberto por outro caminho (ex.: mouse antes de o modo
     TV ativar). */
  const onCardFocus = () => {
    if (!tvMode) return;
  };
  const onCardBlur = (e: React.FocusEvent<HTMLButtonElement>) => {
    if (!tvMode) return;
    const next = e.relatedTarget as HTMLElement | null;
    if (next?.closest?.("[data-tv-preview]")) return;
    closePreviewNow();
  };
  const onPreviewBlur = (e: React.FocusEvent<HTMLDivElement>) => {
    if (!tvMode) return;
    const next = e.relatedTarget as HTMLElement | null;
    /* Voltou para o próprio cartão: o onFocus dele mantém a prévia sem
       piscar (fechar + reabrir aqui seria um flicker). Qualquer outro
       destino fecha — para outro cartão, o onFocus dele abre a sua. */
    if (next === cardRef.current) return;
    closePreviewNow();
  };

  const previewBg = artUrl(meta?.backdrop ?? meta?.poster ?? entry.backdrop ?? entry.poster);
  const previewPlayUrl = playUrl ?? panelPlayUrl(entry);

  return (
    <div ref={inViewRef} className="w-[var(--nf-card-w,186px)] shrink-0 snap-start">
      <button
        type="button"
        aria-label={displayName}
        ref={cardRef}
        /* tudoTV: o motor espacial foca o cartão por setas — tabIndex 0 +
           data-tv-card marcam o alvo (o CSS do modo TV dá zoom/borda no
           :focus-visible). onFocus abre a prévia no modo TV; fora dele,
           foco por Tab/teclado não abre nada. */
        tabIndex={0}
        data-tv-card
        /* tudoTV2: atributos que o motor de foco lê para alimentar o herói
           focado — todos de dados que o cartão já tem; sem dado, o React
           omite o atributo (nunca inventa sinopse/nota/duração). */
        data-tv-title={displayName}
        data-tv-synopsis={synopsis}
        data-tv-rating={rating ? rating.toFixed(1) : undefined}
        data-tv-year={year}
        data-tv-duration={meta?.runtime}
        data-tv-backdrop={previewBg}
        data-tv-key={entry.key}
        data-tv-kind={entry.kind}
        onFocus={onCardFocus}
        onBlur={onCardBlur}
        onPointerEnter={scheduleOpen}
        onPointerLeave={scheduleClose}
        onPointerDown={onCardPointerDown}
        onPointerUp={onCardPointerUp}
        onPointerCancel={onCardPointerCancel}
        onClick={onCardClick}
        className={cn(
          "group relative block w-full overflow-hidden rounded-lg bg-[#0f1220] text-left ring-1 ring-white/5 transition-[transform,box-shadow,ring] duration-300 will-change-transform",
          "aspect-[2/3] hover:z-10 hover:scale-[1.05] hover:ring-white/30 hover:shadow-[0_18px_40px_-12px_rgba(0,0,0,0.9)]",
        )}
      >
        {img && !broken ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={img}
            alt={displayName}
            loading="lazy"
            decoding="async"
            onError={() => setBroken(true)}
            className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.04]"
          />
        ) : (
          /* tudo49: placeholder quando não há capa em lugar nenhum (TMDB
             sem match + capa do painel morta/ausente). Antes era só a
             inicial + título; agora informa também o tipo e o ano, para
             o cartão continuar útil em vez de parecer quebrado. Não há
             pôster inventado: quando o TMDB resolve depois, a capa entra
             (o useEffect reseta `broken` quando `img` muda). */
          <span className="absolute inset-0 grid place-items-center bg-gradient-to-br from-[#1b2036] to-[#07080f] p-2 text-center">
            <span>
              {/* tudo51 (K5): o NOME manda no fallback, não a inicial — era
                  44px de letra vs 11px de nome e o cartão parecia "só uma
                  letra". */}
              <span className="block text-[22px] font-bold leading-none text-white/35">{initial}</span>
              <span className="mt-2 block text-[13px] font-semibold leading-tight text-white">
                {displayName}
              </span>
              <span className="mt-1 block text-[10px] font-medium uppercase tracking-[0.14em] text-white/45">
                {entry.kind === "series" ? "Série" : "Filme"}
                {year ? ` · ${year}` : ""}
              </span>
            </span>
          </span>
        )}
        {/* tudo24: o overlay do hover mostra só os metadados — o nome já
            está na legenda visível abaixo do pôster (antes aparecia duas
            vezes ao passar o mouse). */}
        <span className="pointer-events-none absolute inset-x-0 bottom-0 flex flex-col gap-1 bg-gradient-to-t from-black/95 via-black/55 to-transparent p-2 pt-10 opacity-0 transition-opacity duration-300 group-hover:opacity-100">
          <span className="flex items-center gap-1 text-[9.5px] text-white/55">
            {rating ? (
              <span className="font-semibold text-[#ffc107]">★ {rating.toFixed(1)}</span>
            ) : null}
            {year ? <span>· {year}</span> : null}
            <span>· {entry.kind === "series" ? "Série" : "Filme"}</span>
          </span>
        </span>
        {/* tudo26: barra de progresso (Netflix) — sempre visível quando há progresso */}
        {pct !== undefined && (
          <span className="absolute inset-x-0 bottom-0 z-10 h-[3px] bg-white/30">
            <span className="block h-full bg-[#22e6ff]" style={{ width: `${Math.round(pct * 100)}%` }} />
          </span>
        )}
      </button>
      {showCaption && (
        <div className="mt-2 min-w-0 px-0.5">
          {/* tudoMineTV3 (item 5): 3 linhas + degrau de tamanho no celular
              — ver captionTitleClass. */}
          <p className={captionTitleClass(displayName)}>
            {displayName}
          </p>
          <p className="mt-0.5 flex items-center gap-1 text-[12px] text-white/50">
            {rating ? (
              <span className="flex items-center gap-0.5 font-semibold text-white/75">
                <span className="text-[#ffc107]">★</span>
                {rating.toFixed(1)}
              </span>
            ) : /* tudo57 (4a): sem placeholder "★ …" pulsando — enquanto o
              resolve não chega, o lugar da nota fica vazio em vez de um
              "carregando" visível por segundos. A nota aparece resolvida
              quando chega (ou some de vez, sem ★, quando não há nota em
              nenhuma fonte — nunca inventada). */
            null}
            {year ? <span>· {year}</span> : null}
            <span>· {entry.kind === "series" ? "Série" : "Filme"}</span>
          </p>
          {progressLabel ? (
            <p className="mt-0.5 truncate text-[12px] font-medium text-white/60">
              {progressLabel}
            </p>
          ) : null}
        </div>
      )}

      {mounted &&
        createPortal(
          <AnimatePresence>
            {hovered && preview && (
              <motion.div
                initial={{ opacity: 0, scale: 0.92, y: 10 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.95, y: 6 }}
                transition={{ duration: 0.22, ease: [0.2, 0.8, 0.2, 1] }}
                onPointerEnter={keepOpen}
                onPointerLeave={scheduleClose}
                /* tudoTV: marca a prévia para o onCardBlur não fechar
                   quando o foco entra nela, e fecha quando o foco sai
                   dela para outro lugar (onPreviewBlur). data-tv-no-focus
                   (tudoTV5): o motor de foco nunca entra na prévia. */
                data-tv-preview
                data-tv-no-focus
                onBlur={onPreviewBlur}
                style={{ left: preview.left, top: preview.top, width: preview.width }}
                className="fixed z-[60] overflow-hidden rounded-md bg-[#0f1220] shadow-[0_26px_60px_-10px_rgba(0,0,0,0.95)] ring-1 ring-white/10"
              >
                <button
                  type="button"
                  onClick={() => {
                    setHovered(false);
                    openPanel(entry);
                  }}
                  className="relative block aspect-video w-full overflow-hidden text-left"
                >
                  {/* backdrop NÍTIDO (tudo56 B4): arte real, sem blur e sem
                      scale — o gradiente inferior é só para o texto ficar
                      legível. Sem arte, o fundo escuro + título continua. */}
                  {previewBg ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={previewBg}
                      alt=""
                      className="absolute inset-0 h-full w-full object-cover"
                    />
                  ) : (
                    <span className="absolute inset-0 bg-gradient-to-br from-[#1b2036] to-[#07080f]" />
                  )}
                  <span className="absolute inset-0 bg-gradient-to-t from-[#0f1220] via-[#0f1220]/25 to-transparent" />
                  <span className="relative flex h-full w-full items-end p-3">
                    <span className="block">
                      <span className="block font-display text-[19px] leading-tight tracking-wide text-white">
                        {displayName}
                      </span>
                      <span className="mt-1 flex items-center gap-2 text-[10.5px] text-white/70">
                        {rating ? (
                          <span className="font-semibold text-[#ffc107]">★ {rating.toFixed(1)}</span>
                        ) : null}
                        {year ? <span>{year}</span> : null}
                        <span>{entry.kind === "series" ? "Série" : "Filme"}</span>
                      </span>
                    </span>
                  </span>
                </button>

                <div className="flex items-center gap-2 px-3 pb-1 pt-3">
                  <button
                    type="button"
                    onClick={() => {
                      setHovered(false);
                      router.push(previewPlayUrl);
                    }}
                    aria-label={`Play ${displayName}`}
                    className="grid h-8 w-8 place-items-center rounded-full bg-white text-black transition hover:bg-white/80"
                  >
                    <PlayIcon width={14} height={14} />
                  </button>
                  <button
                    type="button"
                    aria-label="Mais informações"
                    onClick={() => {
                      setHovered(false);
                      openPanel(entry);
                    }}
                    className="ml-auto grid h-8 w-8 place-items-center rounded-full border border-white/40 text-white transition hover:border-white"
                  >
                    <ChevronDownIcon width={15} height={15} />
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 pb-3 pt-2 text-[11px] text-white/70">
                  {(meta && meta.genres.length > 0 ? meta.genres : heroGenres(entry)).map((g, i) => (
                    <span key={g} className="flex items-center gap-2">
                      {i > 0 && <span className="h-[3px] w-[3px] rounded-full bg-white/40" />}
                      {g}
                    </span>
                  ))}
                </div>
              </motion.div>
            )}
          </AnimatePresence>,
          document.body,
        )}
    </div>
  );
}

/**
 * tudo26: legenda do Top 10 — nota e ano visíveis SOB o pôster, igual às
 * outras fileiras. Fica fora do flex do numeral (o numeral alinha com a
 * base do pôster, não com a legenda): o recuo é a posição da borda
 * esquerda do pôster (numeral 64/86px − sobreposição 16/24px + padding
 * 16/24px = 64px no celular, 86px no desktop). Usa o mesmo useTmdbMeta do
 * cartão (mesma chave = cache compartilhado, sem chamada extra).
 */
function Top10Caption({ entry }: { entry: CatalogueEntry }) {
  // tudo36: gate de viewport — mesmo motivo do PanelPosterCard.
  const { ref: inViewRef, inView } = useInViewOnce<HTMLDivElement>();
  const meta: TmdbMeta | null | undefined = useTmdbMeta(
    inView
      ? {
          key: entry.key,
          title: entry.name,
          year: entry.year,
          kind: entry.kind,
        }
      : null,
  );
  const displayName = cleanTitle(entry.name).title || entry.name.trim();
  /* tudo58: igual ao PanelPosterCard — a nota servida manda, o TMDB só
     preenche quando ela falta (ver o comentário lá). */
  const rating = entry.rating ?? meta?.rating;
  const year = entry.year ?? meta?.year;
  return (
    <div ref={inViewRef} className="ml-16 mt-2 w-[var(--nf-card-w,240px)] min-w-0 px-0.5 md:ml-[86px]">
      {/* tudoMineTV3 (item 5): 3 linhas + degrau de tamanho no celular — ver captionTitleClass. */}
      <p className={captionTitleClass(displayName)}>
        {displayName}
      </p>
      <p className="mt-0.5 flex items-center gap-1 text-[12px] text-white/50">
        {rating ? (
          <span className="flex items-center gap-0.5 font-semibold text-white/75">
            <span className="text-[#ffc107]">★</span>
            {rating.toFixed(1)}
          </span>
        ) : /* tudo57 (4a): sem placeholder "★ …" — ver PanelPosterCard. */
        null}
        {year ? <span>· {year}</span> : null}
        <span>· {entry.kind === "series" ? "Série" : "Filme"}</span>
      </p>
    </div>
  );
}

function PanelRow({
  id,
  title,
  hint,
  href,
  entries,
}: {
  id: string;
  title: string;
  hint?: string;
  href: string;
  entries: CatalogueEntry[];
}) {
  if (entries.length === 0) return null;
  return (
    <section data-tv-row={id} className="row-shell nf-rise group/row relative py-3 md:py-4">
      <div className="mb-2 flex items-baseline gap-3 px-4 md:px-12">
        <h2 className="text-[17px] font-semibold tracking-wide text-[#f2f4ff] transition-colors hover:text-white md:text-[21px]">
          {title}
        </h2>
        {hint && (
          <span className="hidden text-[11px] uppercase tracking-[0.16em] text-white/35 sm:block">
            {hint}
          </span>
        )}
        <Link
          href={href}
          data-tv-explore
          className="ml-auto flex items-center gap-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#22e6ff] transition-all duration-300"
        >
          Ver tudo
          <ChevronRightIcon width={14} height={14} />
        </Link>
      </div>
      <ShelfStrip label={title}>
        {entries.map((entry) => (
          <div key={entry.key} className="snap-start">
            <PanelPosterCard entry={entry} />
          </div>
        ))}
      </ShelfStrip>
    </section>
  );
}

/**
 * Top 10 do painel, estilo Netflix: número grande ao lado de cada capa
 * (mesmo visual .rank-numeral do Top 10 de filmes). A ordem é a do painel
 * — não é "mais assistidas", o painel não manda visualizações. Clique abre
 * o detalhe do título (tudo49); o play — na série, com o seletor de
 * temporada/episódio — fica dentro do modal.
 */
function PanelTop10Row({
  title,
  href,
  entries,
}: {
  title: string;
  href: string;
  entries: CatalogueEntry[];
}) {
  if (entries.length === 0) return null;
  /* tudoMineTV3 (item 4): nf-top10 — o pôster do Top 10 tem largura
     própria no celular (ver globals.css): com o --nf-card-w do celular
     o próximo pôster aparecia ~59px; com 100vw − 224px o peek passa a
     ser 48px por construção. */
  return (
    <section data-tv-row={title} className="row-shell nf-top10 nf-rise group/row relative py-3 md:py-4">
      <div className="mb-2 flex items-baseline gap-3 px-4 md:px-12">
        <h2 className="text-[17px] font-semibold tracking-wide text-[#f2f4ff] transition-colors hover:text-white md:text-[21px]">
          {title}
        </h2>
        <span className="hidden text-[11px] uppercase tracking-[0.16em] text-white/35 sm:block">
          em destaque no seu servidor
        </span>
        <Link
          href={href}
          data-tv-explore
          className="ml-auto flex items-center gap-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#22e6ff] transition-all duration-300"
        >
          Ver tudo
          <ChevronRightIcon width={14} height={14} />
        </Link>
      </div>
      <ShelfStrip label={title}>
        {entries.map((entry, i) => (
          /* tudo25: respiro maior à esquerda — o "1" gigante continuava
             cortado na borda; o pl-2 do tudo24 não bastou. Junto com o
             scroll-pl do ShelfStrip e as setas flutuantes, o numeral
             inteiro fica visível. */
          <div key={entry.key} className="snap-start">
            <div className="relative flex items-end pl-4 md:pl-6">
              <span
                aria-hidden
                className="rank-numeral pointer-events-none -mr-4 w-[64px] shrink-0 select-none text-[92px] md:-mr-6 md:w-[86px] md:text-[122px]"
              >
                {i + 1}
              </span>
              <PanelPosterCard entry={entry} showCaption={false} />
            </div>
            <Top10Caption entry={entry} />
          </div>
        ))}
      </ShelfStrip>
    </section>
  );
}

/**
 * tudoMineTV: "Continuar assistindo" em cartões PAISAGEM, igual ao
 * "Assistidos recentemente" do MineTV — backdrop 16:9 (292px), título
 * 14px em negrito + subtítulo 11–12px embaixo, barra de progresso na
 * base da imagem. A arte vem do TMDB (mesmo resolve do PanelPosterCard
 * — a entrada de retomada não traz capa) e o clique continua indo
 * DIRETO ao play (retomada, como a Netflix): o modal não sabe o
 * episódio/minuto de retomada da série. O tap com captura de ponteiro
 * é o mesmo do PanelPosterCard (o arrasto da fileira engole cliques).
 */
function PanelContinueCard({
  entry,
  progress,
  progressLabel,
  playUrl,
}: {
  entry: CatalogueEntry;
  progress?: number;
  progressLabel?: string;
  playUrl: string;
}) {
  const router = useRouter();
  const { progress: watchProgress } = useStore();
  const { ref: inViewRef, inView } = useInViewOnce<HTMLDivElement>();
  const meta: TmdbMeta | null | undefined = useTmdbMeta(
    inView
      ? { key: entry.key, title: entry.name, year: entry.year, kind: entry.kind }
      : null,
  );
  const displayName = cleanTitle(entry.name).title || entry.name.trim();
  const img = artUrl(meta?.backdrop ?? meta?.poster ?? entry.backdrop ?? entry.poster);
  const pct = typeof progress === "number" ? Math.min(1, Math.max(0, progress)) : undefined;
  const downPos = useRef<{ x: number; y: number } | null>(null);
  const tapHandled = useRef(false);
  const tapTimer = useRef<number | null>(null);
  const go = () => {
    /* tudoMineTV4 (item 2): ver o comentário no go() do PanelPosterCard. */
    void ensureSessionAlive().then((alive) => {
      if (!alive) {
        window.location.replace(sessionEndedLoginUrl());
        return;
      }
      prefetchPanelStream(entry, watchProgress);
      router.push(playUrl);
    });
  };
  const onCardPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.pointerType === "touch") return;
    downPos.current = { x: e.clientX, y: e.clientY };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* sem captura o click nativo continua valendo (fallback abaixo) */
    }
  };
  const onCardPointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    const d = downPos.current;
    downPos.current = null;
    if (!d || e.pointerType === "touch") return;
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) <= 10) {
      tapHandled.current = true;
      if (tapTimer.current) window.clearTimeout(tapTimer.current);
      tapTimer.current = window.setTimeout(() => {
        tapHandled.current = false;
      }, 350);
      go();
    }
  };
  const onCardPointerCancel = () => {
    downPos.current = null;
  };
  const onCardClick = () => {
    if (tapHandled.current) {
      tapHandled.current = false;
      return;
    }
    go();
  };
  /* tudoMineTV3 (item 4): o cartão paisagem era fixo em 292px em qualquer
     largura — a 374px sobravam 34px de peek (2 inteiros + pontinha).
     min(292px, 100vw − 96px) = 278px a 374px → peek de 48px por
     construção (16px padding + 16px vão). No desktop continua 292px. */
  return (
    <div ref={inViewRef} className="w-[min(292px,calc(100vw-96px))] shrink-0 snap-start">
      <button
        type="button"
        aria-label={displayName}
        tabIndex={0}
        data-tv-card
        data-tv-title={displayName}
        data-tv-kind={entry.kind}
        data-tv-key={entry.key}
        data-tv-backdrop={img}
        onPointerDown={onCardPointerDown}
        onPointerUp={onCardPointerUp}
        onPointerCancel={onCardPointerCancel}
        onClick={onCardClick}
        className="group relative block aspect-video w-full overflow-hidden rounded-lg bg-[#0f1220] text-left ring-1 ring-white/5 transition-[transform,box-shadow,ring] duration-300 will-change-transform hover:z-10 hover:scale-[1.03] hover:ring-white/30 hover:shadow-[0_18px_40px_-12px_rgba(0,0,0,0.9)]"
      >
        {img ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={img}
            alt={displayName}
            loading="lazy"
            decoding="async"
            className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.04]"
          />
        ) : (
          <span className="absolute inset-0 grid place-items-center bg-gradient-to-br from-[#1b2036] to-[#07080f] p-2 text-center">
            <span className="text-[14px] font-bold leading-tight text-white">{displayName}</span>
          </span>
        )}
        <span className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-black/80 to-transparent" />
        {pct !== undefined && (
          <span className="absolute inset-x-0 bottom-0 z-10 h-[3px] bg-white/30">
            <span className="block h-full bg-[#22e6ff]" style={{ width: `${Math.round(pct * 100)}%` }} />
          </span>
        )}
      </button>
      <div className="mt-2 min-w-0 px-0.5">
        {/* tudoMineTV3 (item 5): 3 linhas + degrau de tamanho no celular — ver continueTitleClass. */}
        <p className={continueTitleClass(displayName)}>{displayName}</p>
        {progressLabel ? (
          <p className="mt-0.5 truncate text-[12px] text-white/50">{progressLabel}</p>
        ) : null}
      </div>
    </div>
  );
}

/**
 * tudo26: "Continuar assistindo" estilo Netflix — na home, com os títulos
 * que o cliente estava assistindo (o player salva a posição no aparelho),
 * barra de progresso vermelha embaixo do pôster e retomada exata de onde
 * parou (filme: o minuto; série: temporada/episódio + minuto). Só aparece
 * quando há algo para continuar (2%–97%). Títulos sem metadados (progresso
 * gravado antes do tudo26) não aparecem na fileira — o progresso deles
 * continua valendo para retomar quando o título é aberto.
 */
function PanelContinueRow() {
  const { progress } = useStore();
  const items = useMemo(() => {
    return Object.entries(progress)
      .filter(([, pr]) => pr.panelId && pr.name && pr.panelType !== "live" && pr.percent >= 0.02 && pr.percent < 0.97)
      .sort((a, b) => (b[1].updated ?? 0) - (a[1].updated ?? 0))
      .slice(0, 12)
      .map(([slug, pr]) => {
        const kind = pr.kind === "series" ? "series" : "movie";
        const type = pr.panelType ?? kind;
        const entry: CatalogueEntry = {
          key: slug,
          tmdbId: 0,
          kind,
          name: pr.name ?? "",
          year: pr.year,
          genres: [],
          panel: { type, id: pr.panelId ?? 0 },
        };
        const left = formatRemaining(pr.seconds, pr.duration);
        const label =
          kind === "series"
            ? `S${pr.season} E${pr.episode}${left ? ` · ${left}` : ""}`
            : (left ?? `${Math.round(pr.percent * 100)}% assistido`);
        const base = panelPlayUrl(entry);
        /* série: ?s=&e= abre o episódio certo direto; filme: o
           panelPlayUrl já leva &resume=1 e pula o detalhe. O player lê o
           progresso pelo slug e volta na posição salva. */
        const url =
          kind === "series" ? `${base}&s=${pr.season}&e=${pr.episode}` : base;
        return { entry, pr, label, url };
      });
  }, [progress]);
  if (items.length === 0) return null;
  return (
    <section data-tv-row="Continuar assistindo" className="row-shell nf-rise group/row relative py-3 md:py-4">
      <div className="mb-2 flex items-baseline gap-3 px-4 md:px-12">
        <h2 className="text-[17px] font-semibold tracking-wide text-[#f2f4ff] transition-colors hover:text-white md:text-[21px]">
          Continuar assistindo
        </h2>
        <span className="hidden text-[11px] uppercase tracking-[0.16em] text-white/35 sm:block">
          Continue de onde parou
        </span>
      </div>
      <ShelfStrip label="Continuar assistindo">
        {items.map(({ entry, pr, label, url }) => (
          <div key={entry.key} className="snap-start">
            <PanelContinueCard
              entry={entry}
              progress={pr.percent}
              progressLabel={label}
              playUrl={url}
            />
          </div>
        ))}
      </ShelfStrip>
    </section>
  );
}

const HERO_ROTATE_MS = 15000;

/** Detalhe do `tv:focus-title` que o motor de foco dispara quando o foco
 * pousa num cartão (tudoTV2) — os mesmos atributos data-tv-* do cartão. */
type TvFocusDetail = {
  key?: string;
  title?: string;
  synopsis?: string;
  rating?: number | string;
  year?: number | string;
  duration?: number | string;
  backdrop?: string;
  kind?: string;
};

/** Minutos -> "45 min" / "1h 25min" (só mostra quando há duração real). */
function formatDurationMinutes(min?: number): string | undefined {
  if (!min || min <= 0) return undefined;
  if (min >= 60) {
    const h = Math.floor(min / 60);
    const m = min % 60;
    return m > 0 ? `${h}h ${String(m).padStart(2, "0")}min` : `${h}h`;
  }
  return `${min} min`;
}

/**
 * tudoTV5 (item 4 — complemento): duração do painel em minutos, com a
 * MESMA normalização do detalhe/play (src/app/play/[tmdbId]/page.tsx
 * ~121–128): o get_vod_info devolve a duração em `info.duration_secs`
 * ou `info.duration` — número > 600 é segundos (-> min), número <= 600
 * já é minutos, string "HH:MM:SS" vira h*60+m. Sem duração válida em
 * nenhuma forma, devolve undefined (nunca inventa). O fetchPanelInfo
 * devolve o JSON cru do Xtream (`{ info, movie_data }`), então a
 * duração é lida do `info` aninhado, igual ao play e ao Player. Série
 * não tem duração no get_series_info — o fallback só é chamado para
 * filme; se um dia vier algo, a mesma normalização vale.
 */
export function normalizePanelDuration(info: Record<string, unknown> | null): number | undefined {
  if (!info) return undefined;
  const meta = (info.info ?? {}) as Record<string, unknown>;
  const rawDur = meta.duration_secs ?? meta.duration;
  if (typeof rawDur === "number" && rawDur > 0) {
    return rawDur > 600 ? Math.round(rawDur / 60) : Math.round(rawDur);
  }
  if (typeof rawDur === "string" && rawDur.includes(":")) {
    const parts = rawDur.split(":").map(Number);
    if (parts.length === 3 && parts.every(Number.isFinite)) {
      return parts[0] * 60 + parts[1];
    }
  }
  return undefined;
}

/** GET /api/panel/info + normalização acima — duração do painel em minutos. */
export async function fetchPanelDurationMinutes(
  type: "movie" | "series",
  id: number,
): Promise<number | undefined> {
  const info = await fetchPanelInfo(type, id);
  return normalizePanelDuration(info);
}

/** Herói rotativo com os filmes do painel (nunca TMDB).
 *
 * Prioridade: filmes da categoria "Lancamentos" do painel (as entradas já
 * vêm nessa ordem). Cartaz morto (fenix7 404, slackewn 403...) não entra
 * no carrossel: os cartazes dos candidatos são pré-carregados no cliente e
 * os que falham caem fora; se o slide ativo quebrar, ele sai da lista e o
 * próximo válido assume. O fallback gradiente+título fica para o caso de
 * todos os cartazes falharem — o herói nunca fica vazio.
 */
function PanelHero({ entries }: { entries: CatalogueEntry[] }) {
  const { openPanel, progress } = useStore();
  /* tudoTV4: o prefetch do título focado só vale no modo TV. */
  const { enabled: tvMode } = useTvMode();
  /* tudoTV2: herói do título focado — ouve o `tv:focus-title` do motor
     de foco e mostra o último título focado no lugar do herói rotativo;
     sem foco ainda, o herói normal. O botão Assistir abre o detalhe com
     o mesmo handler do cartão (openPanel). */
  const [focusedTitle, setFocusedTitle] = useState<TvFocusDetail | null>(null);
  useEffect(() => {
    const onFocusTitle = (event: Event) => {
      const detail = (event as CustomEvent<TvFocusDetail>).detail;
      if (!detail || typeof detail !== "object" || !detail.title) return;
      setFocusedTitle(detail);
    };
    window.addEventListener("tv:focus-title", onFocusTitle);
    return () => window.removeEventListener("tv:focus-title", onFocusTitle);
  }, []);
  /* tudoTV2: valores derivados do título focado — junto dos outros hooks,
     para nunca ficarem depois de um return condicional (o `if (!active)
     return null` abaixo). A nota só vale quando é número finito (nunca
     inventada); a duração vem em minutos do cartão. */
  const focusedRating = focusedTitle ? Number(focusedTitle.rating) : NaN;
  const focusedYear = focusedTitle
    ? typeof focusedTitle.year === "number"
      ? focusedTitle.year
      : Number(focusedTitle.year) || undefined
    : undefined;
  const focusedDuration =
    focusedTitle && focusedTitle.duration ? Number(focusedTitle.duration) : undefined;
  /* tudo24: sem filtrar por arte do painel — um título sem capa no painel
     pode ter backdrop no TMDB. O filtro de mortos vive no `slides`. */
  const candidates = useMemo(() => entries, [entries]);
  /* tudoTV2: a entrada do título focado no catálogo (para o Assistir
     abrir o detalhe dela) — depois de `candidates`, nunca antes. */
  const focusedEntry = useMemo(
    () => (focusedTitle?.key ? candidates.find((e) => e.key === focusedTitle.key) : undefined),
    [focusedTitle, candidates],
  );
  /* tudoTV5 (item 4): o herói focado NÃO pode congelar o primeiro "sem
     duração" — o `tv:focus-title` traz a duração do cartão SÓ se o
     resolve do cartão já tinha chegado quando o foco pousou (o provider
     emite uma vez por cartão); quando o cartão resolve depois, o herói
     ficava sem duração para sempre (foi o "Academia mostrou 2x e 1x não",
     "A Lista/Atlantis nunca"). O herói resolve o título focado ELE
     MESMO com details:true — a MESMA fonte do detalhe/play (TMDB
     `runtime` / `episode_run_time[0]`, via /api/tmdb-resolve) e a MESMA
     chave de cache `:d` do cartão, então é o mesmo pedido (sem chamada
     extra quando o cartão já resolveu) e o herói re-renderiza quando o
     resolve chega. Sem runtime na fonte, não mostra nada (nunca
     inventado). O valor do evento continua valendo quando já existe
     (instantâneo, sem esperar a rede). */
  const focusedMeta = useTmdbMeta(
    focusedTitle
      ? {
          key: focusedEntry?.key ?? focusedTitle.key ?? `tv-${focusedTitle.title}`,
          title: focusedTitle.title ?? "",
          year: focusedYear,
          kind: focusedEntry?.kind ?? (focusedTitle.kind === "series" ? "series" : "movie"),
          details: true,
        }
      : null,
  );
  /* tudoTV5 (item 4 — complemento): fallback da duração no painel para
     o herói focado — mesma regra do detalhe/play (`meta?.runtime ??
     panelDuration`). Busca o painel SÓ quando o TMDB já resolveu sem
     runtime (sem ele, nada muda e não há chamada extra no caso comum);
     sem entrada do painel (título focado fora do catálogo do herói) não
     há id para buscar e nada é inventado. Só filme: série não tem
     duração no get_series_info. */
  const [focusedPanelDuration, setFocusedPanelDuration] = useState<number | undefined>(undefined);
  useEffect(() => {
    setFocusedPanelDuration(undefined);
    if (!focusedTitle || focusedMeta === undefined || focusedMeta?.runtime) return;
    if (focusedEntry?.kind !== "movie" || focusedEntry?.panel?.type !== "movie") return;
    const id = focusedEntry.panel.id;
    if (typeof id !== "number" || id <= 0) return;
    let alive = true;
    void fetchPanelDurationMinutes("movie", id).then((min) => {
      if (alive) setFocusedPanelDuration(min);
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusedTitle?.key, focusedMeta, focusedEntry]);
  /* tudoTV4: quando o `tv:focus-title` chega com um título focado,
     pré-resolve o stream dele — o aquecimento roda enquanto o usuário
     navega por setas, então o play abre quente. Só no modo TV (o evento
     só existe lá) e só com a entrada do catálogo. */
  const progressRef = useRef(progress);
  progressRef.current = progress;
  useEffect(() => {
    if (!tvMode || !focusedEntry) return;
    prefetchPanelStream(focusedEntry, progressRef.current);
  }, [tvMode, focusedEntry]);
  const [dead, setDead] = useState<ReadonlySet<string>>(new Set());
  // Pré-carrega os cartazes dos 12 primeiros candidatos e tira da lista os
  // que não carregam — sem travar a inicial: o primeiro slide aparece na
  // hora e os mortos somem quando o preload responde.
  useEffect(() => {
    let alive = true;
    for (const entry of candidates.slice(0, 12)) {
      const url = artUrl(entry.backdrop ?? entry.poster);
      if (!url) continue;
      const img = new Image();
      img.onload = () => {};
      img.onerror = () => {
        if (!alive) return;
        setDead((prev) => {
          if (prev.has(entry.key)) return prev;
          const next = new Set(prev);
          next.add(entry.key);
          return next;
        });
      };
      img.src = url;
    }
    return () => {
      alive = false;
    };
  }, [candidates]);
  /* tudo24: dados de exibição do TMDB dos 12 primeiros candidatos —
     backdrop, sinopse, nota e gêneros por cima dos dados do painel. */
  const metas = useTmdbMetas(
    candidates.slice(0, 12).map((e) => ({ key: e.key, title: e.name, year: e.year, kind: e.kind })),
  );
  const slides = useMemo(() => {
    /* Cartaz do painel morto só tira o slide da lista quando o TMDB
       também não tem nada para ele (resolvido sem match). Enquanto o
       TMDB ainda está resolvendo, o slide fica — o backdrop do TMDB
       pode salvá-lo. Sem arte em lugar nenhum, o slide sai. */
    const valid = candidates.filter((e) => {
      const resolvedNull = metas.has(e.key) && metas.get(e.key) === null;
      if (!resolvedNull) return true;
      return Boolean(e.backdrop || e.poster) && !dead.has(e.key);
    });
    // Tudo morto? Mostra o primeiro candidato com o fallback gradiente.
    return valid.length > 0 ? valid.slice(0, 6) : candidates.slice(0, 1);
  }, [candidates, dead, metas]);
  const [index, setIndex] = useState(0);

  useEffect(() => {
    if (slides.length < 2) return;
    const t = window.setTimeout(
      () => setIndex((i) => (i + 1) % slides.length),
      HERO_ROTATE_MS,
    );
    return () => window.clearTimeout(t);
  }, [index, slides.length]);

  /* tudo26: sinopse do herói com "Ler mais/Ler menos" (antes era cortada
     no meio da frase com "…" e não tinha como expandir). */
  const [heroOverviewExpanded, setHeroOverviewExpanded] = useState(false);
  useEffect(() => setHeroOverviewExpanded(false), [index, slides.length]);
  const active = slides[Math.min(index, slides.length - 1)] ?? slides[0];
  const activeMeta: TmdbMeta | null | undefined = active ? metas.get(active.key) : undefined;
  /* tudoTV5 (item 4): o herói rotativo também mostra a duração — o
     `activeMeta` acima vem SEM details (sem runtime). Resolve SÓ o slide
     ativo com details:true: mesma fonte do detalhe/play (TMDB runtime via
     /api/tmdb-resolve, mesma chave `:d` do cartão) e atualiza quando o
     resolve chega, em vez de nascer sem duração. */
  const activeDetailsMeta = useTmdbMeta(
    active
      ? { key: active.key, title: active.name, year: active.year, kind: active.kind, details: true }
      : null,
  );
  /* tudoTV5 (item 4 — complemento): fallback da duração no painel para
     o herói rotativo — mesma regra do detalhe/play (`meta?.runtime ??
     panelDuration`). Busca o painel SÓ quando o TMDB do slide ativo já
     resolveu sem runtime; o valor chega depois e o herói atualiza, sem
     congelar o primeiro "sem duração". Só filme: série não tem duração
     no get_series_info. */
  const [activePanelDuration, setActivePanelDuration] = useState<number | undefined>(undefined);
  useEffect(() => {
    setActivePanelDuration(undefined);
    if (activeDetailsMeta === undefined || activeDetailsMeta?.runtime) return;
    if (!active || active.kind !== "movie" || active.panel?.type !== "movie") return;
    const id = active.panel.id;
    if (typeof id !== "number" || id <= 0) return;
    let alive = true;
    void fetchPanelDurationMinutes("movie", id).then((min) => {
      if (alive) setActivePanelDuration(min);
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.key, activeDetailsMeta]);
  /* tudo24: cadeia de fallback do backdrop — TMDB primeiro, painel depois.
     Se uma URL quebrar, tenta a próxima; só tira o slide quando acabarem. */
  const bgCandidates = useMemo(() => {
    if (!active) return [] as string[];
    const urls = [
      activeMeta?.backdrop,
      activeMeta?.poster,
      active.backdrop,
      active.poster,
    ]
      .map((u) => (u ? artUrl(u) : undefined))
      .filter((u): u is string => Boolean(u));
    return Array.from(new Set(urls));
  }, [active, activeMeta]);
  const [bgIdx, setBgIdx] = useState(0);
  useEffect(() => setBgIdx(0), [active?.key]);
  const bg = bgCandidates[Math.min(bgIdx, bgCandidates.length - 1)];
  if (!active) return null;
  const displayName = cleanTitle(active.name).title;
  /* tudo27 (item 6): nota SÓ do TMDB — o `active.rating` do painel (8)
     aparecia antes do TMDB carregar e depois trocava para 7.6: era a
     oscilação ★8.0/★7.6 do herói. Enquanto o TMDB resolve, não mostra ★. */
  const displayRating = activeMeta?.rating;
  const displayYear = activeMeta?.year ?? active.year;
  const displayDurationText = formatDurationMinutes(activeDetailsMeta?.runtime ?? activePanelDuration);
  const displayOverview = activeMeta?.overview ?? active.overview;
  const displayGenres =
    activeMeta && activeMeta.genres.length > 0 ? activeMeta.genres : heroGenres(active);

  if (focusedTitle?.title) {
    const focusedBg =
      focusedTitle.backdrop ??
      artUrl(focusedEntry?.backdrop ?? focusedEntry?.poster);
    const openFocusedDetail = () => {
      const entry: CatalogueEntry =
        focusedEntry ??
        ({
          key: focusedTitle.key ?? `tv-${focusedTitle.title}`,
          tmdbId: 0,
          kind: focusedTitle.kind === "series" ? "series" : "movie",
          name: focusedTitle.title ?? "",
          year: focusedYear,
          genres: [],
          backdrop: focusedTitle.backdrop,
          overview: focusedTitle.synopsis,
        } satisfies CatalogueEntry);
      openPanel(entry);
    };
    /* tudoTV5 (item 4): duração instantânea do evento OU a resolvida
       pelo hook (chega depois — o herói atualiza, não congela o primeiro
       "sem duração"). Complemento: sem runtime no TMDB em nenhuma das
       duas, vale a duração do painel (mesma regra do detalhe/play).
       Sem runtime em nenhuma fonte, nada aparece. */
    const focusedDurationLive =
      focusedDuration !== undefined && Number.isFinite(focusedDuration) && focusedDuration > 0
        ? focusedDuration
        : (focusedMeta?.runtime ?? focusedPanelDuration);
    const focusedDurationText = formatDurationMinutes(focusedDurationLive);
    return (
      <section className="tv-hero tv-hero-focused relative h-[62svh] max-h-[600px] min-h-[540px] w-full overflow-hidden">
        {focusedBg && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            key={`focused-bg-${focusedTitle.key ?? focusedTitle.title}`}
            src={focusedBg}
            alt=""
            fetchPriority="high"
            className="absolute inset-0 h-full w-full object-cover"
          />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-[#07080f] via-[#07080f]/25 to-transparent" />
        {/* tudoTV4: o gradiente 100% opaco apagava a metade esquerda da
            arte (na TV e no celular — ex. Resident Evil). Suavizado: a
            arte continua visível por baixo do texto. */}
        <div className="absolute inset-0 bg-gradient-to-r from-[#07080f]/80 via-[#07080f]/30 to-transparent" />
        <div className="absolute inset-x-0 top-0 h-40 bg-gradient-to-b from-black/80 to-transparent" />
        {/* tudoMineTV2: pôster vertical do título focado, igual ao MineTV. */}
        <HeroPoster poster={focusedMeta?.poster ?? focusedEntry?.poster} />
        <div className="absolute inset-x-0 bottom-[18%] top-24 z-10 flex flex-col items-start justify-end overflow-hidden px-4 md:bottom-[21%] md:top-28 md:px-12">
          <div key={`focused-copy-${focusedTitle.key ?? focusedTitle.title}`} className="max-w-[640px]">
            <div className="mb-2 md:mb-3">
              <span className="rounded-sm bg-[#ff2bd6] px-2 py-1 text-[10px] font-bold uppercase tracking-[0.18em] text-white">
                {focusedTitle.kind === "series" ? "Série" : "Filme"}
              </span>
            </div>
            <h1 className={cn("font-display hero-title-lines leading-[0.92] tracking-[0.01em] text-white drop-shadow-[0_6px_30px_rgba(0,0,0,0.7)]", heroTitleSizeClass(focusedTitle.title))}>
              {focusedTitle.title}
            </h1>
            <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-[13px] text-white/85 md:mt-4">
              {Number.isFinite(focusedRating) ? (
                <span className="flex items-center gap-1 font-semibold text-white">
                  <span className="text-[#ffc107]">★</span>
                  {focusedRating.toFixed(1)}
                </span>
              ) : null}
              {focusedYear ? <span>{focusedYear}</span> : null}
              {focusedDurationText ? <span>{focusedDurationText}</span> : null}
            </div>
            {focusedTitle.synopsis ? (
              <p className="mt-3 max-w-[600px] text-[15px] leading-[24px] text-white/85 [text-shadow:0_2px_10px_rgba(0,0,0,0.8)] md:mt-4 md:text-[16px] md:leading-[26px]">
                {focusedTitle.synopsis}
              </p>
            ) : null}
            <div className="mt-5 flex flex-wrap items-center gap-3 md:mt-7">
              <button
                type="button"
                onClick={openFocusedDetail}
                className="focus-brand flex items-center gap-2.5 rounded-full bg-[linear-gradient(90deg,#22e6ff,#ff2bd6)] px-6 py-3 text-[15px] font-bold text-[#07080f] shadow-[0_8px_30px_rgba(34,230,255,0.35)] transition duration-200 hover:brightness-110 active:scale-[0.98]"
              >
                <span className="grid h-6 w-6 place-items-center rounded-full bg-white">
                  <PlayIcon width={12} height={12} className="text-[#07080f]" />
                </span>
                Assistir Agora
              </button>
            </div>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="tv-hero relative h-[62svh] max-h-[600px] min-h-[540px] w-full overflow-hidden">
      {bg && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key={`bg-${active.key}`}
          src={bg}
          alt=""
          fetchPriority="high"
          onError={() => {
            if (bgIdx < bgCandidates.length - 1) {
              setBgIdx((i) => i + 1);
              return;
            }
            // Acabaram as capas: tira o slide da lista e o próximo válido assume.
            setDead((prev) => {
              if (prev.has(active.key)) return prev;
              const next = new Set(prev);
              next.add(active.key);
              return next;
            });
          }}
          className="absolute inset-0 h-full w-full object-cover"
        />
      )}
      <div className="absolute inset-0 bg-gradient-to-t from-[#07080f] via-[#07080f]/25 to-transparent" />
      {/* tudoTV4: idem herói focado — gradiente suavizado, arte visível. */}
      <div className="absolute inset-0 bg-gradient-to-r from-[#07080f]/80 via-[#07080f]/30 to-transparent" />
      <div className="absolute inset-x-0 top-0 h-40 bg-gradient-to-b from-black/80 to-transparent" />

      {/* tudoMineTV2: pôster vertical do destaque, igual ao MineTV. */}
      <HeroPoster poster={activeMeta?.poster ?? active.poster} />

      {/* tudo49: mesmo teto do herói do visitante (billboard.tsx) — o bloco
          de texto é ancorado embaixo e, com título em 3 linhas, subia até
          o cabeçalho fixo e se misturava com logo/links. Título com no
          máximo 2 linhas + teto top-24/md:top-28: nada do herói pode
          pintar acima do cabeçalho. */}
      <div className="absolute inset-x-0 bottom-[18%] top-24 z-10 flex flex-col items-start justify-end overflow-hidden px-4 md:bottom-[21%] md:top-28 md:px-12">
        <div key={`copy-${active.key}`} className="max-w-[640px]">
          <div className="mb-2 md:mb-3">
            <span className="rounded-sm bg-[#ff2bd6] px-2 py-1 text-[10px] font-bold uppercase tracking-[0.18em] text-white">
              {active.kind === "series" ? "Série" : "Filme"}
            </span>
          </div>
          <h1 className={cn("font-display hero-title-lines leading-[0.92] tracking-[0.01em] text-white drop-shadow-[0_6px_30px_rgba(0,0,0,0.7)]", heroTitleSizeClass(displayName))}>
            {displayName}
          </h1>
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-[13px] text-white/85 md:mt-4">
            {displayRating ? (
              <span className="flex items-center gap-1 font-semibold text-white">
                <span className="text-[#ffc107]">★</span>
                {displayRating.toFixed(1)}
              </span>
            ) : null}
            {displayYear ? <span>{displayYear}</span> : null}
            {displayDurationText ? <span>{displayDurationText}</span> : null}
            {displayGenres.map((g) => (
              <span
                key={g}
                className="rounded-full border border-white/25 bg-black/30 px-2.5 py-0.5 text-[11px] font-medium text-white/85"
              >
                {g}
              </span>
            ))}
            <span className="hidden rounded bg-white/15 px-1.5 py-[1px] text-[10px] font-semibold uppercase tracking-[0.16em] sm:inline">
              HD
            </span>
          </div>
          {displayOverview ? (
            <div className="mt-3 max-w-[600px] md:mt-4">
              <p
                className={cn(
                  "text-[15px] leading-[24px] text-white/85 [text-shadow:0_2px_10px_rgba(0,0,0,0.8)] md:text-[16px] md:leading-[26px]",
                  /* tudoMineTV2: 3 linhas em vez de 2 — a sinopse era
                     truncada com "…" sem mostrar a frase inteira; o
                     "Ler mais" continua para sinopses longas. */
                  !heroOverviewExpanded && "line-clamp-3",
                )}
              >
                {displayOverview}
              </p>
              {displayOverview.length > 240 && (
                <button
                  type="button"
                  onClick={() => setHeroOverviewExpanded((v) => !v)}
                  className="mt-1 text-[13px] font-semibold text-white/90 underline-offset-2 hover:underline"
                >
                  {heroOverviewExpanded ? "Ler menos" : "Ler mais"}
                </button>
              )}
            </div>
          ) : null}
          <div className="mt-5 flex flex-wrap items-center gap-3 md:mt-7">
            {/* tudoTV4: antes era router.push direto — o play chegava frio
                ao player (sem modal, sem prefetch: 55 s vs ~20 s com
                modal). openPanel abre o detalhe igual ao herói focado e
                aos cartões, e o modal dispara o prefetch. */}
            <button
              type="button"
              onClick={() => openPanel(active)}
              className="focus-brand flex items-center gap-2.5 rounded-full bg-[linear-gradient(90deg,#22e6ff,#ff2bd6)] px-6 py-3 text-[15px] font-bold text-[#07080f] shadow-[0_8px_30px_rgba(34,230,255,0.35)] transition duration-200 hover:brightness-110 active:scale-[0.98]"
            >
              <span className="grid h-6 w-6 place-items-center rounded-full bg-white">
                <PlayIcon width={12} height={12} className="text-[#07080f]" />
              </span>
              Assistir Agora
            </button>
          </div>
        </div>
      </div>

      {slides.length > 1 && (
        /* tudo24: z-20 + espaço próprio — a fileira de baixo (que sobe com
           -mt) cobria as bolinhas e roubava o clique. Sem o -mt, elas ficam
           dentro do herói, clicáveis.
           tudo49: mesma correção da faixa do herói do visitante — bolinhas
           menores no mobile e mx-auto + w-max em vez de justify-center,
           para a faixa rolar a partir da primeira quando não cabe na tela. */
        <div className="absolute inset-x-0 bottom-3 z-20 flex md:bottom-5">
          <div className="no-scrollbar mx-auto flex w-max max-w-full items-center gap-2 overflow-x-auto px-4 md:gap-3">
            {slides.map((s, i) => (
              <HeroThumb
                key={s.key}
                entry={{ ...s, poster: metas.get(s.key)?.poster ?? s.poster }}
                active={i === index}
                onSelect={() => setIndex(i)}
              />
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

/**
 * Início com o conteúdo DO PAINEL: herói + Filmes + Séries vindos do
 * servidor do usuário (tudo26: a fileira de Anime saiu da home — os animes
 * continuam na aba Anime e na busca). Nenhum título do catálogo curado
 * (TMDB) aparece aqui. Minha Lista / Continuar assistindo continuam vindo
 * da loja local.
 */
export function PanelHome({ data }: { data: PanelHomeData }) {
  const { myList, profile } = useStore();
  const kids = Boolean(profile?.kids);

  const visible = useMemo(() => {
    const safe = (list: CatalogueEntry[]) =>
      kids ? list.filter((e) => e.audience === "kids") : list;
    return {
      movies: safe(data.movies),
      series: safe(data.series),
      heroMovies: safe(data.heroMovies),
      topSeries: safe(data.topSeries),
      topMovies: safe(data.topMovies),
    };
  }, [data, kids]);

  // tudo26: fileira de CAPAS DE FILMES lá embaixo, no lugar da Anime:
  // "Lançamentos" = categoria Lançamentos do próprio painel (a mesma do
  // herói, até 24 capas). Se o painel não tiver essa categoria, cai para
  // os primeiros filmes do painel ("Mais filmes") — nunca fica vazio.
  const lancamentosRow = useMemo(() => {
    if (visible.heroMovies.length > 0)
      return { title: "Lançamentos", entries: visible.heroMovies };
    return { title: "Mais filmes", entries: visible.movies.slice(0, 20) };
  }, [visible]);

  // Herói: Lançamentos do painel primeiro, depois o resto dos filmes.
  const heroEntries = useMemo(() => {
    const seen = new Set<string>();
    const out: CatalogueEntry[] = [];
    for (const entry of [...visible.heroMovies, ...visible.movies]) {
      if (seen.has(entry.key)) continue;
      seen.add(entry.key);
      out.push(entry);
    }
    return out.length > 0 ? out : visible.series;
  }, [visible]);

  return (
    <>
      <Navbar />
      <main>
        <PanelHero entries={heroEntries} />

        {/* tudo24: sem o -mt-[9vh] — a fileira subia por cima do herói e
            cobria as bolinhas circulares (o clique não chegava nelas e
            elas tampavam o topo do Top 10). As fileiras começam abaixo
            do herói; as bolinhas têm espaço próprio dentro dele. */}
        <div className="relative z-10 pb-20">
          {/* tudo26: "Continuar assistindo" LOGO ABAIXO DO HERÓI, no topo
              da home (igual à Netflix) — o cliente vê de cara quando entra.
              Só aparece quando há algo para continuar. */}
          <PanelContinueRow />
          {/* tudoGoldPlay: o ranking numerado vira "Em alta agora" (o
              selo do GoldPlay) — os números gigantes já existem
              (PanelTop10Row/.rank-numeral); só o rótulo muda. */}
          <PanelTop10Row title="Em alta agora" href={appUrl("/movies")} entries={visible.topMovies} />
          <PanelTop10Row title="Top 10 Séries" href={appUrl("/tv-shows")} entries={visible.topSeries} />

          {myList.length > 0 && (
            <ContinueRow
              slugs={myList.slice(0, 12)}
              title="Minha Lista"
              hint={`${myList.length} ${myList.length === 1 ? "título salvo" : "títulos salvos"}`}
              showProgress={false}
            />
          )}

          <PanelRow
            id="panel-movies"
            title="Filmes"
            hint={`${visible.movies.length.toLocaleString("pt-BR")} filmes do seu servidor`}
            href={appUrl("/movies")}
            entries={visible.movies}
          />
          <PanelRow
            id="panel-series"
            title="Séries"
            hint={`${visible.series.length.toLocaleString("pt-BR")} séries do seu servidor`}
            href={appUrl("/tv-shows")}
            entries={visible.series}
          />
          {/* tudo26: fileira de Anime REMOVIDA da home (títulos feios,
              "ANIME SE BEBE", "Skye Hoshi" 3x...). Os animes continuam na
              aba Anime e na busca — só não aparecem mais na home. No lugar
              dela, lá embaixo, uma fileira de CAPAS DE FILMES ("Lançamentos",
              categoria do próprio painel) — o espaço não fica vazio. */}
          <PanelRow
            id="panel-lancamentos"
            title={lancamentosRow.title}
            hint="Filmes novos do seu servidor"
            href={appUrl("/movies")}
            entries={lancamentosRow.entries}
          />
        </div>
      </main>
      <Footer />
    </>
  );
}
