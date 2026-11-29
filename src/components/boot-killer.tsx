"use client";

import { useEffect } from "react";

/**
 * tudo27 (item 5): o splash "CinePlus" não pode ficar por cima do conteúdo
 * já carregado. O script inline do BootIntro só o tira depois de 1,5s
 * (timer fixo) ou na próxima visita da sessão — num carregamento rápido,
 * o conteúdo já estava pronto e o splash ainda cobria tudo. Este
 * componente roda na hidratação (o app já está interativo) e tira o
 * splash na hora. O timer do script continua como teto para carga lenta.
 *
 * tudo48: NÃO mata mais na hidratação — matava o splash antes do nome
 * "CinePlus" aparecer com o efeito, e ninguém via a animação. Agora
 * espera os mesmos 2,1s do script (o efeito toca até o fim) e só serve
 * de backup caso o script não tenha rodado.
 *
 * tudo54 (parte 3): 2,1s -> 1,2s, igual ao script do boot-intro e ao CSS
 * do layout — inspeção ao vivo 12:21 mediu ~5s de splash antes do login.
 * A animação foi reescalada junto, então o efeito ainda toca até o fim.
 */
export function BootKiller() {
  useEffect(() => {
    /* tudoMineTV3 (P1): marca que o React hidratou/montou. Este efeito
       SÓ roda após hidratação bem-sucedida — a sonda inline do layout
       (load + 8s) lê window.__nfHydrated e, se a flag não estiver
       marcada, grava o diagnóstico em 'nf-last-error' e recarrega
       (orçamento do reload de chunk, sem loop). Sem a flag, uma
       hidratação travada deixava a página renderizada mas sem nenhum
       handler — exatamente o sintoma "UI morta" do bug do 29/11. */
    (window as unknown as { __nfHydrated?: boolean }).__nfHydrated = true;
    const t = window.setTimeout(() => {
      /* tudo50: ESCONDER com classe, nunca remover — ver boot-intro.tsx.
         Tirar o #nf-boot do DOM por fora quebra a hidratação do React 19
         (o nó é do React; removido, o próximo carregamento hidrata com o
         nó faltando e a recuperação estoura o "Failed to execute
         'removeChild' on 'Node'" no login). A classe .nf-boot-gone
         (display:none) some com o splash do mesmo jeito, e o nó continua
         no DOM para o React hidratar em paz. */
      try {
        document.getElementById("nf-boot")?.classList.add("nf-boot-gone");
      } catch {
        /* ignore — esconder é best-effort, o CSS some com o splash sozinho */
      }
      document.documentElement.classList.add("nf-ready");
    }, 1200);
    return () => window.clearTimeout(t);
  }, []);
  return null;
}
