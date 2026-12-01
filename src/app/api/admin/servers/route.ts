import { proxyAdminAction } from "@/lib/admin-api";

export const dynamic = "force-dynamic";

/** GET /api/admin/servers — lista os servidores do painel (admin). */
export async function GET(request: Request) {
  return proxyAdminAction("admin_servers_list", request, "GET");
}

/** POST /api/admin/servers — cria um servidor do painel (admin). */
export async function POST(request: Request) {
  let body: unknown = {};
  try {
    body = await request.json();
  } catch {
    body = {};
  }
  return proxyAdminAction("admin_servers_create", request, "POST", body);
}
