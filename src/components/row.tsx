"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Artwork } from "@/components/artwork";
import { ShelfStrip } from "@/components/shelf-strip";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  PlayIcon,
  PlusIcon,
  ThumbUpIcon,
} from "@/components/icons";
import { useStore } from "@/components/store";
import { findPanelEquivalent } from "@/lib/panel";
import { getTitle, shortMeta, topTen } from "@/lib/catalog";
import type { Row as RowType, Title } from "@/lib/types";
import { cn } from "@/lib/cn";
import { appUrl } from "@/lib/paths";

export function Row({ row, priority = false }: { row: RowType; priority?: boolean }) {
  const items = (row.ranked ? topTen() : row.slugs.map(getTitle).filter(Boolean)) as Title[];
  if (!items.length) return null;

  /* CSS, not framer-motion: a row must never depend on hydration or on an
     IntersectionObserver firing to become visible */
  return (
    <section data-tv-row={row.title} className="row-shell nf-rise group/row relative py-3 md:py-4">
      <div className="mb-2 flex items-baseline gap-3 px-4 md:px-12">
        <h2 className="text-[17px] font-semibold tracking-wide text-[#f2f4ff] transition-colors hover:text-white md:text-[21px]">
          {row.title}
        </h2>
        {row.hint && (
          <span className="hidden text-[11px] uppercase tracking-[0.16em] text-white/35 sm:block">
            {row.hint}
          </span>
        )}
        <Link
          href={row.ranked ? appUrl("/new-popular") : appUrl("/browse")}
          data-tv-explore
          className="ml-auto flex items-center gap-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#22e6ff] opacity-0 transition-all duration-300 group-hover/row:opacity-100"
        >
          Explorar tudo
          <ChevronRightIcon width={14} height={14} />
        </Link>
      </div>

      <ShelfStrip label={row.title}>
        {items.map((title, i) => (
          /* tudo25: no Top 10, respiro maior à esquerda — o "1" gigante
             continuava cortado na borda; o pl-2 do tudo24 não bastou. */
          <div
            key={`${row.id}-${title.slug}`}
            className={cn("snap-start", row.ranked && "pl-4 md:pl-6")}
          >
            <PosterCard
              title={title}
              rank={row.ranked ? i + 1 : undefined}
              priority={priority && i < 4}
            />
          </div>
        ))}
      </ShelfStrip>
    </section>
  );
}

export function ContinueRow({
  slugs,
  title = "Continuar assistindo",
  hint = "Continue de onde parou",
  showProgress = true,
}: {
  slugs: string[];
  title?: string;
  hint?: string;
  showProgress?: boolean;
}) {
  const items = slugs.map(getTitle).filter(Boolean) as Title[];
  const { progress } = useStore();

  if (!items.length) return null;

  /* CSS, not framer-motion: a row must never depend on hydration or on an
     IntersectionObserver firing to become visible */
  return (
    <section data-tv-row={title} className="row-shell nf-rise group/row relative py-3 md:py-4">
      <div className="mb-2 flex items-baseline gap-3 px-4 md:px-12">
        <h2 className="text-[17px] font-semibold tracking-wide text-[#f2f4ff] md:text-[21px]">
          {title}
        </h2>
        <span className="hidden text-[11px] uppercase tracking-[0.16em] text-white/35 sm:block">
          {hint}
        </span>
      </div>

      <ShelfStrip label={title}>
        {items.map((item) => {
          const p = progress[item.slug];
          const percent = p?.percent;
          const label = p
            ? item.kind === "series"
              ? `S${p.season}:E${p.episode}`
              : `${Math.round(p.percent * 100)}% assistido`
            : undefined;
          return (
            <div key={item.slug} className="snap-start">
              <PosterCard
                title={item}
                progress={showProgress ? percent : undefined}
                progressLabel={showProgress ? label : undefined}
              />
            </div>
          );
        })}
      </ShelfStrip>
    </section>
  );
}

export function PosterCard({
  title,
  rank,
  progress,
  progressLabel,
  priority,
  expand = true,
}: {
  title: Title;
  rank?: number;
  progress?: number;
  progressLabel?: string;
  priority?: boolean;
  expand?: boolean;
}) {
  const router = useRouter();
  const { openTitle, inList, toggleList, toast, settings } = useStore();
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

  /* tudo56 (B1+B2): fecha a prévia na hora — sem o delay de 160 ms do
     pointerLeave. A prévia é `fixed` com coordenadas calculadas uma só
     vez, então qualquer rolagem a deixa parada na viewport por cima de
     quem estiver lá (o herói). O listener vive só enquanto a prévia
     está aberta (efeito abaixo) e é removido no cleanup. */
  const closePreviewNow = useCallback(() => {
    if (showTimer.current) window.clearTimeout(showTimer.current);
    if (hideTimer.current) window.clearTimeout(hideTimer.current);
    setHovered(false);
  }, []);

  useEffect(() => {
    if (!hovered) return;
    const onViewportChange = () => closePreviewNow();
    window.addEventListener("scroll", onViewportChange, { capture: true, passive: true });
    window.addEventListener("resize", onViewportChange);
    /* B2: o card de origem saiu da viewport sem rolagem da janela
       (ex.: a fileira rolou na horizontal, layout mudou) — o
       IntersectionObserver pega o caso que o scroll não pega. */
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
  }, [hovered, closePreviewNow]);

  const openPreview = useCallback(() => {
    const el = cardRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const width = Math.min(Math.max(rect.width * 1.75, 300), 360, window.innerWidth - 24);
    const height = width * 1.18;
    const centered = rect.left + rect.width / 2 - width / 2;
    const left = Math.min(Math.max(centered, 12), window.innerWidth - width - 12);
    /* tudo56 (B3): nunca cobrir o herói. O herói tem 80–88svh, então a
       primeira fileira nasce logo abaixo dele: a prévia acima do card
       (regra antiga: `rect.top > height + 24`) caía com o topo dentro
       do herói, por cima da sinopse e do "Assistir Agora". Regra nova:
       só vai para cima quando há folga real acima do card NA viewport
       (descontando a navbar) E o card não é da primeira fileira — a
       primeira fileira é identificada pela posição no documento
       (herói ≈ 0,88 × viewport + cabeçalho da fileira), que não muda
       com a rolagem. Nos demais casos vai para baixo do card. O clamp
       vertical final garante a prévia inteira dentro da viewport
       (antes não havia clamp vertical: abaixo do último card ela
       estourava a borda inferior). */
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

  const scheduleOpen = (event: React.PointerEvent) => {
    if (event.pointerType !== "mouse" || !expand || !settings.hoverPreviews) return;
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

  const saved = inList(title.slug);

  /* tudo55: mesmo motivo do PanelPosterCard (ver panel-home.tsx) — o
     ShelfStrip arrasta com o mouse e um clique comum (a mão mexe alguns
     px entre apertar e soltar) rola a fileira e o `click` cai no ancestral
     comum em vez do botão, ou é engolido (>8px, `swallowClick`). O cartão
     garante o próprio tap com captura do ponteiro (só mouse/caneta; o
     toque continua nativo). O onClick vira fallback (teclado, toque e
     quando a captura falha). A prévia de hover não muda. */
  const downPos = useRef<{ x: number; y: number } | null>(null);
  const tapHandled = useRef(false);
  const tapTimer = useRef<number | null>(null);
  const go = () => openTitle(title.slug);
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

  return (
    <div className="relative">
      <div className="flex items-end">
      {rank && (
        <span
          aria-hidden
          className="rank-numeral pointer-events-none -mr-4 w-[64px] shrink-0 select-none text-[92px] md:-mr-6 md:w-[86px] md:text-[122px]"
        >
          {rank}
        </span>
      )}

      <button
        ref={cardRef}
        type="button"
        /* tudoTV5 (item 2): mesmo marcador do cartão do painel — o CSS
           do modo TV dá zoom + anel duplo no foco (antes este cartão não
           tinha marcador e o foco espacial caía nele sem destaque). */
        data-tv-card
        onPointerEnter={scheduleOpen}
        onPointerLeave={scheduleClose}
        onPointerDown={onCardPointerDown}
        onPointerUp={onCardPointerUp}
        onPointerCancel={onCardPointerCancel}
        onClick={onCardClick}
        className={cn(
          "group relative block shrink-0 snap-start overflow-hidden rounded-lg bg-[#0f1220] text-left ring-1 ring-white/5 transition-[transform,box-shadow,ring] duration-300 will-change-transform",
          "w-[var(--nf-card-w,186px)]",
          "aspect-[2/3] hover:z-10 hover:scale-[1.05] hover:ring-white/30 hover:shadow-[0_18px_40px_-12px_rgba(0,0,0,0.9)]",
        )}
      >
        <Artwork
          slug={title.slug}
          name={title.name}
          accent={title.accent}
          priority={priority}
          sizes="(max-width: 640px) 130px, (max-width: 1280px) 165px, 190px"
        />

        {title.badge && (
          <span className="absolute left-1.5 top-1.5 rounded-sm bg-[#ff2bd6] px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-[0.08em] text-white shadow">
            {title.badge}
          </span>
        )}

        {/* caption + meta — revealed on hover */}
        <span
          className={cn(
            "pointer-events-none absolute inset-x-0 bottom-0 flex flex-col gap-1 bg-gradient-to-t from-black/95 via-black/55 to-transparent p-2 pt-10 opacity-0 transition-opacity duration-300 group-hover:opacity-100",
            progress !== undefined && "pb-6",
          )}
        >
          <span className="line-clamp-2 text-[14px] font-bold leading-tight text-white poster-caption">
            {title.name}
          </span>
          <span className="text-[11px] uppercase tracking-[0.12em] text-white/55">
            {shortMeta(title)}
          </span>
        </span>

        {/* always-visible resume progress */}
        {progress !== undefined && (
          <span className="pointer-events-none absolute inset-x-2 bottom-2 flex items-center gap-1.5">
            <span className="h-[3px] flex-1 overflow-hidden rounded-full bg-white/25">
              <span
                className="block h-full rounded-full bg-netflix-red"
                style={{ width: `${Math.round(progress * 100)}%` }}
              />
            </span>
            <span className="text-[9px] font-medium uppercase tracking-wide text-white/65">
              {progressLabel}
            </span>
          </span>
        )}
      </button>
      </div>

      {/* legenda visível abaixo do pôster (estilo Pobreflix): título + ★ nota + ano
          tudoMineTV3 (item 5): 3 linhas + degrau de tamanho no celular —
          mesma regra do captionTitleClass em panel-home.tsx (duplicada
          aqui porque row.tsx não pode importar de panel-home — import
          circular). No desktop continua 1 linha. */}
      <div className={cn("mt-1.5", rank ? "ml-[48px] md:ml-[62px]" : "")}>
        <p
          className={
            title.name.length > 45
              ? "line-clamp-3 px-0.5 text-[13px] font-bold text-white/90 md:line-clamp-1 md:text-[15px]"
              : title.name.length > 30
                ? "line-clamp-3 px-0.5 text-[14px] font-bold text-white/90 md:line-clamp-1 md:text-[15px]"
                : "line-clamp-3 px-0.5 text-[15px] font-bold text-white/90 md:line-clamp-1"
          }
        >
          {title.name}
        </p>
        <p className="flex items-center gap-1.5 px-0.5 text-[12px] text-white/50">
          {title.rating > 0 && (
            <span className="font-semibold text-[#f5c518]">★ {title.rating.toFixed(1)}</span>
          )}
          {title.year > 0 && <span>{title.year}</span>}
          <span className="uppercase tracking-[0.1em]">{shortMeta(title)}</span>
        </p>
      </div>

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
                /* tudoTV5: mesma marcação da prévia do painel — o motor
                   de foco nunca entra nela (data-tv-no-focus) e o CSS do
                   modo TV nunca a deixa cobrir o cartão focado. */
                data-tv-preview
                data-tv-no-focus
                style={{ left: preview.left, top: preview.top, width: preview.width }}
                className="fixed z-[60] overflow-hidden rounded-md bg-[#0f1220] shadow-[0_26px_60px_-10px_rgba(0,0,0,0.95)] ring-1 ring-white/10"
              >
                <button
                  type="button"
                  onClick={() => {
                    setHovered(false);
                    openTitle(title.slug);
                  }}
                  className="relative block aspect-video w-full overflow-hidden text-left"
                >
                  {/* tudo56 (B4): arte NÍTIDA — o backdrop real do título, sem
                      blur e sem scale. Antes era o pôster ampliado 125% e
                      desfocado de propósito, que com imagem lenta/falha
                      virava um borrão bege sem capa nítida. O Artwork já
                      tem fallback próprio (gradiente sólido com o nome)
                      quando nenhuma fonte resolve — nada de borrão. O
                      gradiente inferior é só para o texto continuar legível
                      sobre a imagem. */}
                  <span className="absolute inset-0">
                    <Artwork
                      slug={title.slug}
                      name={title.name}
                      kind="backdrop"
                      tmdbId={title.tmdbId}
                      accent={title.accent}
                      sizes="360px"
                    />
                  </span>
                  <span className="absolute inset-0 bg-gradient-to-t from-[#0f1220] via-[#0f1220]/25 to-transparent" />
                  <span className="relative flex h-full w-full items-end p-3">
                    <span className="block">
                      <span className="block font-display text-[19px] leading-tight tracking-wide text-white">
                        {title.name}
                      </span>
                      <span className="mt-1 flex items-center gap-2 text-[10.5px] text-white/70">
                        <span className="font-semibold text-[#25d366]">{title.match}% Match</span>
                        <span className="rounded border border-white/40 px-1 text-[9px]">
                          {title.maturity}
                        </span>
                        <span>{shortMeta(title)}</span>
                      </span>
                    </span>
                  </span>
                </button>

                <div className="flex items-center gap-2 px-3 pb-1 pt-3">
                  <button
                    type="button"
                    /* tudo51 (A3): igual ao Play do modal TMDB — o /watch/...
                       redireciona para /browse e o botão não tocava nada.
                       Busca o equivalente no painel e toca por lá; sem
                       equivalente, avisa e NÃO navega. */
                    onClick={() => {
                      void findPanelEquivalent(title.name).then((entry) => {
                        if (!entry) {
                          toast("Este título não está no seu servidor");
                          return;
                        }
                        const type = entry.panel?.type ?? entry.kind;
                        const id = entry.panel?.id ?? entry.tmdbId;
                        const yearParam = entry.year ? `&year=${entry.year}` : "";
                        const resumeParam = type === "movie" ? "&resume=1" : "";
                        router.push(
                          appUrl(
                            `/play/0?panel=1&type=${type}&id=${id}&title=${encodeURIComponent(entry.name)}${yearParam}${resumeParam}`,
                          ),
                        );
                      });
                    }}
                    aria-label={`Play ${title.name}`}
                    className="grid h-8 w-8 place-items-center rounded-full bg-white text-black transition hover:bg-white/80"
                  >
                    <PlayIcon width={14} height={14} />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      toggleList(title.slug);
                      toast(saved ? "Removido da Minha Lista" : "Adicionado à Minha Lista");
                    }}
                    aria-label={saved ? "Remover da Minha Lista" : "Adicionar à Minha Lista"}
                    className={cn(
                      "grid h-8 w-8 place-items-center rounded-full border transition",
                      saved
                        ? "border-white bg-white text-black"
                        : "border-white/40 text-white hover:border-white",
                    )}
                  >
                    {saved ? <CheckIcon width={14} height={14} /> : <PlusIcon width={14} height={14} />}
                  </button>
                  <button
                    type="button"
                    aria-label="Curtir"
                    onClick={() => toast(`Vamos mostrar mais como ${title.name}`)}
                    className="grid h-8 w-8 place-items-center rounded-full border border-white/40 text-white transition hover:border-white"
                  >
                    <ThumbUpIcon width={14} height={14} />
                  </button>
                  <button
                    type="button"
                    aria-label="Mais informações"
                    onClick={() => {
                      setHovered(false);
                      openTitle(title.slug);
                    }}
                    className="ml-auto grid h-8 w-8 place-items-center rounded-full border border-white/40 text-white transition hover:border-white"
                  >
                    <ChevronDownIcon width={15} height={15} />
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 pb-3 pt-2 text-[11px] text-white/70">
                  {title.genres.slice(0, 3).map((g, i) => (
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

/** Plain tile used in dense grids (search, genre, my list, similar titles). */
export function PosterTile({ title, className }: { title: Title; className?: string }) {
  const { openTitle } = useStore();
  return (
    <button
      type="button"
      onClick={() => openTitle(title.slug)}
      className={cn(
        "group relative aspect-[2/3] w-full overflow-hidden rounded-lg bg-[#0f1220] text-left ring-1 ring-white/5 transition duration-300 will-change-transform hover:z-10 hover:scale-[1.03] hover:ring-white/40",
        className,
      )}
    >
      <Artwork slug={title.slug} name={title.name} accent={title.accent} sizes="(max-width: 768px) 30vw, 200px" />
      <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/95 via-black/50 to-transparent p-2 pt-10 opacity-0 transition duration-300 group-hover:opacity-100">
        <span className="block truncate text-[11.5px] font-semibold text-white">{title.name}</span>
        <span className="block text-[9.5px] uppercase tracking-[0.1em] text-white/55">
          {shortMeta(title)}
        </span>
      </span>
    </button>
  );
}
