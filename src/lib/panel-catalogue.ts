/**
 * Catálogo do painel — helpers compartilhados.
 *
 * Movido de src/app/api/catalogue/route.ts (tudo GoldPlay): um arquivo de
 * rota do Next.js só pode exportar os campos de rota (GET, revalidate,
 * ...). Os helpers (normText, matchesSearch, cachedPanelCatalogue,
 * enrichCatalogueEntries) eram exportados da rota e importados por
 * /api/search e /api/panel/categories — o que fazia o build falhar com
 * `"normText" is not a valid Route export field` assim que a página do
 * play parava de importar os módulos de servidor (@/lib/php, @/lib/tmdb).
 * A lógica é idêntica; só mudou o endereço.
 *
 * Server-only: usa @/lib/php e @/lib/tmdb (node:fs) — nunca importar de
 * componente cliente.
 */
import type { CatalogueEntry, CatalogueTab } from "@/lib/catalogue";
import { phpApi } from "@/lib/php";
import { readCachedTmdbMeta } from "@/lib/tmdb";
import { cleanTitle, titleKey } from "@/lib/title-clean";

/**
 * Mapeamento best-effort do nome da categoria do painel para os ids de
 * gênero TMDB que os chips da interface usam. Sem correspondência, o item
 * fica sem gênero (aparece em "Tudo", mas não num filtro específico).
 */
const GENRE_BY_NAME: Array<[RegExp, number]> = [
  [/a[cç][aã]o|action/i, 28],
  [/aventura|adventure/i, 12],
  [/anima[cç][aã]o|animation|desenho/i, 16],
  [/com[eé]dia|comedy/i, 35],
  [/crime/i, 80],
  [/document[aá]rio|documentary/i, 99],
  [/drama/i, 18],
  [/fam[ií]lia|family|infantil|kids|crian[cç]a/i, 10751],
  [/fantasia|fantasy/i, 14],
  [/terror|horror/i, 27],
  [/mist[eé]rio|mystery/i, 9648],
  [/romance/i, 10749],
  [/fic[cç][aã]o|ficcao|sci-?fi|ficcao cientifica/i, 878],
  [/suspense|thriller/i, 53],
  [/faroeste|western/i, 37],
  [/guerra|war/i, 10752],
  [/musical|m[uú]sica|music/i, 10402],
  [/hist[oó]ria|history/i, 36],
];

function genresFromCategory(category: string): number[] {
  const out: number[] = [];
  for (const [re, id] of GENRE_BY_NAME) {
    if (re.test(category) && !out.includes(id)) out.push(id);
  }
  return out;
}

const num = (value: unknown): number | undefined => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

/** Normaliza para busca: minúsculo, sem acento ("ação" casa com "acao")
 * e sem pontuação (":" , "-", etc. viram espaço — "Batman: A Série
 * Animada" casa com "Batman - A Série Animada" e com "Batman A Série
 * Animada"). */
export function normText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Casa a busca com o nome: frase exata normalizada OU todas as palavras
 * da busca aparecem no nome (em qualquer ordem). A frase cobre o título
 * exato; as palavras cobrem título digitado sem uma palavra do meio
 * ("Batman Série Animada" acha "Batman: A Série Animada"). */
export function matchesSearch(name: string, query: string): boolean {
  const n = normText(name);
  if (n.includes(query)) return true;
  const tokens = query.split(" ").filter(Boolean);
  return tokens.length > 1 && tokens.every((t) => n.includes(t));
}

/** Cache do catálogo do painel (30 min por aba): o catálogo é o mesmo para
 * todo mundo (um só painel no admin) e buscar 20 mil filmes + 10 mil séries
 * no Xtream a cada abertura deixava a inicial lenta. Só guarda resultado
 * não-vazio; vazio (deslogado/painel fora) nunca é cacheado. */
const PANEL_CACHE_TTL = 30 * 60 * 1000;
const panelCache = new Map<string, { at: number; entries: CatalogueEntry[] }>();
/** Buscas em andamento por aba: sem isso, os pedidos paralelos da inicial
 * (filme, série, anime, lançamentos) disparavam CADA UM a sua própria busca
 * completa no painel — várias listas de 20 mil itens ao mesmo tempo no
 * mesmo painel lento. Quem chega enquanto uma busca roda espera por ELA. */
const panelInflight = new Map<string, Promise<CatalogueEntry[]>>();

/** Exportado para a rota /api/panel/categories (aba Anime deriva as categorias dos itens). */
export async function cachedPanelCatalogue(
  tab: CatalogueTab,
  cookies: string | null,
): Promise<CatalogueEntry[]> {
  const hit = panelCache.get(tab);
  if (hit && Date.now() - hit.at < PANEL_CACHE_TTL) return hit.entries;
  const pending = panelInflight.get(tab);
  if (pending) return pending;
  const run = (async (): Promise<CatalogueEntry[]> => {
    // Anime NÃO busca as listas de novo: deriva dos filmes+séries já
    // buscados (a aba anime é um filtro deles). Antes ela buscava VOD e
    // séries inteiras pela 2ª vez — o dobro de trabalho para 2 animes.
    let entries: CatalogueEntry[];
    if (tab === "anime") {
      const [movies, series] = await Promise.all([
        cachedPanelCatalogue("movie", cookies),
        cachedPanelCatalogue("series", cookies),
      ]);
      entries = [...movies, ...series].filter((entry) => entry.anime);
    } else {
      entries = await panelCatalogue(tab, cookies);
    }
    if (entries.length > 0) {
      if (panelCache.size >= 10) panelCache.clear();
      panelCache.set(tab, { at: Date.now(), entries });
    }
    return entries;
  })();
  panelInflight.set(tab, run);
  void run.then(
    () => panelInflight.delete(tab),
    () => panelInflight.delete(tab),
  );
  return run;
}

const str = (value: unknown): string | undefined =>
  typeof value === "string" && value.length ? value : undefined;

/** Primeiro ano de 4 dígitos num campo do painel ("2021-03-15"...). */
function yearFrom(value: unknown): number | undefined {
  const m = String(value ?? "").match(/(\d{4})/);
  if (!m) return undefined;
  const y = Number(m[1]);
  return y >= 1900 && y <= 2100 ? y : undefined;
}

/** Converte um item cru do painel (player_api.php) em CatalogueEntry. */
function mapPanelItem(
  raw: Record<string, unknown>,
  kind: "movie" | "series",
  categoryName: string,
): CatalogueEntry | null {
  // Filme/ao vivo usam stream_id; série usa series_id.
  const id = num(raw.stream_id ?? raw.series_id);
  const name = str(raw.name);
  if (!id || !name) return null;
  const rating10 = num(raw.rating);
  const rating5 = num(raw.rating_5based);
  const rating =
    rating10 !== undefined && rating10 > 0
      ? rating10
      : rating5 !== undefined && rating5 > 0
        ? Math.round(rating5 * 2 * 10) / 10
        : undefined;
  /* tudo52 (K3): o ano da série quase nunca vem em `year` — o Xtream
     manda `releaseDate` ("2021-03-15") nas séries, e muitos títulos
     trazem o ano no próprio nome ("Série (2024)"). Sem um dos dois, o
     card ficava sem ano E o TMDB casava pior (sem ano, o match erra
     mais) — era boa parte do ★/ano faltando nas séries. Ordem: campo
     year, releaseDate/first_air_date, ano embutido no nome limpo. */
  const year =
    num(raw.year) ??
    yearFrom(raw.releaseDate) ??
    yearFrom(raw.first_air_date) ??
    cleanTitle(name).year;
  const anime = /anime/i.test(categoryName) || /anime/i.test(name);
  const kids = /infantil|kids|crian[cç]a|desenho/i.test(categoryName);
  return {
    key: `panel-${kind}-${id}`,
    tmdbId: 0,
    kind,
    name,
    year,
    rating,
    // Série: a capa vem em `cover`; filme/ao vivo em `stream_icon`.
    poster: str(raw.cover ?? raw.stream_icon),
    backdrop: str(raw.backdrop_path) ?? str(raw.stream_icon),
    overview: str(raw.plot),
    genres: genresFromCategory(categoryName),
    anime: anime || undefined,
    audience: kids ? "kids" : "general",
    panel: { type: kind, id },
    // id da categoria do painel — o filtro por categoria da aba usa ele.
    categoryId: str(raw.category_id),
  };
}

/** Mapeia a lista crua do painel para CatalogueEntry, com o dedup por
 * título limpo + ano (tudo25). O nome da categoria vem do mapa id->nome;
 * sem ele, usa o `category_name` que o item já traz (o snapshot do
 * MySQL grava o nome junto do item). */
function mapPanelList(
  list: unknown[],
  kind: "movie" | "series",
  catName: Map<string, string>,
): CatalogueEntry[] {
  const out: CatalogueEntry[] = [];
  const seenTitles = new Set<string>();
  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const rec = raw as Record<string, unknown>;
    const catId = String(rec.category_id ?? "");
    const entry = mapPanelItem(rec, kind, catName.get(catId) ?? str(rec.category_name) ?? "");
    if (!entry) continue;
    const tk = titleKey(entry.name, entry.year);
    if (seenTitles.has(tk)) continue;
    seenTitles.add(tk);
    out.push(entry);
  }
  return out;
}

/**
 * Busca o catálogo do painel (via PHP, com o cookie da sessão do navegador).
 * Devolve as entradas já mapeadas, ou [] quando o painel não responde /
 * o usuário não está logado.
 *
 * tudo52: o SNAPSHOT no MySQL (api.php?action=catalog_snapshot) é a
 * fonte primeira — o banco sobrevive ao deploy e serve sem chamar o
 * painel. Sem snapshot (banco vazio, antes do 1º sync), cai para o
 * caminho antigo (get_*_streams + get_*_categories, com o cache em
 * arquivo do PHP) — o catálogo nunca some por causa do cache.
 *
 * O painel devolve só o category_id por item — o nome da categoria (que
 * alimenta o filtro de gênero) vem de get_*_categories, buscado junto
 * (no snapshot, vem no mesmo payload).
 */
async function panelCatalogue(
  tab: Exclude<CatalogueTab, "anime">,
  cookies: string | null,
): Promise<CatalogueEntry[]> {
  const kind = tab === "movie" ? ("movie" as const) : ("series" as const);
  const snap = await phpApi("catalog_snapshot", {
    cookies,
    timeoutMs: 60_000,
    searchParams: { kind: tab },
  });
  if (snap.status === 200 && snap.data && typeof snap.data === "object") {
    const rec = snap.data as Record<string, unknown>;
    if (Array.isArray(rec.items) && rec.items.length > 0) {
      const catName = new Map<string, string>();
      if (Array.isArray(rec.categories)) {
        for (const c of rec.categories as Array<Record<string, unknown>>) {
          const id = String(c.category_id ?? "");
          const name = typeof c.category_name === "string" ? c.category_name : "";
          if (id && name) catName.set(id, name);
        }
      }
      return mapPanelList(rec.items, kind, catName);
    }
  }
  const { action, catAction } =
    tab === "movie"
      ? { action: "get_vod_streams", catAction: "get_vod_categories" }
      : { action: "get_series", catAction: "get_series_categories" };
  // Categorias e lista em PARALELO (eram sequenciais: 2 viagens ao painel
  // para cada aba). As duas são independentes — o nome da categoria só é
  // usado depois, no mapeamento.
  const [catRes, result] = await Promise.all([
    phpApi(catAction, { cookies, timeoutMs: 60_000 }),
    phpApi(action, { cookies, timeoutMs: 60_000 }),
  ]);
  // Nome das categorias (id -> nome) para o filtro de gênero.
  const catName = new Map<string, string>();
  if (catRes.status === 200 && Array.isArray(catRes.data)) {
    for (const c of catRes.data as Array<Record<string, unknown>>) {
      const id = String(c.category_id ?? "");
      const name = typeof c.category_name === "string" ? c.category_name : "";
      if (id && name) catName.set(id, name);
    }
  }
  if (result.status !== 200) return [];
  const data = result.data;
  const list = Array.isArray(data) ? data : [];
  return mapPanelList(list, kind, catName);
}

/**
 * tudo52 (K3): pré-resolve em lote a partir do cache TMDB em disco
 * (7 dias, .tmdb-cache) — SEM tocar na rede e SEM chamada ao vivo por
 * card. Só a página servida (≤240) é enriquecida, e só com o que JÁ está
 * em disco: nota/ano/pôster/backdrop/sinopse do TMDB. Sem meta em disco,
 * a entrada fica como está e o cliente resolve preguiçoso (useTmdbMeta).
 * A nota do TMDB sobrescreve a do painel (mesma autoridade do resolve
 * do cliente — sem ela o card oscilaria 8.0 → 7.6); sem meta em disco, a
 * nota do painel fica como fallback (K3: ★ em todos os cards).
 * CLONA as entradas: o cache compartilhado (cachedPanelCatalogue) não
 * pode ser mutado.
 */
export async function enrichCatalogueEntries(
  entries: CatalogueEntry[],
): Promise<CatalogueEntry[]> {
  const out = entries.map((entry) => ({ ...entry }));
  await Promise.all(
    out.map(async (entry) => {
      const meta = await readCachedTmdbMeta({
        key: entry.key,
        title: entry.name,
        year: entry.year,
        kind: entry.kind,
      });
      if (!meta) return;
      if (typeof meta.rating === "number") entry.rating = meta.rating;
      if (entry.year === undefined && typeof meta.year === "number") entry.year = meta.year;
      if (!entry.poster && meta.poster) entry.poster = meta.poster;
      if (!entry.backdrop && meta.backdrop) entry.backdrop = meta.backdrop;
      if (!entry.overview && meta.overview) entry.overview = meta.overview;
    }),
  );
  return out;
}
