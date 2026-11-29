import "server-only";

import { buildCatalogue, type CatalogueEntry } from "@/lib/catalogue";
import { artUrl } from "@/lib/img";
import { cleanTitle } from "@/lib/title-clean";
import { TMDB_API_KEY, isBearerToken } from "@/lib/tmdb-key";

/**
 * Capas reais para o mural do splash (#nf-boot) — tudo55.
 *
 * A tela de login já mostra os filmes de verdade (tudo54/tudo55, via
 * /api/catalogue no cliente), mas o splash que vem ANTES dela era só a
 * marca "CinePlus" no preto. Este helper alimenta o mural do splash com
 * as MESMAS capas — a prateleira curada do TMDB que o visitante deslogado
 * já recebe — sem endpoint novo e sem buscar nada duas vezes:
 *
 *   • fonte: buildCatalogue("movie") — o mesmo builder server-side da
 *     rota /api/catalogue, com o memo em memória de 6h (e o fetch com
 *     revalidate de 6h). Quente, resolve na hora; frio, a varredura do
 *     TMDB continua em 2º plano e esquenta o memo para a próxima visita.
 *   • Moana e Moana 2 fixados em primeiro, com a MESMA regra da tela de
 *     login (título limpo exato — "Moana 2 4K" casa, "Moana: Um Mar de
 *     Aventuras" não). Aqui a lista inteira já está na mão, então o
 *     Moana é achado nela mesma, sem a segunda busca que o login faz.
 *   • as URLs passam pelo proxy /api/img (artUrl), igual ao resto do app.
 *
 * Fail open: sem chave TMDB, TMDB fora, catálogo frio ou qualquer erro →
 * [] e o boot fica o preto de sempre, sem travar a carga. O orçamento é
 * em dois estágios (tudo57): 300 ms para o memo quente, e se ele não
 * entregar, mais 700 ms para o caminho rápido de uma página do TMDB —
 * o memo quente resolve em microssegundos, então qualquer espera real
 * significa catálogo frio, e o caminho rápido resolve com 2 chamadas
 * em vez da varredura completa. Só chama quem está deslogado (o layout
 * nem chama isto quando há sessão confirmada).
 */

/** Quantos títulos da prateleira entram na base do mural (igual ao login). */
const BOOT_BASE_COUNT = 24;
/** Quantas capas o mural mostra no máximo.
 * tudo58 (3b): 20 -> 12 — primeiro lote menor: cada capa passa pelo proxy
 * /api/img (o servidor busca no TMDB antes de servir), e 20 imagens em
 * paralelo na carga fria custavam ~5 s até o mural aparecer. Com 12, a
 * grade continua cheia (as fileiras esticam — grid-auto-rows:1fr — 8
 * colunas no desktop = 2 fileiras, 4 no celular = 3) e a primeira tinta
 * chega mais rápido. As 8 da primeira fileira carregam eager/high
 * (ver boot-intro.tsx). */
const BOOT_POSTER_COUNT = 12;
/** Quanto o splash pode esperar pelo catálogo em memória antes de desistir. */
const BOOT_CATALOGUE_BUDGET_MS = 300;
/** Orçamento do caminho rápido (uma página do TMDB) quando o memo está frio. */
const BOOT_FAST_BUDGET_MS = 700;

const TMDB_ENDPOINT = "https://api.themoviedb.org/3";
const TMDB_POSTER = "https://image.tmdb.org/t/p/w342";

function tmdbKey(): string {
  return (process.env.TMDB_API_KEY ?? process.env.NEXT_PUBLIC_TMDB_API_KEY ?? TMDB_API_KEY ?? "").trim();
}

function withBudget<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms)),
  ]);
}

type TmdbListItem = {
  id?: number;
  title?: string;
  name?: string;
  poster_path?: string | null;
};

async function tmdbList(path: string, params: Record<string, string>): Promise<TmdbListItem[]> {
  const credential = tmdbKey();
  if (!credential) return [];
  try {
    const url = new URL(`${TMDB_ENDPOINT}${path}`);
    url.searchParams.set("language", "en-US");
    url.searchParams.set("include_adult", "false");
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
    const headers: Record<string, string> = { accept: "application/json" };
    if (isBearerToken(credential)) headers.authorization = `Bearer ${credential}`;
    else url.searchParams.set("api_key", credential);
    const res = await fetch(url.toString(), { headers, next: { revalidate: 21_600 } });
    if (!res.ok) return [];
    const json = (await res.json()) as { results?: TmdbListItem[] };
    return (json.results ?? []).filter((item) => item?.id && (item.title || item.name) && item.poster_path);
  } catch {
    return [];
  }
}

/**
 * tudo57 (1b): caminho RÁPIDO para o mural quando o memo do catálogo
 * está frio. O buildCatalogue a frio varre até 220 páginas × ~23 fontes
 * do TMDB (segundos) e estourava o orçamento de 300 ms em TODA visita
 * após deploy/restart — o mural nunca aparecia. Aqui são só DUAS chamadas
 * em paralelo (descoberta popular + busca "Moana" para fixar Moana/Moana 2
 * em primeiro, igual ao login) e o Data Cache do Next (revalidate 6h)
 * deixa as próximas visitas instantâneas mesmo com o memo vazio. Uma
 * página de descoberta (20 títulos) + a busca bastam para as 20 capas.
 */
async function fetchTopPosters(): Promise<string[]> {
  const today = new Date().toISOString().slice(0, 10);
  const [popular, moana] = await Promise.all([
    tmdbList("/discover/movie", {
      sort_by: "popularity.desc",
      "vote_count.gte": "50",
      "primary_release_date.lte": today,
      page: "1",
    }),
    tmdbList("/search/movie", { query: "Moana", page: "1" }),
  ]);
  const entries: CatalogueEntry[] = [...moana, ...popular].map((item) => ({
    key: `movie-${item.id}`,
    tmdbId: item.id ?? 0,
    kind: "movie" as const,
    name: item.title ?? item.name ?? "",
    poster: item.poster_path ? `${TMDB_POSTER}${item.poster_path}` : undefined,
    genres: [],
  }));
  return pickBootPosters(entries);
}

/**
 * Varredura em andamento, compartilhada: sem isto, cada render do layout
 * com o catálogo frio começava a SUA própria varredura completa do TMDB
 * (o buildCatalogue não deduplica chamadas em voo). Quem chega enquanto
 * uma varredura roda espera por ELA — com o seu próprio orçamento de
 * 300ms — e a varredura segue em 2º plano até esquentar o memo.
 */
let inflight: Promise<CatalogueEntry[]> | null = null;

function catalogueSoon(): Promise<CatalogueEntry[]> {
  if (!inflight) {
    inflight = buildCatalogue("movie").catch(() => [] as CatalogueEntry[]);
    void inflight.then(() => {
      inflight = null;
    });
  }
  return inflight;
}

/** Título limpo normalizado — mesma regra da vitrine do login (tudo55). */
function normCleanTitle(name: string): string {
  return cleanTitle(name)
    .title.normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Posição do título no mural — 0 = "Moana", 1 = "Moana 2", null = outro. */
function moanaRank(name: string): 0 | 1 | null {
  const t = normCleanTitle(name);
  if (t === "moana") return 0;
  if (t === "moana 2") return 1;
  return null;
}

/** Escolhe as capas do mural a partir da prateleira inteira (já em memória). */
function pickBootPosters(all: CatalogueEntry[]): string[] {
  const withPoster = all.filter((entry) => entry.poster);
  const base = withPoster.slice(0, BOOT_BASE_COUNT);
  const ranked = withPoster
    .map((entry) => ({ entry, rank: moanaRank(entry.name) }))
    .filter((r): r is { entry: CatalogueEntry; rank: 0 | 1 } => r.rank !== null)
    .sort((a, b) => a.rank - b.rank);
  const pinned: CatalogueEntry[] = [];
  const seenKeys = new Set<string>();
  const seenTitles = new Set<string>();
  for (const { entry } of ranked) {
    if (seenKeys.has(entry.key)) continue;
    const title = normCleanTitle(entry.name);
    if (seenTitles.has(title)) continue;
    seenKeys.add(entry.key);
    seenTitles.add(title);
    pinned.push(entry);
  }
  const rest = base.filter(
    (entry) => !seenKeys.has(entry.key) && !seenTitles.has(normCleanTitle(entry.name)),
  );
  const urls: string[] = [];
  for (const entry of [...pinned, ...rest].slice(0, BOOT_POSTER_COUNT)) {
    const url = artUrl(entry.poster);
    if (url) urls.push(url);
  }
  return urls;
}

/** Capas do mural do splash, ou [] quando não há o que mostrar (fail open).
 *
 * tudo57 (1b): o memo quente resolve em microssegundos, mas a frio o
 * buildCatalogue leva segundos — antes, o orçamento único de 300 ms
 * desistia e o splash ficava preto em toda visita pós-deploy. Agora o
 * memo tem 300 ms e, se não entregar, o caminho rápido (uma página do
 * TMDB) tem mais 700 ms. Pior caso: ~1 s a mais no TTFB só no servidor
 * frio; no servidor quente, continua instantâneo. */
export async function getBootPosters(): Promise<string[]> {
  try {
    const fromMemo = await withBudget(catalogueSoon(), BOOT_CATALOGUE_BUDGET_MS, [] as CatalogueEntry[]);
    if (fromMemo.length > 0) {
      const posters = pickBootPosters(fromMemo);
      if (posters.length > 0) return posters;
    }
    return await withBudget(fetchTopPosters(), BOOT_FAST_BUDGET_MS, [] as string[]);
  } catch {
    return [];
  }
}
