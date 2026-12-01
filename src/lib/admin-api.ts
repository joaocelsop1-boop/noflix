import "server-only";

import { NextResponse } from "next/server";
import { phpApi, phpMe } from "@/lib/php";

/**
 * Rotas /api/admin/* — verificação de admin.
 *
 * O admin é o mesmo do resto do app: a sessão PHP (cookie repassado do
 * navegador) e o `me` do PHP traz user.role; sem role "admin", ninguém é
 * admin (fail-closed, igual à aba Desenvolvedor nas Configurações). O PHP
 * também impõe admin nas actions (api_require_admin), então a checagem
 * aqui é a primeira camada e a do PHP é a segunda.
 */
export async function requireAdminCookies(
  request: Request,
): Promise<{ cookies: string } | NextResponse> {
  const cookies = request.headers.get("cookie") ?? "";
  const me = await phpMe(cookies);
  if (!me || !me.loggedIn || me.user?.role !== "admin") {
    return NextResponse.json(
      { ok: false, error: "Acesso restrito ao administrador." },
      { status: 403 },
    );
  }
  return { cookies };
}

/** Repassa uma action admin ao PHP (que impõe admin de novo) e devolve. */
export async function proxyAdminAction(
  action: string,
  request: Request,
  method: "GET" | "POST",
  body?: unknown,
): Promise<NextResponse> {
  const admin = await requireAdminCookies(request);
  if (admin instanceof NextResponse) return admin;
  const result = await phpApi(action, { method, cookies: admin.cookies, body });
  if (result.status === 502) {
    return NextResponse.json(
      { ok: false, error: "Servidor indisponível. Tente de novo em instantes." },
      { status: 502 },
    );
  }
  const res = NextResponse.json(result.data, { status: result.status });
  for (const cookie of result.setCookie) res.headers.append("set-cookie", cookie);
  return res;
}
