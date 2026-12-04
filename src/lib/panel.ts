/**
 * Cliente do painel do revendedor (/api/panel/*).
 *
 * As rotas são servidas por outro agente — este arquivo só codifica o
 * contrato combinado (ver tarefa): /api/panel/me, login, logout, register,
 * plans, catalog, info, epg, order e order-status. Nada aqui toca no
 * backend PHP nem nas rotas de API do servidor.
 */

import { apiUrl, appUrl } from "./paths";
import { cleanTitle, titleKey } from "./title-clean";
import type { CatalogueEntry } from "./catalogue";

export type PanelUser = {
  id: number;
  name: string;
  email: string;
  plan_id?: number | null;
  plan_name?: string | null;
  expires_at?: string | null;
  status?: string | null;
  /** tudo51 (M3): papel no painel ("admin" ou outro) — vem do `me` do PHP;
   * sem ele, ninguém é admin (fail-closed: a aba Desenvolvedor some). */
  role?: string | null;
};

export type PanelMe = {
  loggedIn: boolean;
  user: PanelUser | null;
  canWatch: boolean;
  /** Sessão única (tudo20): outro aparelho entrou e esta sessão foi encerrada. */
  sessionEnded?: boolean;
  /** tudo51 (B5): plano atual com o nº de telas — vem do `me` do PHP
   * (o backend expõe `plan.screens`); sem ele, o fallback é 1 tela. */
  plan?: {
    id?: number | null;
    name?: string | null;
    screens?: number | null;
  } | null;
  /** Contato de suporte configurado no admin (aba Servidor Sigma, seção Suporte). */
  support?: {
    whatsapp?: string | null;
    telegram?: string | null;
  };
  /** tudo29: o dono configurou o Telegram no admin (aba Servidor Sigma,
   * seção Notificações Telegram) — o botão "Avisar que não funcionou"
   * aparece na tela de erro de reprodução. Só um booleano; o token do bot
   * nunca sai do servidor. */
  reportBroken?: boolean;
  /** tudo42: gateway de pagamento ativo — o checkout pede o CPF quando é
   * NuPay (o NuPay exige o CPF do cliente). */
  paymentGateway?: string;
};

export type PanelPlan = {
  id: number;
  name: string;
  price: number;
  duration_days: number;
  is_recommended?: boolean | number;
  /** tudo51 (B5): nº de telas do plano — vem da SELECT de planos do PHP;
   * sem ele, o fallback de exibição é 1 tela. */
  screens?: number | null;
};

export type PanelOrder = {
  ok: boolean;
  success?: boolean;
  mode?: string;
  order_id?: number | string;
  pix_code?: string;
  pix_qr_url?: string;
  /** Nomes crus do PHP (create_order): o front mapeia para pix_code/pix_qr_url */
  qr_code?: string | null;
  qr_code_base64?: string | null;
  amount?: number;
  plan_name?: string;
  /** Pix fixo (manual): chave, copia e cola, QR e beneficiário do admin */
  pix_key?: string | null;
  pix_fixed_code?: string | null;
  pix_fixed_qr?: string | null;
  pix_beneficiary?: string | null;
  /** tudo42: NuPay — link para o cliente autorizar no app do Nubank */
  payment_url?: string | null;
  /** tudo51 (B3): pedido pendente retomado — criação e gateway cru do PHP */
  created_at?: string | null;
  gateway?: string | null;
  /** tudo51 (B3): plano do pedido pendente retomado (para achar o card) */
  plan_id?: number | null;
  error?: string;
};

export type PanelOrderStatus = {
  status: "pending" | "approved" | "cancelled";
  [key: string]: unknown;
};

/** Item cru do painel, normalizado para a grade (filme/série/canal). */
export type PanelCatalogItem = {
  id: number;
  name: string;
  type: "movie" | "series" | "live";
  logo?: string;
  poster?: string;
  backdrop?: string;
  category?: string;
  category_id?: number | string;
  ext?: string;
  year?: number;
  plot?: string;
  /** campos crus preservados para a página de detalhe */
  raw: Record<string, unknown>;
};

export type PanelEpgProgramme = {
  title: string;
  start?: string;
  stop?: string;
  description?: string;
};

const str = (value: unknown): string | undefined =>
  typeof value === "string" && value.length ? value : undefined;

const num = (value: unknown): number | undefined => {
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
};

/**
 * Normaliza o array cru do painel: o painel devolve chaves variadas
 * (stream_id/id, stream_display_name/name, stream_icon/logo...). Aceita
 * qualquer uma delas e devolve um formato único para a UI.
 */
export function normalizePanelItem(raw: Record<string, unknown>, kind: "movie" | "series" | "live"): PanelCatalogItem {
  const id = num(raw.stream_id ?? raw.id) ?? 0;
  const name =
    str(raw.stream_display_name ?? raw.name ?? raw.title) ?? `Canal ${id || "?"}`;
  return {
    id,
    name,
    type: kind,
    logo: str(raw.stream_icon ?? raw.logo ?? raw.icon ?? raw.poster),
    poster: str(raw.cover ?? raw.poster ?? raw.stream_icon),
    backdrop: str(raw.backdrop),
    category: str(raw.category_name ?? raw.category),
    category_id: (raw.category_id as number | string | undefined) ?? undefined,
    ext: str(raw.container_extension ?? raw.ext),
    year: num(raw.year ?? raw.release_date),
    plot: str(raw.plot ?? raw.description ?? raw.overview),
    raw,
  };
}

export function normalizePanelCatalog(
  data: unknown,
  kind: "movie" | "series" | "live",
): PanelCatalogItem[] {
  // A rota /api/panel/catalog devolve { ok, items, total } (objeto), não
  // um array direto — aceita os dois formatos.
  const list = Array.isArray(data)
    ? data
    : data && typeof data === "object" && Array.isArray((data as Record<string, unknown>).items)
      ? ((data as Record<string, unknown>).items as unknown[])
      : [];
  /* tudo51 (C8): mesmo dedup por titleKey do caminho principal
     (src/app/api/catalogue/route.ts) — o painel devolve o mesmo título
     várias vezes com stream_id diferente. Entre duplicatas, fica a que
     tem rating/duração conhecidos no registro cru (o "8 falso" não conta:
     rating só vale se for número > 0 vindo do painel); empate, fica a
     primeira. */
  const byKey = new Map<string, { item: PanelCatalogItem; score: number }>();
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const item = normalizePanelItem(entry as Record<string, unknown>, kind);
    const raw = item.raw;
    const rating = Number(raw.rating ?? raw.vote_average ?? 0);
    const duration = Number(
      raw.duration_secs ?? raw.duration ?? (raw.movie_data as Record<string, unknown> | undefined)?.duration ?? 0,
    );
    const score = (Number.isFinite(rating) && rating > 0 ? 1 : 0) + (Number.isFinite(duration) && duration > 0 ? 1 : 0);
    const key = titleKey(item.name, item.year);
    const prev = byKey.get(key);
    if (!prev || score > prev.score) byKey.set(key, { item, score });
  }
  return [...byKey.values()].map(({ item }) => item);
}

async function readJson<T>(res: Response): Promise<T | null> {
  try {
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

export async function fetchPanelMe(): Promise<PanelMe | null> {
  try {
    const res = await fetch(apiUrl("/api/panel/me"), {
      cache: "no-store",
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return null;
    const data = await readJson<PanelMe & { report_broken?: boolean }>(res);
    if (!data) return null;
    /* tudo33 (c): o PHP antigo devolve 'report_broken' (snake_case) e o
       novo 'reportBroken' (camelCase) — o player lê me.reportBroken, então
       o snake_case vinha undefined e o botão "Avisar que não funcionou"
       nunca aparecia mesmo com o Telegram configurado. Normaliza aqui
       para funcionar com qualquer versão do PHP deployada. */
    if (data.reportBroken === undefined && typeof data.report_broken === "boolean") {
      data.reportBroken = data.report_broken;
    }
    return data;
  } catch {
    return null;
  }
}

/** tudoMineTV4 (item 2): sessão revalidada na interação. O `me` do
 * cliente é buscado uma vez no mount (usePanelMe) — se outro aparelho
 * entra depois, o cliente continua achando que está logado e o toque
 * num cartão navega para um play cuja sessão já morreu (o middleware
 * só age no reload/RSC). Cache curto (60s) em módulo: no máximo um
 * /api/panel/me extra por minuto de toques. */
let lastSessionCheckAt = 0;
let lastSessionAlive = true;

export async function ensureSessionAlive(): Promise<boolean> {
  const now = Date.now();
  if (now - lastSessionCheckAt < 60_000) return lastSessionAlive;
  lastSessionCheckAt = now;
  const me = await fetchPanelMe();
  // Rede falhou (me null) — fail-open: não derruba o usuário por um
  // erro de rede; o middleware/player decide na navegação.
  lastSessionAlive = me === null ? true : me.loggedIn === true && !me.sessionEnded;
  return lastSessionAlive;
}

/** URL do aviso de sessão encerrada (mesmo destino do middleware). */
export function sessionEndedLoginUrl(): string {
  return appUrl("/login?session=ended");
}

export async function panelLogin(
  email: string,
  password: string,
): Promise<{ ok: boolean; error?: string; user?: PanelUser; canWatch?: boolean }> {
  const res = await fetch(apiUrl("/api/panel/login"), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
    // Sem timeout o botão ficava em "Aguarde…" para sempre quando a rede
    // falhava — o usuário achava que nada tinha acontecido.
    signal: AbortSignal.timeout(20_000),
  });
  const data = (await readJson<{ ok: boolean; error?: string; user?: PanelUser; canWatch?: boolean }>(res)) ?? { ok: false };
  if (!res.ok && !data.error) return { ok: false, error: "Não foi possível entrar. Tente novamente." };
  return data;
}

export async function panelRegister(input: {
  name: string;
  email: string;
  password: string;
  whatsapp?: string;
}): Promise<{ ok: boolean; error?: string; user?: PanelUser }> {
  const res = await fetch(apiUrl("/api/panel/register"), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(20_000),
  });
  const data = (await readJson<{ ok: boolean; error?: string; user?: PanelUser }>(res)) ?? { ok: false };
  if (!res.ok && !data.error) return { ok: false, error: "Não foi possível criar a conta. Tente novamente." };
  return data;
}

export async function panelLogout(): Promise<void> {
  try {
    await fetch(apiUrl("/api/panel/logout"), { method: "POST" });
  } catch {
    /* sair localmente mesmo se a rota falhar */
  } finally {
    /* tudoFixHistorico: o histórico/lista são por navegador (localStorage)
       — sem limpar aqui, o próximo acesso no mesmo navegador veria o
       "Continuar assistindo" de quem saiu. As chaves vivem em
       components/store.tsx (syncLocalDataForUser / nf.lastUser). */
    try {
      if (typeof window !== "undefined") {
        window.localStorage.removeItem("nf.progress");
        window.localStorage.removeItem("nf.mylist");
        window.localStorage.removeItem("nf.lastUser");
      }
    } catch {
      /* ignore */
    }
  }
}

export async function fetchPanelPlans(): Promise<PanelPlan[]> {
  const res = await fetch(apiUrl("/api/panel/plans"), { cache: "no-store" });
  const data = (await readJson<{ plans?: PanelPlan[] } | PanelPlan[]>(res)) ?? {};
  return Array.isArray(data) ? data : data.plans ?? [];
}

export async function fetchPanelCatalog(
  kind: "movie" | "series" | "live",
  opts?: { category_id?: string; limit?: number; offset?: number },
): Promise<PanelCatalogItem[]> {
  const params = new URLSearchParams({ kind });
  if (opts?.category_id) params.set("category_id", opts.category_id);
  if (opts?.limit) params.set("limit", String(opts.limit));
  if (opts?.offset) params.set("offset", String(opts.offset));
  const res = await fetch(apiUrl(`/api/panel/catalog?${params.toString()}`), { cache: "no-store" });
  if (!res.ok) return [];
  return normalizePanelCatalog(await readJson(res), kind);
}

export async function fetchPanelInfo(
  type: "movie" | "series",
  id: number,
): Promise<Record<string, unknown> | null> {
  // tudo24: sem try/catch, uma falha de rede deixava a promise rejeitada e
  // os metadados do detalhe (sinopse/gêneros) sumiam sem explicação.
  try {
    const res = await fetch(apiUrl(`/api/panel/info?type=${type}&id=${id}`), { cache: "no-store" });
    if (!res.ok) return null;
    return await readJson<Record<string, unknown>>(res);
  } catch {
    return null;
  }
}

export async function fetchPanelEpg(streamId: number): Promise<PanelEpgProgramme[]> {
  try {
    const res = await fetch(apiUrl(`/api/panel/epg?stream_id=${streamId}`), { cache: "no-store" });
    if (!res.ok) return [];
    const data = (await readJson<unknown>(res)) as
      | { programmes?: unknown[]; epg?: unknown[] }
      | unknown[]
      | null;
    const list = Array.isArray(data) ? data : data?.programmes ?? data?.epg ?? [];
    return list
      .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === "object")
      .map((entry) => ({
        title: str(entry.title ?? entry.name) ?? "Programação",
        start: str(entry.start),
        stop: str(entry.stop),
        description: str(entry.description ?? entry.desc),
      }));
  } catch {
    return [];
  }
}

export async function createPanelOrder(
  planId: number,
  whatsapp?: string,
  /** "Gerar novo Pix": força uma cobrança nova na API em vez de devolver o QR do pedido pendente. */
  forceNew?: boolean,
  /** tudo42: CPF do cliente — só o NuPay exige (shopper.document). */
  document?: string,
): Promise<PanelOrder> {
  const res = await fetch(apiUrl("/api/panel/order"), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      plan_id: planId,
      whatsapp: whatsapp || undefined,
      force_new: forceNew ? true : undefined,
      document: document || undefined,
    }),
  });
  const raw = (await readJson<Record<string, unknown>>(res)) ?? {};
  // O PHP responde {success, message, ...} e o front esperava {ok, error}:
  // sem esta normalização o pedido SEMPRE parecia falhar (ok undefined) e
  // o QR nunca aparecia — mesmo com o token válido. Mapeia os dois formatos.
  const data = raw as PanelOrder & { success?: boolean; message?: string };
  const ok = data.ok ?? data.success ?? false;
  if (!res.ok && !data.error && !data.message) {
    return { ok: false, error: "Não foi possível criar o pedido. Tente novamente." };
  }
  // BUG do tudo6: o PHP devolve o Pix como qr_code / qr_code_base64 e o
  // front só lia pix_code / pix_qr_url — o gateway CRIava o Pix, o pedido
  // ficava ok, mas QR e copia e cola NUNCA apareciam na tela. Mapeia os
  // nomes do PHP para os do front quando os pix_* não vierem.
  const nonEmpty = (v: unknown): string | undefined =>
    typeof v === "string" && v.trim() !== "" ? v : undefined;
  const errorMsg =
    nonEmpty(data.error) ??
    nonEmpty(data.message) ??
    (!ok ? "Não foi possível criar o pedido. Tente novamente." : undefined);
  return {
    ...data,
    ok: Boolean(ok),
    error: errorMsg,
    pix_code: nonEmpty(data.pix_code) ?? nonEmpty(data.qr_code),
    pix_qr_url: nonEmpty(data.pix_qr_url) ?? nonEmpty(data.qr_code_base64),
  };
}

export async function fetchPanelOrderStatus(
  orderId: number | string,
): Promise<PanelOrderStatus | null> {
  try {
    const res = await fetch(apiUrl(`/api/panel/order-status?order_id=${orderId}`), { cache: "no-store" });
    if (!res.ok) return null;
    return await readJson<PanelOrderStatus>(res);
  } catch {
    return null;
  }
}

/**
 * tudo51 (B3): pedido `pending` mais recente do usuário logado, para
 * retomar a tela de pagamento quando ele sai e volta a /planos. Devolve
 * null quando não há pendente. O PHP responde
 * `{ok:true, order:{id, plan_id, amount, status, pix_code, pix_qr_url,
 * payment_url, gateway, gateway_ref, created_at} | null}` — mapeia para o
 * formato PanelOrder que a página já sabe exibir (mode vem do gateway).
 */
export async function fetchPanelPendingOrder(): Promise<PanelOrder | null> {
  try {
    const res = await fetch(apiUrl("/api/panel/my-pending-order"), { cache: "no-store" });
    if (!res.ok) return null;
    const data = (await readJson<{
      ok?: boolean;
      order?: {
        id?: number | string;
        plan_id?: number;
        amount?: number;
        status?: string;
        pix_code?: string | null;
        pix_qr_url?: string | null;
        payment_url?: string | null;
        gateway?: string | null;
        created_at?: string | null;
      } | null;
    }>(res)) ?? {};
    const order = data.order;
    if (!order || order.status !== "pending") return null;
    const gateway = typeof order.gateway === "string" ? order.gateway.toLowerCase() : "";
    return {
      ok: true,
      order_id: order.id,
      amount: order.amount,
      pix_code: order.pix_code ?? undefined,
      pix_qr_url: order.pix_qr_url ?? undefined,
      payment_url: order.payment_url ?? undefined,
      gateway: order.gateway ?? undefined,
      created_at: order.created_at ?? undefined,
      mode:
        gateway === "nupay" ? "nupay" : gateway === "picpay" ? "picpay" : gateway === "manual" ? "manual" : undefined,
      plan_id: order.plan_id ?? undefined,
    };
  } catch {
    return null;
  }
}

/**
 * tudo51 (A3): equivalente de um título do catálogo curado (TMDB) no
 * painel — para o Play do modal TMDB e da prévia hover não caírem no
 * Navegar. Busca nas duas abas e prefere o match exato de título limpo;
 * sem `panel`, não é tocável (o curado de visitante não tem painel).
 */
export async function findPanelEquivalent(name: string): Promise<CatalogueEntry | null> {
  const q = encodeURIComponent(name.trim());
  if (!q) return null;
  try {
    const [movies, series] = await Promise.all(
      (["movie", "series"] as const).map(async (tab) => {
        const res = await fetch(apiUrl(`/api/catalogue?tab=${tab}&q=${q}&limit=5`), {
          cache: "no-store",
        });
        if (!res.ok) return null;
        return readJson<{ results?: CatalogueEntry[] }>(res);
      }),
    );
    const all = [...(movies?.results ?? []), ...(series?.results ?? [])].filter(
      (entry): entry is CatalogueEntry => Boolean(entry?.panel),
    );
    if (all.length === 0) return null;
    const clean = cleanTitle(name).title.toLowerCase();
    return (
      all.find((entry) => cleanTitle(entry.name).title.toLowerCase() === clean) ?? all[0]
    );
  } catch {
    return null;
  }
}

export function formatBRL(value: number): string {
  return value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

/** "2026-12-14T..." -> "14/12/2026"; devolve o texto cru se não for data. */
export function formatDateBR(value?: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString("pt-BR");
}
