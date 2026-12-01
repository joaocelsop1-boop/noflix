import { proxyAdminAction } from "@/lib/admin-api";

export const dynamic = "force-dynamic";

type RouteParams = { params: Promise<{ id: string }> };

/** POST /api/admin/servers/[id]/activate — ativa um servidor do painel (admin). */
export async function POST(request: Request, { params }: RouteParams) {
  const { id } = await params;
  return proxyAdminAction("admin_servers_activate", request, "POST", { id });
}
