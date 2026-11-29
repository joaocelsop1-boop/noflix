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
 */
export function BootKiller() {
  useEffect(() => {
    const t = window.setTimeout(() => {
      const el = document.getElementById("nf-boot");
      if (el?.parentNode) el.parentNode.removeChild(el);
      document.documentElement.classList.add("nf-ready");
    }, 2100);
    return () => window.clearTimeout(t);
  }, []);
  return null;
}
