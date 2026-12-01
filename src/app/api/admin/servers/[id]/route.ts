import { proxyAdminAction } from "@/lib/admin-api";

export const dynamic = "force-dynamic";

type RouteParams = { params: Promise<{ id: string }> };

/** PUT /api/admin/servers/[id] — atualiza um servidor do painel (admin). */
export async function PUT(request: Request, { params }: RouteParams) {
  const { id } = await params;
  let body: Record<string, unknown> = {};
  try {
    body = await request.json();
  } catch {
    body = {};
  }
  return proxyAdminAction("admin_servers_update", request, "POST", { ...body, id });
}

/** DELETE /api/admin/servers/[id] — exclui um servidor do painel (admin). */
export async function DELETE(request: Request, { params }: RouteParams) {
  const { id } = await params;
  return proxyAdminAction("admin_servers_delete", request, "POST", { id });
}
