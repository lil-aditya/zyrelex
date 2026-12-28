import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import type { RunSource } from "../orchestrator/events";
import type { RunCheckpoint } from "../orchestrator/run";
import type { TelemetryBundle } from "../sim/types";

/**
 * Continuation tokens: a suspended run's checkpoint, compressed and signed
 * with HMAC-SHA256. The browser holds the token and hands it back to resume,
 * so a run can span several serverless invocations with no shared storage.
 * Signing stops a client from editing the run's state (budgets, findings);
 * the deadline and a slice cap bound how long a token stays useful.
 */
export interface Continuation {
  cp: RunCheckpoint;
  source: RunSource;
  memory: boolean;
  /** Uploaded telemetry has no seed to rebuild from, so it travels with the token. */
  upload?: TelemetryBundle;
}

const MAX_SLICES = 40;
const MAX_INFLATED_BYTES = 24 * 1024 * 1024;
let ephemeral: Buffer | undefined;

function secret(): Buffer {
  const configured = process.env.RUN_TOKEN_SECRET ?? (process.env.GEMINI_API_KEY ? `derived:${process.env.GEMINI_API_KEY}` : undefined);
  if (configured) return createHash("sha256").update(`warroom-run-token|${configured}`).digest();
  // Local dev without any secret: valid for this process only.
  return (ephemeral ??= randomBytes(32));
}

export function signContinuation(c: Continuation): string {
  const body = deflateRawSync(Buffer.from(JSON.stringify(c))).toString("base64url");
  const mac = createHmac("sha256", secret()).update(body).digest("base64url");
  return `${body}.${mac}`;
}

export function verifyContinuation(token: string): Continuation {
  const dot = token.lastIndexOf(".");
  if (dot <= 0) throw new Error("Malformed continuation token");
  const body = token.slice(0, dot);
  const mac = Buffer.from(token.slice(dot + 1), "base64url");
  const expected = createHmac("sha256", secret()).update(body).digest();
  if (mac.length !== expected.length || !timingSafeEqual(mac, expected)) throw new Error("Invalid continuation token");
  const c = JSON.parse(inflateRawSync(Buffer.from(body, "base64url"), { maxOutputLength: MAX_INFLATED_BYTES }).toString()) as Continuation;
  if (c.cp?.v !== 1) throw new Error("Unsupported checkpoint version");
  if (Date.now() > c.cp.deadline + 60_000) throw new Error("This run ran out of time and can no longer be resumed");
  if (c.cp.slices > MAX_SLICES) throw new Error("This run exceeded the maximum number of slices");
  return c;
}
