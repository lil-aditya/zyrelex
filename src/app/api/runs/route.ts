import { connection } from "next/server";
import { z } from "zod";
import { buildLLMClient, serverLLMConfigured } from "@/lib/llm/config";
import type { RunEvent, RunSource } from "@/lib/orchestrator/events";
import { runInvestigation } from "@/lib/orchestrator/run";
import { serverMemory } from "@/lib/server/memory";
import { checkRateLimit, getRunStore } from "@/lib/server/run-store";
import { getScenario, runScenario } from "@/lib/sim/scenarios";
import type { TelemetryBundle } from "@/lib/sim/types";
import { bundleFromRawLogs, bundleFromUpload } from "@/lib/telemetry/ingest";

export const maxDuration = 300;

const Body = z
  .object({
    scenarioId: z.string().optional(),
    seed: z.number().int().min(0).max(1_000_000).optional(),
    upload: z.unknown().optional(),
    rawLogs: z.object({ text: z.string().min(1).max(2_000_000), alertTitle: z.string().min(3).max(300), alertService: z.string().max(80).optional() }).optional(),
    mode: z.enum(["standard", "lean"]).default("standard"),
    memory: z.boolean().default(true),
    apiKey: z.string().min(20).max(200).optional(),
  })
  .refine((b) => Boolean(b.scenarioId) || b.upload !== undefined || Boolean(b.rawLogs), { message: "Provide scenarioId, upload or rawLogs" });

function clientIp(req: Request): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "local";
}

function json(status: number, body: Record<string, unknown>) {
  return Response.json(body, { status });
}

/** Start an investigation and stream its events as Server-Sent Events. */
export async function POST(req: Request) {
  let parsed: z.infer<typeof Body>;
  try {
    parsed = Body.parse(await req.json());
  } catch (e) {
    return json(400, { error: e instanceof z.ZodError ? e.issues.map((i) => i.message).join("; ") : "Invalid JSON body" });
  }

  // Resolve the telemetry bundle.
  let bundle: TelemetryBundle;
  let source: RunSource;
  try {
    if (parsed.scenarioId) {
      const def = getScenario(parsed.scenarioId);
      if (!def) return json(404, { error: `Unknown scenario ${parsed.scenarioId}` });
      const seed = parsed.seed ?? Math.floor(Math.random() * 10_000);
      bundle = runScenario(def.id, seed).bundle;
      source = { kind: "scenario", scenarioId: def.id, seed, title: def.title };
    } else if (parsed.rawLogs) {
      bundle = bundleFromRawLogs(parsed.rawLogs.text, parsed.rawLogs.alertTitle, parsed.rawLogs.alertService);
      source = { kind: "upload", title: parsed.rawLogs.alertTitle };
    } else {
      bundle = bundleFromUpload(parsed.upload);
      source = { kind: "upload", title: bundle.meta.title };
    }
  } catch (e) {
    const msg = e instanceof z.ZodError ? e.issues.slice(0, 5).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") : e instanceof Error ? e.message : String(e);
    return json(400, { error: `Could not load telemetry: ${msg}` });
  }

  // Abuse protection: per-IP window + daily cap on the server's own key.
  const byok = Boolean(parsed.apiKey);
  if (!byok && !serverLLMConfigured()) {
    return json(503, { error: "This deployment has no server LLM key. Open Settings and paste your own Gemini API key (free at aistudio.google.com)." });
  }
  const ip = clientIp(req);
  const perIp = await checkRateLimit(`ip:${ip}:${byok ? "byok" : "srv"}`, byok ? 20 : Number(process.env.RUNS_PER_IP_PER_10MIN ?? 5), 600);
  if (!perIp.ok) return json(429, { error: "Too many investigations from your address. Try again in a few minutes, or watch a recorded run." });
  if (!byok) {
    const daily = await checkRateLimit("server-key-daily", Number(process.env.MAX_SERVER_RUNS_PER_DAY ?? 60), 86_400);
    if (!daily.ok) return json(429, { error: "The demo's shared LLM quota for today is used up. Paste your own free Gemini key in Settings, or watch a recorded run." });
  }

  const runId = crypto.randomUUID().slice(0, 8);
  const abort = new AbortController();
  req.signal.addEventListener("abort", () => abort.abort(), { once: true });
  const maxDurationMs = Math.min(285, Number(process.env.RUN_MAX_SECONDS ?? 270)) * 1000;
  const events: RunEvent[] = [];
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const send = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          closed = true;
        }
      };
      const heartbeat = setInterval(() => send(`: keep-alive ${Date.now()}\n\n`), 10_000);
      let status = "failed";
      try {
        status = await runInvestigation({
          runId,
          bundle,
          source,
          mode: parsed.mode,
          signal: abort.signal,
          maxDurationMs,
          makeLLM: (hooks, deadline) => buildLLMClient({ byokKey: parsed.apiKey }, { hooks, deadline }),
          ...(parsed.memory ? { memory: serverMemory() } : {}),
          emit: (event) => {
            events.push(event);
            send(`id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`);
          },
        });
      } finally {
        clearInterval(heartbeat);
        // Persist for sharing / replay (never includes the visitor's API key).
        const report = events.find((e) => e.type === "report");
        const done = events.find((e) => e.type === "run.completed");
        try {
          await getRunStore().save({
            id: runId,
            createdAt: Date.now(),
            title: source.title,
            ...(source.kind === "scenario" ? { scenarioId: source.scenarioId, seed: source.seed } : {}),
            status,
            ...(report?.type === "report" ? { rootCause: `${report.report.root_cause.service} · ${report.report.root_cause.category}` } : {}),
            ...(done?.type === "run.completed" ? { durationMs: done.durationMs } : {}),
            events,
          });
        } catch {
          /* persistence is best-effort */
        }
        if (!closed) {
          closed = true;
          controller.close();
        }
      }
    },
    cancel() {
      abort.abort();
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
      "x-run-id": runId,
    },
  });
}

/** Recent runs (metadata only). */
export async function GET() {
  await connection();
  try {
    const runs = await getRunStore().list(25);
    return Response.json({ runs, storage: getRunStore().kind });
  } catch (e) {
    return json(500, { error: e instanceof Error ? e.message : "Failed to list runs" });
  }
}
