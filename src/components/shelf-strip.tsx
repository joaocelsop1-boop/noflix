"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeftIcon, ChevronRightIcon } from "@/components/icons";
import { cn } from "@/lib/cn";
import { useTvMode } from "@/lib/tv-mode";

/**
 * One scrolling shelf that feels right on whatever the viewer is holding:
 *
 *   phone    → native swipe with snap points + page dots
 *   trackpad → horizontal pan (native) with the arrows as an extra
 *   mouse    → click-and-drag to pan, wheel to sweep, edge arrows, keyboard
 *
 * A drag never opens the title behind the pointer — the click that ends a pan
 * is swallowed, so dragging past a card can't fire it by accident.
 */
export function ShelfStrip({
  children,
  className,
  contentClassName,
  label,
}: {
  children: React.ReactNode;
  className?: string;
  contentClassName?: string;
  label?: string;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  /* tudoTV: só vale quando o modo TV está ativo — fora dele, o handler
     de setas abaixo se comporta exatamente como antes. */
  const { enabled: tvMode } = useTvMode();
  const [edges, setEdges] = useState({ left: false, right: false });
  const [pages, setPages] = useState({ count: 1, index: 0 });
  const drag = useRef({ active: false, startX: 0, startLeft: 0, moved: 0 });
  const swallowClick = useRef(false);
  const winListeners = useRef<{
    move: (e: PointerEvent) => void;
    up: () => void;
  } | null>(null);
  /* tudo57 (4b): listeners do arrasto na window, guardados aqui para
     remover no fim. O card faz setPointerCapture no pointerdown (tudo55)
     e o pointermove passa a ser entregue ao botão — o handler do
     scroller nem sempre recebe os movimentos e o arrasto não rolava
     nada visível. Na window os eventos chegam de qualquer jeito (a
     captura só muda o alvo, o borbulhamento até a window continua), então
     o arrasto rola a fileira de verdade mesmo com o ponteiro capturado
     pelo card. O toque continua nativo (swipe do navegador). */

  const measure = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    const count = max <= 12 ? 1 : Math.ceil(el.scrollWidth / Math.max(el.clientWidth, 1));
    setEdges({ left: el.scrollLeft > 8, right: max - el.scrollLeft > 8 });
    setPages({
      count,
      index: max <= 12 ? 0 : Math.min(count - 1, Math.round(el.scrollLeft / Math.max(el.clientWidth, 1))),
    });
  }, []);

  useEffect(() => {
    measure();
    const el = scroller.current;
    if (!el) return;
    el.addEventListener("scroll", measure, { passive: true });
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    Array.from(el.children).forEach((child) => observer.observe(child));
    return () => {
      el.removeEventListener("scroll", measure);
      observer.disconnect();
    };
  }, [measure, children]);

  const nudge = (dir: -1 | 1) => {
    const el = scroller.current;
    if (!el) return;
    el.scrollBy({ left: dir * Math.round(el.clientWidth * 0.86), behavior: "smooth" });
  };

  const jumpTo = (page: number) => {
    const el = scroller.current;
    if (!el) return;
    el.scrollTo({ left: page * el.clientWidth, behavior: "smooth" });
  };

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "touch") return; // let the browser swipe natively
    const el = scroller.current;
    if (!el) return;
    drag.current = { active: true, startX: event.clientX, startLeft: el.scrollLeft, moved: 0 };
    el.style.scrollSnapType = "none";
    el.style.scrollBehavior = "auto";
    /* tudo57 (4b): o movimento é escutado na window (ver comentário no
       topo) — o card captura o ponteiro e o onPointerMove do scroller
       pode não receber nada. */
    const onWinMove = (e: PointerEvent) => {
      const state = drag.current;
      if (!state.active || !el || e.pointerType === "touch") return;
      const dx = e.clientX - state.startX;
      state.moved = Math.max(state.moved, Math.abs(dx));
      if (state.moved > 4) el.scrollLeft = state.startLeft - dx;
    };
    const onWinUp = () => endDrag();
    window.addEventListener("pointermove", onWinMove, { passive: true });
    window.addEventListener("pointerup", onWinUp);
    window.addEventListener("pointercancel", onWinUp);
    winListeners.current = { move: onWinMove, up: onWinUp };
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const el = scroller.current;
    const state = drag.current;
    if (!state.active || !el) return;
    const dx = event.clientX - state.startX;
    state.moved = Math.max(state.moved, Math.abs(dx));
    if (state.moved > 4) el.scrollLeft = state.startLeft - dx;
  };

  const endDrag = () => {
    const listeners = winListeners.current;
    winListeners.current = null;
    if (listeners) {
      window.removeEventListener("pointermove", listeners.move);
      window.removeEventListener("pointerup", listeners.up);
      window.removeEventListener("pointercancel", listeners.up);
    }
    const el = scroller.current;
    const state = drag.current;
    if (!state.active) return;
    state.active = false;
    if (el) {
      el.style.scrollSnapType = "";
      el.style.scrollBehavior = "";
    }
    if (state.moved > 8) {
      swallowClick.current = true;
      window.setTimeout(() => {
        swallowClick.current = false;
      }, 60);
    }
  };

  const onClickCapture = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!swallowClick.current) return;
    event.preventDefault();
    event.stopPropagation();
    swallowClick.current = false;
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    /* tudoTV (reconciliação com o motor espacial): no modo TV as setas
       pertencem ao motor (TvSpatialNav, no provider) — ele move o foco
       de cartão em cartão e rola a fileira com scrollIntoView, e roda em
       captura na window, ANTES deste handler. Se a fileira também desse
       nudge (e preventDefault), o mesmo toque moveria duas vezes: o foco
       anda um cartão E a fileira salta uma página, rolando o cartão
       focado para fora da tela. No modo TV a fileira ignora as setas e
       deixa o motor mandar — sem preventDefault, sem nudge. Home/End
       continuam com a fileira (o motor não os trata). Fora do modo TV,
       nada muda. */
    if (tvMode && (event.key === "ArrowRight" || event.key === "ArrowLeft")) return;
    if (event.key === "ArrowRight") {
      event.preventDefault();
      nudge(1);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      nudge(-1);
    } else if (event.key === "Home") {
      scroller.current?.scrollTo({ left: 0, behavior: "smooth" });
    } else if (event.key === "End") {
      const el = scroller.current;
      el?.scrollTo({ left: el.scrollWidth, behavior: "smooth" });
    }
  };

  return (
    <div className={cn("group/shelf relative", className)}>
      {/* tudo25: setas flutuantes redondas, centralizadas na vertical —
          a barra de altura total cobria o numeral "1" do Top 10 sempre que
          a fileira tinha rolado um pouco. */}
      <button
        type="button"
        aria-label="Scroll left"
        onClick={() => nudge(-1)}
        disabled={!edges.left}
        className={cn(
          "absolute left-3 top-1/2 z-20 hidden h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/70 text-white opacity-0 shadow-lg ring-1 ring-white/20 backdrop-blur-md transition duration-300 hover:bg-black/90 disabled:pointer-events-none disabled:opacity-0 md:flex",
          edges.left && "pointer-events-auto group-hover/shelf:opacity-100",
        )}
      >
        <ChevronLeftIcon width={20} height={20} />
      </button>

      <button
        type="button"
        aria-label="Scroll right"
        onClick={() => nudge(1)}
        disabled={!edges.right}
        className={cn(
          "absolute right-3 top-1/2 z-20 hidden h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/70 text-white opacity-0 shadow-lg ring-1 ring-white/20 backdrop-blur-md transition duration-300 hover:bg-black/90 disabled:pointer-events-none disabled:opacity-0 md:flex",
          edges.right && "pointer-events-auto group-hover/shelf:opacity-100",
        )}
      >
        <ChevronRightIcon width={20} height={20} />
      </button>

      <div
        ref={scroller}
        role="list"
        aria-label={label}
        /* tudoTV: no modo TV o container sai da lista de candidatos do
           motor espacial (ele coleta [tabindex]:not(-1)) — um retângulo
           do tamanho da fileira inteira como alvo de foco seria um beco
           sem saída (Enter não faz nada, sem prévia). Os eventos de
           teclado dos cartões continuam borbulhando até aqui. Fora do
           modo TV, tabIndex 0 como antes. */
        tabIndex={tvMode ? -1 : 0}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onPointerLeave={endDrag}
        onClickCapture={onClickCapture}
        className={cn(
          "no-scrollbar flex snap-x snap-mandatory scroll-pl-4 items-start gap-4 overflow-x-auto overscroll-x-contain px-4 pb-6 outline-none md:cursor-grab md:gap-5 md:px-12 md:scroll-pl-12 md:snap-proximity md:active:cursor-grabbing",
          contentClassName,
        )}
      >
        {children}
      </div>

      {/* page dots — the swipe affordance on touch screens
          tudoMineTV2: o ponto visual continua pequeno (4px de altura),
          mas o botão tem 44×44px de área de toque — antes o botão ERA o
          ponto (~8–10px) e era impossível de acertar com o dedo. */}
      {pages.count > 1 && (
        <div className="mt-1 flex items-center justify-center gap-1.5 md:hidden">
          {Array.from({ length: pages.count }).map((_, index) => (
            <button
              key={index}
              type="button"
              aria-label={`Go to page ${index + 1}`}
              onClick={() => jumpTo(index)}
              className="flex h-11 min-w-11 items-center justify-center"
            >
              <span
                className={cn(
                  /* tudoMineTV3 (item 6): o BOTÃO já é 44px (h-11 min-w-11)
                     — o visual era 4px de altura e ~5px medido no teste.
                     Sobe para 6px × 8px (24px ativo) para ficar visível
                     sem deixar de ser um ponto. */
                  "block h-1.5 rounded-full transition-all duration-300",
                  index === pages.index ? "w-6 bg-white" : "w-2 bg-white/30",
                )}
              />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
