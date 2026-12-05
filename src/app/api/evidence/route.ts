import type { NextRequest } from "next/server";
import { getScenario, runScenario } from "@/lib/sim/scenarios";
import { TelemetryStore } from "@/lib/telemetry/store";

/** Resolve any evidence ref for a scenario run (telemetry is deterministic per seed). */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const scenario = sp.get("scenario") ?? "";
  const seed = Number(sp.get("seed"));
  const ref = sp.get("ref") ?? "";
  if (!getScenario(scenario) || !Number.isInteger(seed) || seed < 0 || !ref) {
    return Response.json({ error: "scenario, seed and ref are required" }, { status: 400 });
  }
  const store = new TelemetryStore(runScenario(scenario, seed).bundle);
  const item = store.resolveRef(ref);
  if (!item) return Response.json({ error: `${ref} not found` }, { status: 404 });
  return Response.json(item.kind === "trace" ? { ...item, spans: item.spans.slice(0, 80) } : item, {
    headers: { "cache-control": "public, max-age=86400, immutable" },
  });
}
