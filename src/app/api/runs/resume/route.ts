import { z } from "zod";
import { serverLLMConfigured } from "@/lib/llm/config";
import { checkRateLimit } from "@/lib/server/run-store";
import { verifyContinuation } from "@/lib/server/run-token";
import { streamInvestigation } from "@/lib/server/stream-investigation";
import { getScenario, runScenario } from "@/lib/sim/scenarios";
import type { TelemetryBundle } from "@/lib/sim/types";

export const maxDuration = 300;

const Body = z.object({
  token: z.string().min(10).max(16_000_000),
  apiKey: z.string().min(20).max(200).optional(),
});

/** Continue a sliced investigation from its signed checkpoint and stream the next slice. */
export async function POST(req: Request) {
  let parsed: z.infer<typeof Body>;
  try {
    parsed = Body.parse(await req.json());
  } catch {
    return Response.json({ error: "Invalid resume request" }, { status: 400 });
  }
  let c;
  try {
    c = verifyContinuation(parsed.token);
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Invalid continuation token" }, { status: 400 });
  }
  if (!parsed.apiKey && !serverLLMConfigured()) return Response.json({ error: "No LLM key available to continue this run." }, { status: 503 });
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  const limit = await checkRateLimit(`resume:${ip}`, 120, 600);
  if (!limit.ok) return Response.json({ error: "Too many requests; try again shortly." }, { status: 429 });

  let bundle: TelemetryBundle;
  if (c.source.kind === "scenario") {
    if (!getScenario(c.source.scenarioId)) return Response.json({ error: "Unknown scenario" }, { status: 400 });
    bundle = runScenario(c.source.scenarioId, c.source.seed).bundle;
  } else if (c.upload) {
    bundle = c.upload;
  } else {
    return Response.json({ error: "The checkpoint has no telemetry" }, { status: 400 });
  }

  return streamInvestigation({
    runId: c.cp.runId,
    bundle,
    source: c.source,
    mode: c.cp.mode,
    memoryOn: c.memory,
    ...(parsed.apiKey ? { apiKey: parsed.apiKey } : {}),
    signal: req.signal,
    resumeFrom: c.cp,
  });
}
