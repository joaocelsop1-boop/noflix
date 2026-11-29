import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/**
 * tudo43: callback do PicPay. A API do PicPay exige um callbackUrl na
 * criação do pagamento e avisa por POST quando o status muda. Não usamos
 * webhook — a confirmação é por polling no order_status — então aqui só
 * devolvemos 200 para o PicPay não ficar retentando.
 */
export async function POST() {
  return NextResponse.json({ ok: true });
}

export async function GET() {
  return NextResponse.json({ ok: true });
}
