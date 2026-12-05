import type { HypothesisBoard, IncidentReport, SkepticVerdict } from "../agents/schemas";
import type { Severity } from "../sim/types";
import type { EvidenceItem } from "../telemetry/store";
import type { ServiceHealth } from "../tools/telemetry-tools";

/**
 * The run event protocol. The orchestrator emits these, the API streams them
 * as SSE, the UI folds them into state, and stored runs replay them — one
 * source of truth for live view, history and replay.
 */

export type Phase = "triage" | "investigate" | "synthesize" | "challenge" | "report";
export type AgentRole = "commander" | "logs" | "metrics" | "traces" | "changes" | "skeptic" | "scribe";
export type RunMode = "standard" | "lean";

export interface AlertView {
  id: string;
  title: string;
  severity: Severity;
  service: string;
  metric?: string;
  firedAt: number;
  description: string;
}

export interface RunStats {
  llmCalls: number;
  toolCalls: number;
  inputTokens: number;
  outputTokens: number;
  retries: number;
  failovers: number;
  models: Record<string, number>;
}

export interface Verification {
  citedRefs: number;
  validRefs: number;
  invalidRefs: string[];
  groundedness: number;
  causality: { status: "ok" | "violation" | "n/a"; detail: string };
  rootCauseServiceKnown: boolean;
}

export type RunSource =
  | { kind: "scenario"; scenarioId: string; seed: number; title: string }
  | { kind: "upload"; title: string };

type Body =
  | {
      type: "run.started";
      runId: string;
      source: RunSource;
      alert: AlertView;
      window: { start: number; end: number };
      services: ServiceHealth[];
      mode: RunMode;
      models: { fast: string[]; smart: string[] };
    }
  | { type: "phase"; phase: Phase; round: number; label: string }
  | { type: "agent.started"; agentId: string; role: AgentRole; objective: string; round: number }
  | { type: "agent.thought"; agentId: string; text: string }
  | { type: "tool.call"; agentId: string; callId: string; tool: string; args: Record<string, unknown> }
  | {
      type: "tool.result";
      agentId: string;
      callId: string;
      tool: string;
      ok: boolean;
      summary: string;
      refs: string[];
      services: string[];
      output: unknown;
      durationMs: number;
    }
  | { type: "agent.finished"; agentId: string; role: AgentRole; status: "done" | "failed"; summary: string; output?: unknown; error?: string }
  | { type: "hypotheses"; round: number; source: "triage" | "synthesis"; board: HypothesisBoard }
  | { type: "verdict"; round: number; hypothesisId: string; verdict: SkepticVerdict }
  | { type: "llm.retry"; agentId: string; provider: string; model: string; attempt: number; kind: string; delayMs: number; message: string }
  | { type: "llm.failover"; agentId: string; from: string; to: string; reason: string }
  | { type: "stats"; stats: RunStats }
  | {
      type: "report";
      report: IncidentReport;
      markdown: string;
      verification: Verification;
      evidence: Record<string, EvidenceItem>;
      degraded: boolean;
    }
  | { type: "run.completed"; status: "completed" | "degraded"; durationMs: number; stats: RunStats }
  | { type: "run.failed"; error: string; stats: RunStats };

export type RunEvent = Body & { seq: number; at: number };
export type RunEventBody = Body;
export type RunEventType = RunEvent["type"];

export function emptyStats(): RunStats {
  return { llmCalls: 0, toolCalls: 0, inputTokens: 0, outputTokens: 0, retries: 0, failovers: 0, models: {} };
}
