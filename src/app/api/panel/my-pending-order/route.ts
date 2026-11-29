import { NextResponse } from "next/server";
import { phpApi, phpResponse } from "@/lib/php";

export const dynamic = "force-dynamic";

/**
 * tudo51 (B3): GET /api/panel/my-pending-order — devolve o pedido `pending`
 * mais recente do usuário logado (`{ok:true, order:{...} | null}`), para a
 * página /planos retomar o QR e o polling quando o cliente sai e volta.
 * Encaminha para a action PHP `my_pending_order`, como order-status faz
 * com `order_status`. Não cria pedido novo.
 */
export async function GET(request: Request) {
  const result = await phpApi("my_pending_order", {
    cookies: request.headers.get("cookie"),
    timeoutMs: 15_000,
  });
  if (!result || typeof result.data !== "object" || result.data === null) {
    return NextResponse.json({ ok: false, order: null }, { status: 502 });
  }
  return phpResponse(result);
}
