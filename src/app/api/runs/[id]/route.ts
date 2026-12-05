import { getRunStore } from "@/lib/server/run-store";

export async function GET(_req: Request, ctx: RouteContext<"/api/runs/[id]">) {
  const { id } = await ctx.params;
  if (!/^[a-z0-9-]{4,40}$/i.test(id)) return Response.json({ error: "Invalid run id" }, { status: 400 });
  const run = await getRunStore().get(id);
  if (!run) return Response.json({ error: "Run not found (runs are kept in memory unless Redis is configured)" }, { status: 404 });
  return Response.json(run);
}
