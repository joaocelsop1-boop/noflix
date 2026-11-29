/**
 * Limpeza de títulos vindos do painel Xtream — puro (server + client).
 *
 * O painel devolve o nome cru, com metadados embutidos:
 *   "A Dois Passos do Assassino [Lançamento] (2024)"
 *   "Baby Looney Tunes (2002) (2002)"
 *   "Os Desajustados de Seul [L] (2024) (2024)"
 *   "18 Rosas [Lançamento] (2026)"
 *   "1 12 Rodadas" / "2 242310" (índice de lista na frente)
 *   "Ladies First 2026 · 2025" (ano duplicado no fim)
 *   "S Spontaneous.2020" (letra solta + ano com ponto)
 *
 * A exibição (e a busca no TMDB) usa o nome limpo + o ano separado.
 * Só tira o que está no FIM do título: "[...]", "(AAAA)", ".AAAA" e ano
 * solto repetidos, sufixos nus de formato/qualidade/áudio ("4K",
 * "Dublado") e de temporada/parte ("S01", "– Parte 1") — e um
 * índice/letra solta na FRENTE, quando o resto mostra que não faz parte
 * do título. Um ano no meio do nome ("2001: Uma Odisseia no Espaço")
 * fica intacto, e artigo inicial ("A Cacada", "Os Desajustados") nunca
 * é removido.
 */

export type CleanedTitle = {
  /** Nome sem "[...]" e sem "(AAAA)" do fim. */
  title: string;
  /** Ano tirado do fim do título (quando havia). */
  year?: number;
};

/** Tags de áudio/qualidade/origem no fim do nome — não fazem parte do título.
 * tudo30: o painel novo traz sufixos que o AUDIO_TAGS antigo não cobria —
 * "(Cinema)", "(CAM)", "(HDCAM)", "(PT-BR)", "(Completo)" — e o título ia
 * para o TMDB com o sufixo junto ("MOANA 2 (Cinema)" não casava exato e o
 * card ficava sem nota/ano). A checagem é por token: o parêntese do fim só
 * sai quando TODAS as palavras dentro dele são tags, conectores ("e") ou
 * um ano — "(Dublado e Legendado)" e "(Cinema 2024)" também saem.
 * "(Parte 2)" e "(Vol. 2)" ficam: "parte"/"vol" não são tags, então um
 * pedaço real do título nunca é comido. */
const JUNK_TOKENS = new Set([
  "leg", "legendado", "dub", "dublado", "dual", "original", "nacional",
  "4k", "hd", "sd", "fullhd", "bluray", "web", "dl", "webdl", "hdtv",
  "remaster", "estendido", "extended", "dc", "cinema", "cam", "hdcam",
  "hdts", "ts", "tc", "telesync", "hdtc", "korsub", "multi", "pt", "br",
  "ptbr", "completo", "completa", "camrip", "dvdrip", "webrip", "hevc",
  "x264", "x265", "xvid", "3d", "imax", "hdr", "dolby", "truehd", "dts",
  "ac3", "aac", "5.1", "7.1", "h264", "h265", "uhd", "fhd", "brrip",
  "hdrip", "proper", "repack", "unrated", "e", "and",
]);

/** O conteúdo de um "(...)" do fim é só tag/ano? Devolve o ano quando há. */
function parenJunk(inner: string): { strip: boolean; year?: number } {
  const tokens = inner
    .toLowerCase()
    .split(/[\s&/\-]+/)
    .map((t) => t.replace(/^[([.]+|[)\].]+$/g, ""))
    .filter(Boolean);
  if (tokens.length === 0) return { strip: false };
  let year: number | undefined;
  for (const t of tokens) {
    if (/^\d{4}$/.test(t)) {
      const y = Number(t);
      if (y >= 1900 && y <= 2100) {
        if (year === undefined) year = y;
        continue;
      }
      return { strip: false };
    }
    if (/^\d{3,4}p$/.test(t)) continue;
    if (JUNK_TOKENS.has(t)) continue;
    return { strip: false };
  }
  return { strip: true, year };
}

/** Sufixos de formato/qualidade/áudio FORA de parênteses, no fim do nome.
 * HARD — "4k", "1080p", "x264", "bluray", "webdl"... e "dublado",
 * "legendado", "dual", "audio": nunca são palavra de título, saem
 * sempre. SOFT — palavra que PODE ser título ("nacional", "original",
 * "completo", "cinema", "cam"): só sai com ≥2 palavras sobrando no
 * título, ou no meio de uma cadeia de sufixos (CLUSTER: "pt", "br",
 * "e", "and", "multi" — "PT-BR", "Dublado e Legendado", "Multi
 * Áudio"). Sem a guarda, "Tesouro Nacional" e "Pecado Original"
 * perderiam a última palavra — e "original"/"nacional" ficam FORA do
 * cluster de propósito ("Pecado Original Dublado" para em "Pecado
 * Original"). "5.1"/"7.1" são canais de áudio, não ano nem título. */
const BARE_HARD_TOKENS = new Set([
  "4k", "8k", "2k", "fhd", "uhd", "hd", "sd", "fullhd", "bluray",
  "webdl", "webrip", "hdtv", "hevc", "x264", "x265", "h264", "h265",
  "xvid", "hdr", "3d", "imax", "brrip", "hdrip", "dvdrip", "camrip",
  "hdcam", "hdts", "telesync", "hdtc", "korsub", "truehd", "dts",
  "ac3", "aac", "dolby", "proper", "repack", "unrated", "remaster",
  "dl", "rip", "leg", "dub", "dublado", "legendado", "dual", "audio", "ptbr",
  "5.1", "7.1",
]);
const BARE_SOFT_TOKENS = new Set([
  "nacional", "original", "completo", "completa", "multi", "cinema",
  "cam", "web", "dc", "estendido", "estendida", "extended",
  "pt", "br", "e", "and",
]);
const BARE_CLUSTER_TOKENS = new Set(["pt", "br", "e", "and", "multi"]);

/** Tira UM sufixo nu do fim do nome (ou null quando não há). `run` diz
 * se outro sufixo já saiu neste passo (cadeia de sufixos); `prev` é o
 * último sufixo tirado ("web" só sai quando o anterior foi "dl"/"rip" —
 * "WEB-DL"/"WEB-RIP" é um sufixo só, partido no traço — senão
 * "Charlotte's Web 4K" perderia o "Web"). Nunca esvazia o título: o
 * último token precisa ter um separador antes dele ("Cam" sozinho fica
 * intacto). */
function stripBareSuffix(
  s: string,
  run: boolean,
  prev: string | null,
): { next: string; token: string } | null {
  const m = s.match(/[\s\-–—]+([^\s\-–—]+?)[.,;:]*\s*$/);
  if (!m || m.index === undefined) return null;
  const token = m[1]
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/^[([.]+|[)\].]+$/g, "");
  if (!token) return null;
  const isHard =
    BARE_HARD_TOKENS.has(token) ||
    /^\d{3,4}p$/.test(token) ||
    /^\d+k$/.test(token);
  if (!isHard) {
    if (!BARE_SOFT_TOKENS.has(token)) return null;
    /* Conector ("e"/"and") só existe como parte da cadeia — sozinho no
       fim ("Wall-E") é título. */
    if (token === "e" || token === "and") {
      if (!run) return null;
    } else if (token === "web" && (prev === "dl" || prev === "rip")) {
      /* "WEB-DL" / "WEB-RIP": o "web" é a outra metade do sufixo. */
    } else if (!run || !BARE_CLUSTER_TOKENS.has(token)) {
      const rest = s.slice(0, m.index).trim();
      if (rest.split(/[\s\-–—]+/).filter(Boolean).length < 2) return null;
    }
  }
  return { next: s.slice(0, m.index).trim(), token };
}

export function cleanTitle(raw: string): CleanedTitle {
  let s = (raw ?? "").trim();
  // "[Lançamento]", "[L]", "[D]"... — qualquer colchete, em qualquer posição.
  s = s.replace(/\[[^\]]*\]/g, " ");
  // "(AAAA)" e "(TAG)" do fim, repetidos — guarda o primeiro ano válido.
  // "THE K2 (LEG)" vira "THE K2"; "Baby Looney Tunes (2002) (2002)"
  // vira "Baby Looney Tunes" + 2002; "MOANA 2 (Cinema)" vira "MOANA 2".
  let year: number | undefined;
  /* tudo53: o parêntese com o ano pode ficar no fim só DEPOIS que o
     sufixo atrás dele sai — "Lá na Minha Terra (2026) · 2026" (o "·
     2026" sai no loop de ano abaixo) e "Filme (2024) Dublado" (o
     "Dublado" sai no loop de sufixos nus). Por isso o mesmo passo roda
     3x: antes do ano solto, depois dele e depois dos sufixos nus. */
  const stripTrailingParens = (): void => {
    for (;;) {
      const m = s.match(/\(\s*([^()]*)\s*\)\s*$/);
      if (!m) break;
      const inner = m[1].trim();
      const junk = parenJunk(inner);
      if (!junk.strip) break;
      if (junk.year !== undefined && year === undefined) year = junk.year;
      s = s.slice(0, m.index ?? 0).trim();
    }
  };
  stripTrailingParens();
  /* tudo27: ano no fim SEM parênteses, repetido ou com ponto.
     "Ladies First 2026 · 2025" vira "Ladies First" + 2025 (o último ano
     é o do campo ano do painel; o primeiro é o que já estava no nome).
     "Spontaneous.2020" vira "Spontaneous" + 2020. Regra segura: ano com
     ponto ou com "·" sempre sai (é sufixo de arquivo/lista, não do
     título); ano solto com espaço SÓ sai se outro ano já foi tirado
     (ano duplicado) — sozinho, "Blade Runner 2049" fica intacto, porque
     2049 faz parte do título. */
  /* só o loop de ano solto/ponto liga este flag — o "(AAAA)" do parêntese
     não conta, senão "A Dois Passos do Assassino (2024)" perderia o "A". */
  let strippedTrailingYear = false;
  for (;;) {
    // ".2020" ou "· 2025" — sufixo, sempre tira.
    let m = s.match(/(?:\.|·)\s*(\d{4})\s*$/);
    if (m) {
      const y = Number(m[1]);
      if (y >= 1900 && y <= 2100) {
        if (year === undefined) year = y;
        strippedTrailingYear = true;
        s = s.slice(0, m.index ?? 0).trim();
        continue;
      }
    }
    // " 2026" solto — só no caso duplicado (já tirou outro ano antes).
    if (strippedTrailingYear) {
      m = s.match(/\s+(\d{4})\s*$/);
      if (m) {
        const y = Number(m[1]);
        if (y >= 1900 && y <= 2100) {
          if (year === undefined) year = y;
          s = s.slice(0, m.index ?? 0).trim();
          continue;
        }
      }
    }
    break;
  }
  stripTrailingParens();
  /* tudo27: índice de lista na frente do título ("1 12 Rodadas",
     "2 242310") — um número curto seguido de outro número é o índice da
     lista, não o título. Só tira quando o próximo token também começa
     com dígito: "12 Rodadas" e "3 Ninjas" ficam intactos. */
  for (let i = 0; i < 2; i++) {
    const m = s.match(/^(\d{1,2})\s+(?=\d)/);
    if (!m) break;
    s = s.slice(m[0].length).trim();
  }
  /* tudo51 (K3) + tudo53: sufixos de temporada/parte E de formato/
     qualidade/áudio FORA de parênteses — o painel devolve "Show S01",
     "Show T1", "Show 1ª Temporada", "Filme – Parte 1", "Moana 2 4K" e
     "Filme Dublado", e o TMDB não casava nada (null cacheado). Só tira
     no FIM do título, em loop (podem empilhar: "Show S01 Dublado").
     Seguro: "S01"/"T1" no fim nunca é título ("T1" de Terminator seria
     "O Exterminador", não "… T1"); "Parte N" só sai com traço antes e
     número — "Duna: Parte Dois" (palavra, não número) fica intacto, e
     "(Parte 2)" ENTRE parênteses continua intacto (regra do parenJunk
     acima — pedaço real do título). Os sufixos nus seguem as regras do
     stripBareSuffix (formato/resolução sempre; palavra de áudio/idioma
     com guarda contra comer título). */
  let strippedRun = false;
  let lastBareToken: string | null = null;
  for (;;) {
    const bare = stripBareSuffix(s, strippedRun, lastBareToken);
    if (bare !== null) {
      s = bare.next;
      lastBareToken = bare.token;
      strippedRun = true;
      continue;
    }
    const m =
      s.match(/\s+S\d{1,2}(?:E\d{1,2})?\s*$/i) ??
      s.match(/\s+T\d{1,2}\s*$/i) ??
      s.match(/\s+\d{1,2}\s*[ªa]?\s*Temporada\s*$/i) ??
      s.match(/\s+Temporada\s+\d{1,2}\s*$/i) ??
      s.match(/\s*[–—-]\s*Parte\s+\d{1,2}\s*$/i);
    if (!m) break;
    s = s.slice(0, m.index ?? 0).trim();
    strippedRun = true;
  }
  stripTrailingParens();
  /* tudo27: letra solta na frente ("S Spontaneous.2020") — só tira
     quando um ano foi tirado do fim: a letra é um prefixo estranho do
     painel, não o título. Sem ano no fim, o artigo fica ("A Cacada"). */
  if (strippedTrailingYear) {
    const m = s.match(/^[A-Za-z]\s+(?=\S)/);
    if (m) s = s.slice(m[0].length).trim();
  }
  // Sobra de pontuação depois das remoções ("Título -", "Título :").
  s = s.replace(/[\s\-–—:.]+$/, "").trim();
  s = s.replace(/\s{2,}/g, " ").trim();
  return { title: s, year };
}

/**
 * Chave de deduplicação: título limpo normalizado + ano. Dois itens do
 * painel com o mesmo nome limpo e o mesmo ano são o mesmo título
 * ("The K2" e "THE K2 (LEG)" viram um só).
 */
export function titleKey(name: string, year?: number): string {
  const c = cleanTitle(name);
  const norm = c.title
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
  return `${norm}|${c.year ?? year ?? ""}`;
}
