"use client";

import { useEffect } from "react";
import { fetchPanelMe } from "@/lib/panel";
import { appUrl } from "@/lib/paths";

/**
 * tudoMineTV4 (item 2, segunda parte): revalida a sessão quando a aba
 * volta a ficar visível ou ganha foco. O `me` do cliente é buscado uma
 * vez no mount — se outro aparelho entra enquanto esta aba está em
 * segundo plano, a aba volta achando que está logada. Na volta, um
 * /api/panel/me barato decide: sessão encerrada → vai direto para o
 * aviso, sem esperar o usuário tocar num cartão. Limitado a uma
 * checagem a cada 30s (não dispara a cada foco). Na própria página de
 * login não redireciona (já está lá).
 */
export function SessionWatchdog() {
  useEffect(() => {
    let lastCheck = 0;
    let inFlight = false;
    const revalidate = () => {
      const now = Date.now();
      if (inFlight || now - lastCheck < 30_000) return;
      if (window.location.pathname.endsWith("/login")) return;
      lastCheck = now;
      inFlight = true;
      void fetchPanelMe()
        .then((me) => {
          if (me && (me.sessionEnded === true || me.loggedIn === false)) {
            window.location.replace(appUrl("/login?session=ended"));
          }
        })
        .catch(() => {})
        .finally(() => {
          inFlight = false;
        });
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") revalidate();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", revalidate);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", revalidate);
    };
  }, []);
  return null;
}
