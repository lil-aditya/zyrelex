import { z } from "zod";
import { applyInTwin } from "@/lib/remediation/apply";
import { checkRateLimit } from "@/lib/server/run-store";
import { ACTION_TYPES } from "@/lib/sim/types";

const Body = z.object({
  scenarioId: z.string().min(1).max(80),
  seed: z.number().int().min(0).max(1_000_000),
  action: z.object({ type: z.enum(ACTION_TYPES), target: z.string().min(1).max(80) }),
  /** Who signed off, as entered in the UI (audit trail only). */
  approver: z.string().max(80).optional(),
});

/** Approve & apply a remediation in the digital twin. Deterministic, no model calls, nothing real is executed. */
export async function POST(req: Request) {
  let body: z.infer<typeof Body>;
  try {
    body = Body.parse(await req.json());
  } catch {
    return Response.json({ error: "Invalid request" }, { status: 400 });
  }
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  if (!(await checkRateLimit(`apply:${ip}`, 60, 600)).ok) return Response.json({ error: "Too many requests" }, { status: 429 });
  try {
    const r = applyInTwin(body.scenarioId, body.seed, body.action);
    if (r.result.policy.decision === "deny") return Response.json({ error: `Policy denies this action: ${r.result.policy.reasons.join("; ")}` }, { status: 403 });
    return Response.json({ ...r, approvedBy: body.approver ?? null, approvedAt: Date.now() });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Could not apply the action" }, { status: 400 });
  }
}
