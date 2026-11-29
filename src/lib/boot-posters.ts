import "server-only";

import { buildCatalogue, type CatalogueEntry } from "@/lib/catalogue";
import { artUrl } from "@/lib/img";
import { cleanTitle } from "@/lib/title-clean";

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
 * 300ms: o memo quente resolve em microssegundos, então qualquer espera
 * real significa catálogo frio — esperar mais só atrasaria a primeira
 * tinta à toa. Só chama quem está deslogado (o layout nem chama isto
 * quando há cookie de sessão).
 */

/** Quantos títulos da prateleira entram na base do mural (igual ao login). */
const BOOT_BASE_COUNT = 24;
/** Quantas capas o mural mostra no máximo. */
const BOOT_POSTER_COUNT = 20;
/** Quanto o splash pode esperar pelo catálogo antes de desistir (fail open). */
const BOOT_CATALOGUE_BUDGET_MS = 300;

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

/** Capas do mural do splash, ou [] quando não há o que mostrar (fail open). */
export async function getBootPosters(): Promise<string[]> {
  try {
    const entries = await Promise.race([
      catalogueSoon(),
      new Promise<CatalogueEntry[]>((resolve) =>
        setTimeout(() => resolve([]), BOOT_CATALOGUE_BUDGET_MS),
      ),
    ]);
    if (entries.length === 0) return [];
    return pickBootPosters(entries);
  } catch {
    return [];
  }
}
