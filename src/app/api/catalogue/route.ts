import { NextResponse } from "next/server";
import {
  CATALOGUE_TARGET,
  buildCatalogue,
  hasCatalogueKey,
  isKidsEntry,
  type CatalogueEntry,
  type CatalogueTab,
} from "@/lib/catalogue";
import {
  cachedPanelCatalogue,
  enrichCatalogueEntries,
  matchesSearch,
  normText,
} from "@/lib/panel-catalogue";
import { phpMe } from "@/lib/php";

export const revalidate = 21_600;

const TABS: CatalogueTab[] = ["movie", "series", "anime"];


/**
 * tudo58 (3b): varreduras do catálogo curado em voo, por aba — a vitrine
 * do login dispara DUAS chamadas em paralelo (base + busca "moana") e cada
 * uma começava a SUA própria varredura completa do TMDB (o buildCatalogue
 * não deduplica chamadas em voo): o dobro de trabalho contra o limite do
 * TMDB e a vitrine esperando segundos a cada carga fria. Quem chega
 * enquanto uma varredura roda espera por ELA. Depois que resolve, o memo
 * do buildCatalogue (6h) responde sozinho.
 */
const catalogueInflight = new Map<string, Promise<CatalogueEntry[]>>();
function buildCatalogueShared(tab: CatalogueTab): Promise<CatalogueEntry[]> {
  const pending = catalogueInflight.get(tab);
  if (pending) return pending;
  const run = buildCatalogue(tab);
  catalogueInflight.set(tab, run);
  void run.then(
    () => catalogueInflight.delete(tab),
    () => catalogueInflight.delete(tab),
  );
  return run;
}

/**
 * GET /api/catalogue?tab=movie|series|anime&offset=0&limit=120&genre=28&kids=1&q=termo
 *
 * A prateleira de um aba, ordenada por popularidade. `total` é o tamanho da
 * prateleira inteira, `results` é a janela pedida — a interface percorre 120
 * por vez para a rolagem continuar leve no celular.
 *
 * Fonte: o catálogo do painel Xtream do usuário (filmes/séries do painel) —
 * é dele que os filmes vêm. A chave TMDB (quando houver) só alimenta as
 * CAPAS via /api/img, nunca troca o catálogo: o catálogo curado do TMDB
 * (2.500 títulos) só aparece para visitante SEM login.
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const tab = (searchParams.get("tab") ?? "movie") as CatalogueTab;
  if (!TABS.includes(tab)) {
    return NextResponse.json({ error: "unknown tab" }, { status: 400 });
  }

  const offset = Math.max(Number(searchParams.get("offset") ?? 0) || 0, 0);
  const limit = Math.min(Math.max(Number(searchParams.get("limit") ?? 120) || 120, 1), 240);
  const genre = Number(searchParams.get("genre")) || 0;
  const category = (searchParams.get("category") ?? "").trim();
  const kids = searchParams.get("kids") === "1";
  const audience = searchParams.get("audience");
  const q = normText((searchParams.get("q") ?? "").trim());

  const cookies = request.headers.get("cookie");
  // O catálogo do painel é a fonte quando há conteúdo nele — INDEPENDENTE
  // da chave TMDB. A chave só alimenta as CAPAS (via /api/img). Sem este
  // desvio, bastaria colar a chave TMDB para a rota trocar para o catálogo
  // curado do TMDB (2.500 títulos) e os 31 mil filmes do painel sumirem da
  // inicial, da busca e da prateleira. O curado só aparece para visitante
  // SEM login (demonstração); logado sem painel volta vazio (a inicial
  // mostra o erro, nunca TMDB silencioso). O phpMe só é chamado quando o
  // painel veio vazio — no caminho quente não custa nada.
  // tudo58 (falha 1): o `nf_remember` é o sinal de login — ele só existe
  // depois de um login bem-sucedido e some no logout (ver layout.tsx).
  // Com ele presente, a rota NUNCA cai no curado TMDB, mesmo com o painel
  // vazio: antes bastava a sessão PHP ter expirado (restart do backend
  // apaga as sessões em arquivo) para o phpMe responder loggedIn:false e
  // a busca/prateleira do usuário logado servir títulos do TMDB — que
  // TOCAM (o player resolve título sem painel por provedor externo, via
  // TMDB id -> IMDb id). Título fora do painel não pode aparecer nem
  // tocar: logado com painel vazio volta vazio, não curado.
  const panelEntries = await cachedPanelCatalogue(tab, cookies);
  let usePanel = panelEntries.length > 0;
  if (!usePanel && /(?:^|;\s*)nf_remember=[^;]+/.test(cookies ?? "")) {
    usePanel = true;
  } else if (!usePanel && hasCatalogueKey()) {
    const me = await phpMe(cookies);
    // phpMe null = backend fora: painel (vazio) — nunca TMDB silencioso.
    usePanel = me === null || me.loggedIn;
  }

  if (usePanel) {
    const all = panelEntries;
    let filtered = all;
    if (q) filtered = filtered.filter((entry) => matchesSearch(entry.name, q));
    if (category) filtered = filtered.filter((entry) => entry.categoryId === category);
    if (audience === "kids") filtered = filtered.filter((entry) => entry.audience === "kids" || isKidsEntry(entry));
    if (audience === "mature") filtered = filtered.filter((entry) => entry.audience === "mature");
    if (genre) filtered = filtered.filter((entry) => entry.genres.includes(genre));
    if (kids) filtered = filtered.filter(isKidsEntry);
    // tudo52 (K3): a página servida já nasce com nota/ano/capa do TMDB
    // quando o título está no cache em disco (sem chamada ao vivo).
    const results = await enrichCatalogueEntries(filtered.slice(offset, offset + limit));
    return NextResponse.json(
      {
        tab,
        total: filtered.length,
        target: filtered.length,
        offset,
        count: results.length,
        audience: audience ?? "all",
        results,
        source: "panel",
      },
      { headers: { "cache-control": "no-store" } },
    );
  }

  const all = await buildCatalogueShared(tab);
  let filtered = all;
  if (q) filtered = filtered.filter((entry) => matchesSearch(entry.name, q));
  if (audience === "kids") filtered = filtered.filter((entry) => entry.audience === "kids" || isKidsEntry(entry));
  if (audience === "mature") filtered = filtered.filter((entry) => entry.audience === "mature");
  if (genre) filtered = filtered.filter((entry) => entry.genres.includes(genre));
  if (kids) filtered = filtered.filter(isKidsEntry);

  const results = filtered.slice(offset, offset + limit);

  return NextResponse.json(
    {
      tab,
      total: filtered.length,
      target: CATALOGUE_TARGET,
      offset,
      count: results.length,
      audience: audience ?? "all",
      results,
    },
    {
      headers: {
        "cache-control": "public, s-maxage=21600, stale-while-revalidate=86400",
      },
    },
  );
}
