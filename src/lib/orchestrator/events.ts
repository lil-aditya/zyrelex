import type { HypothesisBoard, IncidentReport, RemediationPlan, SkepticVerdict } from "../agents/schemas";
import type { InjectionHit } from "../guardrails/injection";
import type { MemoryMatch } from "../memory/cases";
import type { PreventionView } from "../remediation/prevention";
import type { FixCoherence } from "../remediation/search";
import type { DryRunResult } from "../remediation/twin";
import type { Severity } from "../sim/types";
import type { EvidenceItem } from "../telemetry/store";
import type { ServiceHealth } from "../tools/telemetry-tools";

/**
 * The run event protocol. The orchestrator emits these, the API streams them
 * as SSE, the UI folds them into state, and stored runs replay them — one
 * source of truth for live view, history and replay.
 */

export type Phase = "triage" | "investigate" | "synthesize" | "challenge" | "report";
export type AgentRole = "investigator" | "commander" | "logs" | "metrics" | "traces" | "changes" | "skeptic" | "scribe" | "responder";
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
  /** Identical tool calls answered from the shared run cache (optional: older recordings lack it). */
  cacheHits?: number;
  models: Record<string, number>;
}

export interface RemediationView {
  plan: RemediationPlan;
  /** Deterministic dry run of every candidate, in the plan's order. */
  results: DryRunResult[];
  /** 0-based index the Responder recommended. */
  recommended: number;
  /** 0-based index of the best verified option (outcome first, then least policy friction). */
  best: number;
  /** True when a digital twin was available to test the actions. */
  twin: boolean;
  /** Plan built by code because the Responder agent failed. */
  degraded: boolean;
  /**
   * Closed loop: no proposed fix resolved it (or the ones that did contradicted
   * the diagnosis), so code dry-ran the other actions around the diagnosis.
   * Candidates from index `from` on were added by that search.
   */
  search?: { tested: number; added: number; from: number };
  /** Does the fix that works in the twin act on the diagnosed root cause? */
  coherence?: FixCoherence;
  /** The Responder's pick did not resolve it in the twin, so the twin's best verified option is recommended instead. */
  overridden?: boolean;
  /** Postmortem action item: a detection rule written and backtested by code. */
  prevention?: PreventionView;
}

export interface Verification {
  citedRefs: number;
  validRefs: number;
  invalidRefs: string[];
  groundedness: number;
  causality: { status: "ok" | "violation" | "n/a"; detail: string };
  rootCauseServiceKnown: boolean;
  /** Digital twin: does reverting the claimed trigger change the outcome? */
  counterfactual?: { status: "consistent" | "inconsistent"; detail: string };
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
      cached?: boolean;
    }
  | { type: "agent.finished"; agentId: string; role: AgentRole; status: "done" | "failed"; summary: string; output?: unknown; error?: string }
  | { type: "hypotheses"; round: number; source: "triage" | "synthesis"; board: HypothesisBoard }
  | { type: "verdict"; round: number; hypothesisId: string; verdict: SkepticVerdict }
  | { type: "guardrail.injection"; agentId: string; tool: string; hits: InjectionHit[] }
  /** stage "report": the gate on the first responder's report; "fix": the twin disagreed with that report after remediation. */
  | { type: "escalation"; escalate: boolean; reasons: string[]; stage?: "report" | "fix" }
  | { type: "memory.recalled"; searched: number; matches: MemoryMatch[] }
  | { type: "memory.stored"; caseId: string; total: number }
  | ({ type: "remediation" } & RemediationView)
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
  return { llmCalls: 0, toolCalls: 0, inputTokens: 0, outputTokens: 0, retries: 0, failovers: 0, cacheHits: 0, models: {} };
}
