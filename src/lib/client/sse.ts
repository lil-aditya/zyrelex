import type { RunEvent } from "../orchestrator/events";

/** The server sends a keep-alive every 10 s; this much silence means the stream is dead. */
const STALL_MS = 30_000;

/**
 * POST + Server-Sent Events reader (EventSource can't POST). Parses the
 * `data:` frames, ignores keep-alive comments, and surfaces HTTP errors.
 * A watchdog turns a silent stream (e.g. the hosting platform stopped the
 * function) into an error instead of a page that waits forever.
 */
export async function streamRun(body: Record<string, unknown>, onEvent: (e: RunEvent) => void, signal: AbortSignal): Promise<void> {
  const res = await fetch("/api/runs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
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
      let event: RunEvent;
      try {
        event = JSON.parse(data) as RunEvent;
      } catch {
        continue; // malformed frame — skip
      }
      if (event.type === "run.completed" || event.type === "run.failed") finished = true;
      onEvent(event);
    }
    }
  } finally {
    clearInterval(watchdog);
  }
  if (signal.aborted || finished) return;
  const after = Math.round((last - started) / 1000);
  throw new Error(
    stalled
      ? `The server stopped responding ${after}s into the run. The hosting platform may have hit its function time limit; try Lean mode in Settings, or watch a recorded run.`
      : `The connection closed ${after}s into the run, before the investigation finished.`,
  );
}
