import { NextResponse } from "next/server";
import { resolveStreams } from "@/lib/stream-resolver";
import { proxied } from "@/lib/stream-sign";
import { phpApi, phpMe } from "@/lib/php";
import { cachedSeriesInfo } from "@/lib/panel-series-info";
import { apiUrl } from "@/lib/paths";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * A resolved stream stays good for hours, so remember it for a few minutes:
 * hopping between episodes and coming back should feel instant, and the
 * providers get one hit instead of one per reload.
 */
const CACHE_TTL = 10 * 60 * 1000;
const CACHE_MAX = 200;
const cache = new Map<string, { at: number; body: unknown }>();

const noStore = { "cache-control": "no-store" };

/**
 * GET /api/stream?tmdb=155&kind=movie&season=1&episode=1
 *
 * Resolves the actual HLS/MP4 a title lives on, so NOFLIX can play it in its
 * own player. Sources come back twice: the CDN URL (played straight from the
 * viewer's IP, with no Referer) and a signed /api/hls fallback for hosts that
 * insist on one.
 *
 * `ok: false` is a normal answer — the player then falls back to the embeds.
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);

  /* Panel titles (tmdbId 0): /api/stream?panel=1&type=live|movie|series&id=&ext=
     Streams go through the same-origin /php/stream.php rewrite, so the
     browser never sees the panel credentials. Requires an active plan. */
  if (searchParams.get("panel") === "1") {
    return panelStream(request, searchParams);
  }

  const tmdbId = Number(searchParams.get("tmdb"));
  const kind = searchParams.get("kind") === "series" ? "series" : "movie";
  const season = Math.max(Number(searchParams.get("season") ?? 1) || 1, 1);
  const episode = Math.max(Number(searchParams.get("episode") ?? 1) || 1, 1);

  if (!Number.isFinite(tmdbId) || tmdbId <= 0) {
    return NextResponse.json({ ok: false, reason: "bad-id", sources: [] }, { status: 400 });
  }

  /* tudo51 (B1): o ramo TMDB não checava sessão nem plano — qualquer um
     pedia o stream por curl e assistia sem pagar. Exige sessão válida +
     plano ativo ANTES do cache (o cache é por título, não por usuário:
     checar depois dele serviria URL tocável de um hit pago). 403
     plan-required / session-ended, igual ao ramo do painel. */
  const me = await phpMe(request.headers.get("cookie"));
  if (me === null) {
    return NextResponse.json({ ok: false, reason: "panel-unavailable", sources: [] }, { status: 503, headers: noStore });
  }
  if (me.sessionEnded) {
    return NextResponse.json({ ok: false, reason: "session-ended", sources: [] }, { status: 403, headers: noStore });
  }
  if (!me.canWatch) {
    return NextResponse.json({ ok: false, reason: "plan-required", sources: [] }, { status: 403, headers: noStore });
  }

  const key = `${kind}:${tmdbId}:${season}:${episode}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL) {
    return NextResponse.json(hit.body, { headers: noStore });
  }

  try {
    const result = await resolveStreams({ tmdbId, kind, season, episode });

    if (!result.sources.length) {
      return NextResponse.json({ ok: false, reason: "no-sources", sources: [] }, { headers: noStore });
    }

    const body = {
      ok: true as const,
      provider: result.provider,
      expiresIn: result.expiresIn,
      count: result.sources.length,
      sources: result.sources.map((source) => ({
        provider: source.provider,
        label: source.label,
        quality: source.quality,
        type: source.type,
        codec: source.codec,
        /* the CDN itself: browsers reach it from the viewer's own IP, which
           these hosts are far kinder to than a datacenter */
        url: source.url,
        /* and the signed same-origin relay, for hosts that refuse a bare
           request from the page origin */
        proxy: proxied(source.url, source.referer),
      })),
    };

    if (cache.size >= CACHE_MAX) {
      const oldest = cache.keys().next().value;
      if (oldest) cache.delete(oldest);
    }
    cache.set(key, { at: Date.now(), body });

    return NextResponse.json(body, { headers: noStore });
  } catch {
    return NextResponse.json({ ok: false, reason: "resolver-error", sources: [] }, { headers: noStore });
  }
}

/**
 * Primeiro episódio de uma série (get_series_info do painel): o menor número
 * de temporada e, dentro dela, o menor número de episódio. Devolve o id do
 * episódio (é ele que toca no stream) e a extensão do arquivo.
 */
function firstEpisode(data: unknown): { id: number; ext: string } | null {
  if (!data || typeof data !== "object") return null;
  const episodes = (data as Record<string, unknown>).episodes;
  if (!episodes || typeof episodes !== "object") return null;
  const seasons = Object.keys(episodes as Record<string, unknown>)
    .map((key) => Number(key))
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b);
  for (const season of seasons) {
    const list = (episodes as Record<string, unknown>)[String(season)];
    if (!Array.isArray(list)) continue;
    const sorted = [...list].sort((a, b) => {
      const ea = Number((a as Record<string, unknown>)?.episode_num ?? 0) || 0;
      const eb = Number((b as Record<string, unknown>)?.episode_num ?? 0) || 0;
      return ea - eb;
    });
    for (const ep of sorted) {
      if (!ep || typeof ep !== "object") continue;
      const id = Number((ep as Record<string, unknown>).id);
      if (Number.isFinite(id) && id > 0) {
        const ext = String((ep as Record<string, unknown>).container_extension ?? "");
        return { id, ext };
      }
    }
  }
  return null;
}

/**
 * Episódio exato de uma série (get_series_info do painel): procura a
 * temporada e o número do episódio pedidos. Se não existir, cai para o
 * primeiro episódio — melhor tocar o começo do que travar a tela.
 */
function findEpisode(
  data: unknown,
  season: number,
  episode: number,
): { id: number; ext: string } | null {
  if (!data || typeof data !== "object") return null;
  const episodes = (data as Record<string, unknown>).episodes;
  if (episodes && typeof episodes === "object") {
    const list = (episodes as Record<string, unknown>)[String(season)];
    if (Array.isArray(list)) {
      for (const ep of list) {
        if (!ep || typeof ep !== "object") continue;
        const epNum = Number((ep as Record<string, unknown>).episode_num);
        const id = Number((ep as Record<string, unknown>).id);
        if (epNum === episode && Number.isFinite(id) && id > 0) {
          const ext = String((ep as Record<string, unknown>).container_extension ?? "");
          return { id, ext };
        }
      }
    }
  }
  return firstEpisode(data);
}

/** get_series_info em cache (10 min): ver src/lib/panel-series-info.ts —
 * a página do player e a resolução do stream compartilham a mesma busca. */

/**
 * Panel stream: verifies the PHP session (active plan required) and returns
 * the same-origin /php/stream.php proxy URL as both url and proxy.
 */
async function panelStream(request: Request, searchParams: URLSearchParams) {
  const type = searchParams.get("type");
  const id = Number(searchParams.get("id"));
  const ext = searchParams.get("ext") ?? "";
  const season = searchParams.get("season");
  const episode = searchParams.get("episode");

  if ((type !== "live" && type !== "movie" && type !== "series") || !Number.isFinite(id) || id <= 0) {
    return NextResponse.json({ ok: false, reason: "bad-id", sources: [] }, { status: 400, headers: noStore });
  }

  const me = await phpMe(request.headers.get("cookie"));
  if (me === null) {
    return NextResponse.json({ ok: false, reason: "panel-unavailable", sources: [] }, { status: 503, headers: noStore });
  }
  // Sessão única (tudo20): outro aparelho entrou e esta sessão foi
  // encerrada — o player mostra a mensagem e volta ao login (não é falta
  // de plano, então não cai no gate de plano).
  if (me.sessionEnded) {
    return NextResponse.json({ ok: false, reason: "session-ended", sources: [] }, { status: 403, headers: noStore });
  }
  if (!me.canWatch) {
    return NextResponse.json({ ok: false, reason: "plan-required", sources: [] }, { status: 403, headers: noStore });
  }

  /* Série: o stream do painel é por EPISÓDIO (o id da série não toca).
     Resolve o episódio via get_series_info — o player sempre manda
     season=1&episode=1, então resolver SÓ quando não há season/episode
     deixava o id da série ir direto para o stream.php e a série não
     tocava. Com season/episode, busca o episódio exato; sem eles, o
     primeiro (S01E01). */
  let streamId = id;
  let streamExt = ext;
  if (type === "series") {
    const data = await cachedSeriesInfo(id, request.headers.get("cookie"));
    const wanted = findEpisode(
      data,
      Math.max(Number(season) || 1, 1),
      Math.max(Number(episode) || 1, 1),
    );
    if (!wanted) {
      return NextResponse.json({ ok: false, reason: "no-episodes", sources: [] }, { headers: noStore });
    }
    streamId = wanted.id;
    streamExt = wanted.ext || streamExt;
  }

  /* tudo22 — MP4 volta a ser a 1ª fonte para VOD (como no tudo20): o
     teste ao vivo do tudo21 provou que este painel NÃO serve HLS para
     VOD — o HLS tentava por 10s, falhava e só então caía para o MP4,
     custando ~10s em cada início (~20s no total; era ~16s no tudo19).
     HLS-primeiro não traz benefício neste painel, só atraso. O HLS
     continua como socorro (watchdog do tudo20: na 2ª trava troca para
     o HLS na posição, com o timeout duro de 10s no manifesto — nunca
     fica preso em "Conectando…", o erro do tudo18 não volta). O buffer
     agressivo do hls.js (tudo21) continua valendo quando o HLS entra.
     Ao vivo continua igual (uma fonte HLS só). */
  if (type === "live") {
    const liveParams = new URLSearchParams({ type, id: String(streamId) });
    const liveUrl = apiUrl(`/php/stream.php?${liveParams.toString()}`);
    return NextResponse.json(
      {
        ok: true as const,
        provider: "panel",
        sources: [
          {
            provider: "panel",
            label: "Painel",
            quality: "FHD",
            type: "m3u8",
            url: liveUrl,
            proxy: liveUrl,
          },
        ],
      },
      { headers: noStore },
    );
  }

  const hlsParams = new URLSearchParams({ type, id: String(streamId), ext: "m3u8" });
  const hlsUrl = apiUrl(`/php/stream.php?${hlsParams.toString()}`);
  const mp4Params = new URLSearchParams({ type, id: String(streamId) });
  if (streamExt) mp4Params.set("ext", streamExt);
  const mp4Url = apiUrl(`/php/stream.php?${mp4Params.toString()}`);

  return NextResponse.json(
    {
      ok: true as const,
      provider: "panel",
      sources: [
        {
          provider: "panel",
          label: "Painel",
          quality: "FHD",
          type: "mp4",
          url: mp4Url,
          proxy: mp4Url,
        },
        {
          provider: "panel",
          label: "Painel",
          quality: "FHD",
          type: "m3u8",
          url: hlsUrl,
          proxy: hlsUrl,
        },
      ],
    },
    { headers: noStore },
  );
}
