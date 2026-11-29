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
      /* tudo49: el.remove() em vez de parentNode.removeChild — o removeChild
         lançava "Failed to execute 'removeChild' on 'Node'" quando o script
         inline do BootIntro (ou a hidratação) já tinha tirado o #nf-boot
         do DOM, e o erro estourava na tela de login. remove() num nó
         destacado é no-op e nunca lança; a consulta é feita na hora, sem
         guardar referência velha. */
      try {
        document.getElementById("nf-boot")?.remove();
      } catch {
        /* ignore — a remoção é best-effort, o CSS some com o splash sozinho */
      }
      document.documentElement.classList.add("nf-ready");
    }, 2100);
    return () => window.clearTimeout(t);
  }, []);
  return null;
}
