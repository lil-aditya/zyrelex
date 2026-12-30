import { z } from "zod";
import { proposeDetection } from "@/lib/remediation/prevention";
import { checkRateLimit } from "@/lib/server/run-store";
import { getScenario, runScenario } from "@/lib/sim/scenarios";
import { TelemetryStore } from "@/lib/telemetry/store";

const Body = z.object({
  scenarioId: z.string().min(1).max(80),
  seed: z.number().int().min(0).max(1_000_000),
  /** The diagnosed root-cause service, as the report named it. */
  service: z.string().min(1).max(80),
});

/**
 * Write and backtest a detection rule for a simulated incident and a
 * diagnosis. Deterministic, no model calls. Live runs carry this in their
 * remediation event; recordings made before it existed ask here.
 */
export async function POST(req: Request) {
  let body: z.infer<typeof Body>;
  try {
    body = Body.parse(await req.json());
  } catch {
    return Response.json({ error: "Invalid request" }, { status: 400 });
  }
  if (!getScenario(body.scenarioId)) return Response.json({ error: "Unknown scenario" }, { status: 404 });
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  if (!(await checkRateLimit(`prevent:${ip}`, 60, 600)).ok) return Response.json({ error: "Too many requests" }, { status: 429 });
  const store = new TelemetryStore(runScenario(body.scenarioId, body.seed).bundle);
  const view = proposeDetection(store, { service: body.service });
  return Response.json({ prevention: view });
}
