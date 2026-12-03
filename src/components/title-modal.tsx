"use client";

import { useRouter } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import { useEffect, useMemo, useRef, useState } from "react";
import { Artwork } from "@/components/artwork";
import {
  CheckIcon,
  ChevronDownIcon,
  CloseIcon,
  PlayIcon,
  PlusIcon,
  ThumbUpIcon,
} from "@/components/icons";
import { useStore } from "@/components/store";
import { PosterTile } from "@/components/row";
import { fetchPanelDurationMinutes, panelPlayUrl } from "@/components/panel-home";
import { TrailerStage, useTrailerKeys } from "@/components/trailer";
import { EpisodeStill } from "@/components/episode-still";
import { useTmdbMeta } from "@/lib/tmdb-client";
import { findPanelEquivalent, fetchPanelInfo } from "@/lib/panel";
import { useTvModeEnabled } from "@/lib/tv-mode";
import { tvHistoryPushLayer, tvHistoryRemoveLayer } from "@/lib/tv-history";
import { prefetchPanelStream } from "@/lib/stream-prefetch";
import type { CatalogueEntry } from "@/lib/catalogue";
import { artUrl } from "@/lib/img";
import { cleanTitle } from "@/lib/title-clean";
import {
  formatRuntime,
  getTitle,
  seasonsFor,
  shortMeta,
  similarTo,
} from "@/lib/catalog";
import { cn } from "@/lib/cn";

export function TitleModal() {
  const { activeSlug, openTitle, activePanel, openPanel } = useStore();
  const title = activeSlug ? getTitle(activeSlug) : undefined;

  /* tudo50: modal "fail-visible" — backdrop e cartão nascem em opacity 1
     (antes nasciam em 0 e só o animate levava a 1). Se a animação de
     entrada do framer-motion não rodar (montagem no meio da recuperação
     de uma hidratação quebrada, por ex.), o modal ficava INVISÍVEL mas
     presente: o backdrop fixed inset-0 z-80 comia todos os cliques da
     Início e nada parecia acontecer — era a home logada sem interação
     nenhuma. Nascendo visível, no pior caso o modal aparece sem o fade
     de entrada (o fade de saída continua); nunca mais fica invisível
     comendo clique. Mesma regra do backdrop do herói (billboard.tsx) e
     do princípio do globals.css ("nunca deixar algo invisível por
     depender de JS"). */
  return (
    <AnimatePresence>
      {title && <ModalBody key={title.slug} title={title} onClose={() => openTitle(null)} />}
      {activePanel && (
        <PanelModalBody key={activePanel.key} entry={activePanel} onClose={() => openPanel(null)} />
      )}
    </AnimatePresence>
  );
}

function ModalBody({
  title,
  onClose,
}: {
  title: NonNullable<ReturnType<typeof getTitle>>;
  onClose: () => void;
}) {
  const router = useRouter();
  const { inList, toggleList, toast, progress } = useStore();
  const [season, setSeason] = useState(1);
  const [showSeasons, setShowSeasons] = useState(false);
  /* tudo58 (FALHA 1): navegação em andamento — o 2º clique no Play não
     re-dispara a navegação enquanto o RSC do /play está em voo. */
  const [navigating, setNavigating] = useState(false);
  const seasons = useMemo(() => seasonsFor(title), [title]);
  const similar = useMemo(() => similarTo(title, 9), [title]);
  const saved = inList(title.slug);
  /* Netflix-style: the trailer starts on its own a beat after the card opens */
  const { videoId: trailerId, advance: nextTrailer } = useTrailerKeys(title.tmdbId, title.kind, 650);
  /* tudo55: o progresso só é lido na abertura do modal (espelho em ref,
     padrão do Player) — o prefetch dispara uma vez por título aberto. */
  const progressRef = useRef(progress);
  progressRef.current = progress;
  /* tudo55: a busca do equivalente no painel começa NA ABERTURA do modal
     (antes era só no clique do Play) — ela é o primeiro passo lento do
     play, e o Play reusa a mesma promise em vez de buscar de novo. */
  const equivalentRef = useRef<Promise<CatalogueEntry | null> | null>(null);
  useEffect(() => {
    const found = findPanelEquivalent(title.name);
    equivalentRef.current = found;
    let alive = true;
    void found.then((entry) => {
      if (!alive || !entry) return;
      prefetchPanelStream(entry, progressRef.current);
    });
    return () => {
      alive = false;
      /* tudo57 (FALHA 3): NÃO derruba o <video> de aquecimento aqui —
         fechar o modal é o caminho do play (onClose + router.push): matar
         o aquecimento no fechar abortava o download do início do vídeo e
         o Player começava do zero. Ele morre no 1º quadro do Player ou
         em 30s (MEDIA_TTL); a resolução guardada continua valendo se o
         usuário reabrir o título. */
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [title.slug]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  /* tudoTV2: o modal é uma camada do Voltar — o Back (popstate) fecha o
     modal em vez de navegar; fechar por UI/Escape só tira a camada da
     pilha (a guarda fica no topo). O Escape continua fechando direto. */
  const tvEnabled = useTvModeEnabled();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (!tvEnabled) return;
    tvHistoryPushLayer("modal-tmdb", "modal", () => onCloseRef.current());
    return () => tvHistoryRemoveLayer("modal-tmdb");
  }, [tvEnabled]);

  const current = seasons.find((s) => s.number === season) ?? seasons[0];

  /* tudo51 (A3): o Play do catálogo curado (TMDB) ia para /watch/...,
     que redireciona tudo para /browse — o botão não tocava nada. Agora
     busca o equivalente no painel e toca por lá; sem equivalente, avisa
     e NÃO navega. Série abre o episódio tocado (?s=&e=); filme pula o
     detalhe (panelPlayUrl já leva &resume=1). */
  const play = (opts?: { season?: number; episode?: number }) => {
    if (navigating) return;
    const s = opts?.season ?? 1;
    const e = opts?.episode ?? 1;
    /* tudo55: reusa a busca do equivalente que o prefetch já disparou na
       abertura do modal — sem ela, o Play buscava de novo no clique. */
    setNavigating(true);
    void (equivalentRef.current ?? findPanelEquivalent(title.name)).then((entry) => {
      if (!entry) {
        toast("Este título não está no seu servidor");
        setNavigating(false);
        return;
      }
      const url = panelPlayUrl(entry);
      /* tudo58 (FALHA 1): NÃO fecha o modal antes de navegar — a arte do
         título fica visível durante a espera do RSC do /play (o modal
         vive no AppShell e sobrevive à navegação). O Player fecha o
         modal ao montar (player.tsx). Fechar aqui deixava o intervalo
         modal → detalhe sem arte na tela. */
      router.push(title.kind === "series" ? `${url}&s=${s}&e=${e}` : url);
    });
  };

  return (
    <motion.div
      initial={{ opacity: 1 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.2 }}
      className="nf-modal-in fixed inset-0 z-[80] overflow-y-auto overscroll-contain bg-black/75 px-0 py-0 backdrop-blur-sm md:px-4 md:py-10"
      data-tv-scope="true"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={title.name}
    >
      <motion.div
        initial={{ opacity: 1, y: 34, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 20, scale: 0.97 }}
        transition={{ type: "spring", stiffness: 260, damping: 28 }}
        onClick={(e) => e.stopPropagation()}
        className="relative mx-auto w-full max-w-[880px] overflow-hidden rounded-none bg-[#0f1220] shadow-[0_40px_120px_-20px_rgba(0,0,0,0.9)] md:rounded-lg"
      >
        {/* header */}
        <div className="relative h-[300px] w-full overflow-hidden md:h-[420px]">
          <div className="absolute inset-0 scale-110 opacity-60 blur-[2px]">
            <Artwork slug={title.slug} name={title.name} kind="backdrop" accent={title.accent} priority sizes="900px" />
          </div>
          {trailerId && <TrailerStage videoId={trailerId} onFail={nextTrailer} />}
          <div className="absolute inset-0">
            <div
              className="absolute inset-0"
              style={{ background: `linear-gradient(120deg, ${title.accent}22, transparent 65%)` }}
            />
          </div>
          <div className="absolute inset-0 bg-gradient-to-t from-[#0f1220] via-[#0f1220]/30 to-transparent" />
          <div className="absolute inset-0 bg-gradient-to-r from-[#0f1220]/90 via-transparent to-transparent" />

          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar"
            className="focus-brand absolute right-4 top-4 z-20 grid h-9 w-9 place-items-center rounded-full bg-[#0f1220]/90 text-white transition hover:bg-black"
          >
            <CloseIcon width={20} height={20} />
          </button>

          <div className="absolute inset-x-0 bottom-0 z-10 p-5 md:p-9">
            <h2 className="max-w-[540px] font-display line-clamp-2 text-[clamp(1.75rem,3vw,3rem)] leading-[0.95] text-white drop-shadow-lg">
              {title.name}
            </h2>
            <div className="mt-4 flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                data-tv-primary="true"
                onClick={() => play()}
                disabled={navigating}
                className="focus-brand flex items-center gap-2 rounded-[4px] bg-white px-6 py-2.5 text-sm font-semibold text-black transition hover:bg-white/85 active:scale-[0.98] disabled:opacity-70"
              >
                <PlayIcon width={18} height={18} />
                Play
              </button>
              <button
                type="button"
                onClick={() => {
                  toggleList(title.slug);
                  toast(saved ? "Removido da Minha Lista" : "Adicionado à Minha Lista");
                }}
                aria-label={saved ? "Remover da Minha Lista" : "Adicionar à Minha Lista"}
                className={cn(
                  "focus-brand grid h-10 w-10 place-items-center rounded-full border-2 transition",
                  saved
                    ? "border-white bg-white text-black"
                    : "border-white/50 text-white hover:border-white",
                )}
              >
                {saved ? <CheckIcon width={18} height={18} /> : <PlusIcon width={18} height={18} />}
              </button>
              <button
                type="button"
                aria-label="Curtir"
                onClick={() => toast("Rated — we'll tune your recommendations")}
                className="focus-brand grid h-10 w-10 place-items-center rounded-full border-2 border-white/50 text-white transition hover:border-white"
              >
                <ThumbUpIcon width={18} height={18} />
              </button>

            </div>
          </div>
        </div>

        {/* meta + copy */}
        <div className="grid gap-6 px-5 pb-6 pt-4 md:grid-cols-[1.6fr_1fr] md:px-9">
          <div>
            <div className="flex flex-wrap items-center gap-3 text-[13px]">
              <span className="font-semibold text-[#25d366]">{title.match}% Match</span>
              <span className="text-white/80">{title.year}</span>
              <span className="rounded border border-white/40 px-1.5 py-[1px] text-[11px] uppercase text-white/80">
                {title.maturity}
              </span>
              <span className="text-white/80">
                {title.kind === "movie" ? formatRuntime(title.runtime) : `${title.seasons} Season${(title.seasons ?? 1) > 1 ? "s" : ""}`}
              </span>
              <span className="rounded bg-white/15 px-1.5 py-[1px] text-[10px] font-semibold uppercase tracking-wider text-white/80">
                HD
              </span>
            </div>
            <p className="mt-3 text-[11px] font-semibold uppercase tracking-[0.2em] text-netflix-red">
              {title.tagline}
            </p>
            <p className="mt-2 text-[14px] leading-relaxed text-[#d2d2d2]">{title.overview}</p>
          </div>

          <div className="space-y-3 text-[13px] leading-relaxed">
            <p>
              <span className="text-white/45">Cast: </span>
              <span className="text-white/85">{title.cast.join(", ")}</span>
            </p>
            <p>
              <span className="text-white/45">Creator: </span>
              <span className="text-white/85">{title.creator}</span>
            </p>
            <p>
              <span className="text-white/45">Genres: </span>
              <span className="text-white/85">{title.genres.join(", ")}</span>
            </p>
            <p>
              <span className="text-white/45">This {title.kind === "series" ? "show" : "film"} is: </span>
              <span className="text-white/85">
                {title.genres.slice(0, 2).join(", ")} · {title.maturity} rated
              </span>
            </p>
          </div>
        </div>

        {/* episodes */}
        {title.kind === "series" && seasons.length > 0 && (
          <div className="px-5 pb-2 md:px-9">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-[19px] font-semibold text-white">Episodes</h3>
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setShowSeasons((v) => !v)}
                  className="flex items-center gap-2 rounded border border-white/30 bg-black/40 px-3 py-1.5 text-[13px] text-white transition hover:border-white"
                >
                  Season {season}
                  <ChevronDownIcon width={14} height={14} />
                </button>
                <AnimatePresence>
                  {showSeasons && (
                    <motion.ul
                      initial={{ opacity: 0, y: -6 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -6 }}
                      className="absolute right-0 top-10 z-20 w-40 overflow-hidden rounded border border-white/15 bg-[#1f1f1f] py-1 text-sm shadow-2xl"
                    >
                      {seasons.map((s) => (
                        <li key={s.number}>
                          <button
                            type="button"
                            onClick={() => {
                              setSeason(s.number);
                              setShowSeasons(false);
                            }}
                            className={cn(
                              "block w-full px-4 py-2 text-left transition hover:bg-white/10",
                              s.number === season ? "text-white" : "text-white/70",
                            )}
                          >
                            Season {s.number}
                          </button>
                        </li>
                      ))}
                    </motion.ul>
                  )}
                </AnimatePresence>
              </div>
            </div>

            <ul className="divide-y divide-white/10 border-t border-white/10">
              {current?.episodes.map((ep) => (
                <li key={ep.number}>
                  <button
                    type="button"
                    onClick={() => play({ season, episode: ep.number })}
                    className="group flex w-full items-center gap-4 px-1 py-4 text-left transition hover:bg-white/[0.04]"
                  >
                    <span className="w-5 shrink-0 text-center text-sm text-white/50">{ep.number}</span>
                    <span className="relative h-12 w-[84px] shrink-0 overflow-hidden rounded bg-[#0f1220] md:h-14 md:w-[100px]">
                      <span className="absolute inset-0 opacity-90">
                        <EpisodeStill
                          tmdbId={title.tmdbId}
                          season={season}
                          episode={ep.number}
                          slug={title.slug}
                          accent={title.accent}
                          sizes="160px"
                        />
                      </span>
                      <span className="absolute inset-0 grid place-items-center bg-black/35 opacity-0 transition group-hover:opacity-100">
                        <span className="grid h-8 w-8 place-items-center rounded-full border-2 border-white text-white">
                          <PlayIcon width={12} height={12} />
                        </span>
                      </span>
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline justify-between gap-3">
                        <span className="truncate text-[13.5px] font-medium text-white">{ep.name}</span>
                        <span className="shrink-0 text-[12px] text-white/50">{ep.runtime}m</span>
                      </span>
                      <span className="mt-1 line-clamp-2 block text-[12px] leading-relaxed text-white/55">
                        {ep.overview}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* more like this */}
        <div className="px-5 pb-10 pt-6 md:px-9">
          <h3 className="mb-4 text-[19px] font-semibold text-white">Mais como este</h3>
          {/* tudo49: 1 coluna no celular estreito — 2 colunas em 390px
              espremiam pôster + texto; 3 só a partir de sm. */}
          <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 sm:grid-cols-3">
            {similar.slice(0, 6).map((s) => (
              <SimilarCard key={s.slug} slug={s.slug} />
            ))}
          </div>
        </div>

        {/* about */}
        <div className="border-t border-white/10 px-5 py-6 md:px-9">
          <h3 className="mb-3 text-[17px] font-semibold text-white">
            About <span className="font-display tracking-wide">{title.name}</span>
          </h3>
          <div className="grid gap-2 text-[13px] sm:grid-cols-2">
            <p>
              <span className="text-white/45">Director / Creator: </span>
              <span className="text-white/85">{title.creator}</span>
            </p>
            <p>
              <span className="text-white/45">Cast: </span>
              <span className="text-white/85">{title.cast.join(", ")}</span>
            </p>
            <p>
              <span className="text-white/45">Audio: </span>
              <span className="text-white/85">English, Hindi, Spanish — Audio Description available</span>
            </p>
            <p>
              <span className="text-white/45">Subtitles: </span>
              <span className="text-white/85">English, اردو, हिन्दी, Español</span>
            </p>
          </div>
          <p className="mt-4 text-[11px] leading-relaxed text-white/30">
            Demo project. Metadata and artwork belong to their respective owners; streaming is
            provided by the third-party CineLite embed.
          </p>
        </div>
      </motion.div>
    </motion.div>
  );
}

/**
 * tudo49: detalhe de um título DO PAINEL. O modal do TMDB (ModalBody) não
 * serve aqui: a entrada do painel não está no catálogo curado, então
 * getTitle(slug) devolveria undefined e o modal nunca abriria — era o que
 * o usuário via ao tocar num pôster logado (o clique ia direto para o
 * play, sem detalhe nenhum). O corpo usa o TMDB só como camada de
 * exibição (backdrop, sinopse, nota, gêneros — resolvidos pelo título
 * limpo + ano, igual ao cartão) e o play vai para o /play/0?panel=1 do
 * painel. Série: o seletor de temporada/episódio fica no player.
 */
function PanelModalBody({
  entry,
  onClose,
}: {
  entry: CatalogueEntry;
  onClose: () => void;
}) {
  const router = useRouter();
  const { progress } = useStore();
  /* tudo58 (FALHA 1): idem ModalBody — navegação em andamento. */
  const [navigating, setNavigating] = useState(false);
  /* tudo55: o alvo do "Assistir Agora" já é conhecido na abertura (a
     entrada do painel está na mão): resolve o stream agora — filme, ou
     série em S01E01 (tudo57: o detalhe toca o 1º episódio, não o de
     retomada) — e aquece o início do vídeo, para o play ser instantâneo
     no clique. Fecha sem tocar: o aquecimento vive até o 1º quadro do
     Player ou 30s; a resolução guardada continua valendo se o usuário
     reabrir o título. */
  const progressRef = useRef(progress);
  progressRef.current = progress;
  useEffect(() => {
    prefetchPanelStream(entry, progressRef.current);
    /* tudo57 (FALHA 3): sem discardPrefetchMedia() no fechar — ver
       ModalBody: o aquecimento sobrevive à navegação para o player e
       morre no 1º quadro ou em 30s (MEDIA_TTL). */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry.key]);
  /* tudoTV5 (item 4): details:true — SEM ele o runtime nunca vinha
     (o modal pedia o meta sem detalhe) e o modal nunca mostrava duração,
     mesmo com o detalhe/play mostrando ("83min"/"100min"/"94min"). Com
     details:true, é a MESMA fonte do detalhe/play: TMDB `runtime`
     (filme) / `episode_run_time[0]` (série) via /api/tmdb-resolve, mesma
     chave `:d` do cartão — sem runtime na fonte, não mostra nada. */
  const meta = useTmdbMeta({ key: entry.key, title: entry.name, year: entry.year, kind: entry.kind, details: true });
  /* tudoTV5 (item 4 — complemento): fallback da duração no painel —
     o detalhe/play usa `meta?.runtime ?? panelDuration` (get_vod_info)
     e o modal usava SÓ o TMDB: um filme sem runtime no TMDB mas com
     duração no painel mostrava duração no play e nada no modal. Busca o
     painel SÓ quando o TMDB já resolveu sem runtime (sem ele, nada muda
     e não há chamada extra no caso comum); sem runtime em nenhuma fonte,
     não mostra nada (nunca inventado). Só filme: série não tem duração
     no get_series_info. */
  const [panelDuration, setPanelDuration] = useState<number | undefined>(undefined);
  useEffect(() => {
    setPanelDuration(undefined);
    if (meta === undefined || meta?.runtime) return;
    if (entry.kind !== "movie" || entry.panel?.type !== "movie") return;
    const id = entry.panel?.id;
    if (typeof id !== "number" || id <= 0) return;
    let alive = true;
    void fetchPanelDurationMinutes("movie", id).then((min) => {
      if (alive) setPanelDuration(min);
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry.key, meta]);
  const displayName = cleanTitle(entry.name).title;
  const year = entry.year ?? meta?.year;
  /* tudo52 (K3): TMDB quando há, catálogo (pré-resolvido ou painel)
     quando não há — ver PanelPosterCard. */
  const rating = meta?.rating ?? entry.rating;
  const runtime = meta?.runtime ?? panelDuration;
  const overview = meta?.overview ?? entry.overview;
  const genres = meta && meta.genres.length > 0 ? meta.genres : [];
  /* tudo53 (GAP 3): a imagem do cabeçalho NÃO pode trocar no meio do
     carregamento. Antes, `bg` era a arte do painel na montagem e virava a
     arte do TMDB quando o meta resolvia (~120ms de debounce + rede): o
     navegador descartava a imagem antiga na hora e a nova ainda estava
     baixando — o cabeçalho apagava para o gradiente escuro e a imagem
     nova entrava de supetão. Era a piscada que acontecia em TODO filme
     (não depende do título: todo clique resolve o meta depois de abrir).
     Agora a troca só acontece DEPOIS do preload: o modal nasce com a
     arte do painel e a do TMDB assume já carregada, sem quadro em branco.
     Se o preload falhar, fica a arte do painel (fail open, sem piscar). */
  const targetBg = artUrl(meta?.backdrop ?? meta?.poster ?? entry.backdrop ?? entry.poster);
  const [shownBg, setShownBg] = useState<string | undefined>(() =>
    artUrl(entry.backdrop ?? entry.poster),
  );
  useEffect(() => {
    if (!targetBg || targetBg === shownBg) return;
    let alive = true;
    const img = new Image();
    img.onload = () => {
      if (alive) setShownBg(targetBg);
    };
    img.onerror = () => {
      /* arte do TMDB morta: mantém a do painel, sem trocar para nada. */
    };
    img.src = targetBg;
    return () => {
      alive = false;
    };
  }, [targetBg, shownBg]);
  const bg = shownBg;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  /* tudoTV2: idem ModalBody — o modal do painel também é camada do Voltar. */
  const tvEnabled = useTvModeEnabled();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (!tvEnabled) return;
    tvHistoryPushLayer("modal-panel", "modal", () => onCloseRef.current());
    return () => tvHistoryRemoveLayer("modal-panel");
  }, [tvEnabled]);

  /* tudoTV2 (rapidez — lista de episódios): o get_series_info é o
     gargalo (o painel Xtream devolve a árvore inteira de temporadas e
     episódios e demora segundos; o Player só mostra os episódios quando
     o fetchPanelInfo dele resolve). Aquece o cache do servidor (10 min,
     compartilhado com /api/panel/info e /api/stream) NA ABERTURA do
     modal — enquanto o usuário lê a sinopse, a busca já roda; quando ele
     toca em "Assistir Agora", o Player lê do cache em vez de pagar a
     viagem de novo. Fire-and-forget: sem ele, nada muda. */
  useEffect(() => {
    if (entry.kind !== "series" || entry.panel?.type !== "series") return;
    const id = entry.panel?.id;
    if (typeof id !== "number") return;
    void fetchPanelInfo("series", id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry.key]);

  const play = () => {
    if (navigating) return;
    setNavigating(true);
    /* tudo58 (FALHA 1): NÃO fecha o modal antes de navegar — a arte do
       título fica visível durante a espera do RSC do /play (série: o
       detalhe espera get_series_info + TMDB). O Player fecha o modal ao
       montar (player.tsx). */
    router.push(panelPlayUrl(entry));
  };

  return (
    <motion.div
      initial={{ opacity: 1 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.2 }}
      className="nf-modal-in fixed inset-0 z-[80] overflow-y-auto overscroll-contain bg-black/75 px-0 py-0 backdrop-blur-sm md:px-4 md:py-10"
      data-tv-scope="true"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={displayName}
    >
      <motion.div
        initial={{ opacity: 1, y: 34, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 20, scale: 0.97 }}
        transition={{ type: "spring", stiffness: 260, damping: 28 }}
        onClick={(e) => e.stopPropagation()}
        className="relative mx-auto w-full max-w-[880px] overflow-hidden rounded-none bg-[#0f1220] shadow-[0_40px_120px_-20px_rgba(0,0,0,0.9)] md:rounded-lg"
      >
        {/* header */}
        <div className="relative h-[300px] w-full overflow-hidden md:h-[420px]">
          {bg ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={bg} alt="" className="absolute inset-0 h-full w-full object-cover" />
          ) : (
            <div className="absolute inset-0 bg-gradient-to-br from-[#1b2036] via-[#0f1220] to-[#07080f]" />
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-[#0f1220] via-[#0f1220]/30 to-transparent" />
          <div className="absolute inset-0 bg-gradient-to-r from-[#0f1220]/90 via-transparent to-transparent" />

          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar"
            className="focus-brand absolute right-4 top-4 z-20 grid h-9 w-9 place-items-center rounded-full bg-[#0f1220]/90 text-white transition hover:bg-black"
          >
            <CloseIcon width={20} height={20} />
          </button>

          <div className="absolute inset-x-0 bottom-0 z-10 p-5 md:p-9">
            <h2 className="max-w-[540px] font-display line-clamp-2 text-[clamp(1.75rem,3vw,3rem)] leading-[0.95] text-white drop-shadow-lg">
              {displayName}
            </h2>
            <div className="mt-3 flex flex-wrap items-center gap-3 text-[13px] text-white/85">
              {rating ? (
                <span className="flex items-center gap-1 font-semibold text-white">
                  <span className="text-[#ffc107]">★</span>
                  {rating.toFixed(1)}
                </span>
              ) : null}
              {year ? <span>{year}</span> : null}
              {runtime ? <span>{formatRuntime(runtime)}</span> : null}
              <span>{entry.kind === "series" ? "Série" : "Filme"}</span>
              {genres.map((g) => (
                <span
                  key={g}
                  className="rounded-full border border-white/25 bg-black/30 px-2.5 py-0.5 text-[11px] font-medium text-white/85"
                >
                  {g}
                </span>
              ))}
              <span className="rounded bg-white/15 px-1.5 py-[1px] text-[10px] font-semibold uppercase tracking-[0.16em]">
                HD
              </span>
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                data-tv-primary="true"
                onClick={play}
                disabled={navigating}
                className="focus-brand flex items-center gap-2 rounded-[4px] bg-white px-6 py-2.5 text-sm font-semibold text-black transition hover:bg-white/85 active:scale-[0.98] disabled:opacity-70"
              >
                <PlayIcon width={18} height={18} />
                Assistir Agora
              </button>
            </div>
          </div>
        </div>

        {/* sinopse */}
        <div className="px-5 pb-8 pt-4 md:px-9">
          {overview ? (
            <p className="text-[14px] leading-relaxed text-[#d2d2d2]">{overview}</p>
          ) : (
            <p className="text-[14px] leading-relaxed text-white/50">
              Sem sinopse disponível para este título.
            </p>
          )}
          {entry.kind === "series" && (
            <p className="mt-3 text-[13px] leading-relaxed text-white/55">
              Escolha a temporada e o episódio no player.
            </p>
          )}
        </div>
      </motion.div>
    </motion.div>
  );
}

function SimilarCard({ slug }: { slug: string }) {
  const { openTitle } = useStore();
  const t = getTitle(slug);
  if (!t) return null;
  return (
    <div className="overflow-hidden rounded bg-[#232323]">
      <div className="relative aspect-video">
        <PosterTile title={t} className="absolute inset-0 h-full w-full !aspect-auto" />
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#232323] via-transparent to-transparent" />
      </div>
      <div className="p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-[13px] font-medium text-white">{t.name}</span>
          <span className="shrink-0 text-[11px] font-semibold text-[#25d366]">{t.match}%</span>
        </div>
        <p className="mt-1 text-[10.5px] text-white/45">
          {t.year} · {shortMeta(t)} · {t.maturity}
        </p>
        <p className="mt-2 line-clamp-3 text-[11.5px] leading-relaxed text-white/65">{t.overview}</p>
        <button
          type="button"
          onClick={() => openTitle(t.slug)}
          className="mt-3 w-full rounded bg-white/10 py-1.5 text-[11.5px] font-medium text-white transition hover:bg-white/20"
        >
          View details
        </button>
      </div>
    </div>
  );
}
