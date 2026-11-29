import { NextResponse } from "next/server";
import { phpApi, phpResponse } from "@/lib/php";

export const dynamic = "force-dynamic";

/** POST /api/panel/order { plan_id, whatsapp?, force_new?, document? } — forwards to PHP create_order. */
export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid-body" }, { status: 400 });
  }
  const { plan_id, whatsapp, force_new, document } = (body ?? {}) as {
    plan_id?: unknown;
    whatsapp?: unknown;
    force_new?: unknown;
    document?: unknown;
  };
  if (plan_id === undefined || plan_id === null || String(plan_id).trim() === "") {
    return NextResponse.json({ ok: false, error: "missing-plan" }, { status: 400 });
  }
  // tudo42-fix: criar o Pix pode demorar — o sandbox do PagBank leva
  // ~14s por chamada e são 2 chamadas seguidas (criar pedido + buscar o
  // QR). O limite padrão do proxy (15s) abortava e o cliente via o erro
  // genérico "panel-unavailable". 60s cobre as 2 chamadas com folga.
  const result = await phpApi("create_order", {
    method: "POST",
    timeoutMs: 60_000,
    body: {
      plan_id,
      ...(typeof whatsapp === "string" && whatsapp.trim() ? { whatsapp: whatsapp.trim() } : {}),
      ...(force_new ? { force_new: true } : {}),
      // tudo42: CPF do cliente — só o NuPay usa (shopper.document).
      ...(typeof document === "string" && document.trim() ? { document: document.trim() } : {}),
    },
    cookies: request.headers.get("cookie"),
  });
  return phpResponse(result);
}
