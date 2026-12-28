import type { RunEvent } from "../orchestrator/events";

/** The server sends a keep-alive every 10 s; this much silence means the stream is dead. */
const STALL_MS = 30_000;
const MAX_SLICES = 40;

type Frame = RunEvent | { type: "run.checkpoint"; slice: number; token: string };

/**
 * Start an investigation and follow it to the end. Each request streams
 * Server-Sent Events (POST, so not EventSource). When the server ends a time
 * slice it sends a signed checkpoint, and this resumes the run with
 * POST /api/runs/resume, so the caller sees one continuous event stream.
 */
export async function streamRun(
  body: Record<string, unknown>,
  onEvent: (e: RunEvent) => void,
  signal: AbortSignal,
  onSlice?: (slice: number) => void,
): Promise<void> {
  let url = "/api/runs";
  let payload: Record<string, unknown> = body;
  for (let i = 0; i < MAX_SLICES; i++) {
    const token = await streamOnce(url, payload, onEvent, signal, i > 0);
    if (!token) return;
    onSlice?.(i + 1);
    url = "/api/runs/resume";
    payload = { token, ...(typeof body.apiKey === "string" ? { apiKey: body.apiKey } : {}) };
  }
  throw new Error("The run did not finish within the slice limit.");
}

/** One request. Returns a continuation token if the server checkpointed, null if the run ended. */
async function streamOnce(url: string, body: Record<string, unknown>, onEvent: (e: RunEvent) => void, signal: AbortSignal, isResume: boolean): Promise<string | null> {
  let res: Response;
  try {
    res = await post(url, body, signal);
  } catch (e) {
    if (signal.aborted || !isResume) throw e;
    res = await post(url, body, signal); // one retry for a flaky resume
  }
  if (!res.ok || !res.body) {
    let msg = `HTTP ${res.status}`;
    try {
      const j = await res.json();
      if (j?.error) msg = j.error;
    } catch {
      /* ignore */
    }
    throw new Error(msg);
  }

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  const started = Date.now();
  let last = started;
  let finished = false;
  let stalled = false;
  let token: string | null = null;
  const watchdog = setInterval(() => {
    if (Date.now() - last > STALL_MS) {
      stalled = true;
      void reader.cancel().catch(() => undefined);
    }
  }, 5_000);
  let buf = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      last = Date.now();
      buf += value;
      let idx: number;
      while ((idx = buf.indexOf("\n\n")) >= 0) {
        const frame = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const data = frame
          .split("\n")
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).trimStart())
          .join("\n");
        if (!data) continue;
        let parsed: Frame;
        try {
          parsed = JSON.parse(data) as Frame;
        } catch {
          continue; // malformed frame — skip
        }
        if (parsed.type === "run.checkpoint") {
          token = parsed.token;
          continue;
        }
        if (parsed.type === "run.completed" || parsed.type === "run.failed") finished = true;
        onEvent(parsed);
      }
    }
  } finally {
    clearInterval(watchdog);
  }
  if (signal.aborted || finished) return null;
  if (token) return token;
  const after = Math.round((last - started) / 1000);
  throw new Error(
    stalled
      ? `The server stopped responding ${after}s into this request. The hosting platform may have hit its function time limit; try Lean mode in Settings, or watch a recorded run.`
      : `The connection closed ${after}s into this request, before the investigation finished.`,
  );
}

function post(url: string, body: Record<string, unknown>, signal: AbortSignal) {
  return fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal });
}
