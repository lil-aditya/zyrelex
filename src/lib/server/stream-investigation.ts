import { buildLLMClient } from "../llm/config";
import type { RunEvent, RunMode, RunSource } from "../orchestrator/events";
import { runInvestigation, type RunCheckpoint, type Strategy } from "../orchestrator/run";
import type { TelemetryBundle } from "../sim/types";
import { serverMemory } from "./memory";
import { getRunStore } from "./run-store";
import { signContinuation } from "./run-token";

/**
 * Serverless platforms cap a function's duration (60 s on some plans). When
 * SLICE_SECONDS is set (default 45 on Vercel), each request runs one slice:
 * no new model calls after SLICE_SECONDS-12 s, in-flight calls aborted at
 * SLICE_SECONDS. The stream then ends with a signed checkpoint and the client
 * resumes with POST /api/runs/resume.
 */
export function sliceConfig() {
  const seconds = Number(process.env.SLICE_SECONDS ?? (process.env.VERCEL ? 45 : 0));
  return seconds > 0 ? { softMs: Math.max(5, seconds - 12) * 1000, hardMs: seconds * 1000 } : undefined;
}

export function runBudgetMs(sliced: boolean) {
  return Number(process.env.RUN_MAX_SECONDS ?? (sliced ? 360 : 270)) * 1000;
}

export interface StreamArgs {
  runId: string;
  bundle: TelemetryBundle;
  source: RunSource;
  mode: RunMode;
  memoryOn: boolean;
  strategy?: Strategy;
  apiKey?: string;
  signal: AbortSignal;
  resumeFrom?: RunCheckpoint;
}

export function streamInvestigation(args: StreamArgs): Response {
  const slice = sliceConfig();
  const abort = new AbortController();
  args.signal.addEventListener("abort", () => abort.abort(), { once: true });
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
          runId: args.runId,
          bundle: args.bundle,
          source: args.source,
          mode: args.mode,
          signal: abort.signal,
          maxDurationMs: runBudgetMs(Boolean(slice)),
          makeLLM: (hooks, deadline) => buildLLMClient({ byokKey: args.apiKey }, { hooks, deadline }),
          ...(args.memoryOn ? { memory: serverMemory() } : {}),
          ...(args.strategy ? { strategy: args.strategy } : {}),
          ...(slice ? { slice } : {}),
          ...(args.resumeFrom ? { resumeFrom: args.resumeFrom } : {}),
          onCheckpoint: (cp) => {
            const token = signContinuation({ cp, source: args.source, memory: args.memoryOn, ...(args.source.kind === "upload" ? { upload: args.bundle } : {}) });
            send(`data: ${JSON.stringify({ type: "run.checkpoint", slice: cp.slices, token })}\n\n`);
          },
          emit: (event) => {
            events.push(event);
            send(`id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`);
          },
        });
      } finally {
        clearInterval(heartbeat);
        await persist(args, events, status);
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
      "x-run-id": args.runId,
    },
  });
}

/** Store the run for sharing / replay, appending this slice's events to earlier ones when this instance (or Redis) has them. Never includes an API key or token. */
async function persist(args: StreamArgs, events: RunEvent[], status: string) {
  try {
    const store = getRunStore();
    const prior = args.resumeFrom ? await store.get(args.runId) : null;
    const all = [...(prior?.events ?? []), ...events];
    const report = all.find((e) => e.type === "report");
    const done = all.find((e) => e.type === "run.completed");
    await store.save({
      id: args.runId,
      createdAt: prior?.createdAt ?? Date.now(),
      title: args.source.title,
      ...(args.source.kind === "scenario" ? { scenarioId: args.source.scenarioId, seed: args.source.seed } : {}),
      status: status === "suspended" ? "running" : status,
      ...(report?.type === "report" ? { rootCause: `${report.report.root_cause.service} · ${report.report.root_cause.category}` } : {}),
      ...(done?.type === "run.completed" ? { durationMs: done.durationMs } : {}),
      events: all,
    });
  } catch {
    /* persistence is best-effort */
  }
}
