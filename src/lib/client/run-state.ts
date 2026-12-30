import type { HypothesisBoard, SkepticVerdict } from "../agents/schemas";
import {
  emptyStats,
  type AgentRole,
  type AlertView,
  type Phase,
  type RemediationView,
  type RunEvent,
  type RunMode,
  type RunSource,
  type RunStats,
  type Verification,
} from "../orchestrator/events";
import type { IncidentReport } from "../agents/schemas";
import type { InjectionHit } from "../guardrails/injection";
import type { MemoryMatch } from "../memory/cases";
import type { EvidenceItem } from "../telemetry/store";
import type { ServiceHealth } from "../tools/telemetry-tools";

export type Step =
  | { kind: "thought"; text: string; at: number }
  | {
      kind: "tool";
      callId: string;
      tool: string;
      args: Record<string, unknown>;
      at: number;
      result?: { ok: boolean; summary: string; refs: string[]; services: string[]; output: unknown; durationMs: number; cached?: boolean };
    };

export interface AgentState {
  id: string;
  role: AgentRole;
  objective: string;
  round: number;
  status: "running" | "done" | "failed";
  summary?: string;
  error?: string;
  output?: unknown;
  steps: Step[];
  startedAt: number;
  finishedAt?: number;
}

export interface RunState {
  runId?: string;
  source?: RunSource;
  alert?: AlertView;
  window?: { start: number; end: number };
  services: ServiceHealth[];
  mode?: RunMode;
  models?: { fast: string[]; smart: string[] };
  phase?: Phase;
  round: number;
  phaseLabel?: string;
  phasesSeen: Phase[];
  agents: Record<string, AgentState>;
  agentOrder: string[];
  board?: HypothesisBoard;
  boardSource?: "triage" | "synthesis";
  verdicts: Array<{ round: number; hypothesisId: string; verdict: SkepticVerdict }>;
  report?: { report: IncidentReport; markdown: string; verification: Verification; evidence: Record<string, EvidenceItem>; degraded: boolean };
  remediation?: RemediationView;
  memory?: { searched: number; matches: MemoryMatch[]; storedAs?: string };
  /** Adaptive fast path: whether the first responder's report passed the checks. */
  escalation?: { escalate: boolean; reasons: string[]; stage?: "report" | "fix" };
  /** Telemetry text withheld from the agents as possible prompt injection (deduplicated by ref). */
  injections: Array<InjectionHit & { agentId: string; tool: string }>;
  stats: RunStats;
  status: "idle" | "running" | "completed" | "degraded" | "failed";
  error?: string;
  notices: Array<{ kind: "retry" | "failover"; text: string; at: number }>;
  touched: Record<string, number>;
  startedAt?: number;
  lastAt?: number;
  durationMs?: number;
}

export const initialRunState: RunState = {
  services: [],
  round: 1,
  phasesSeen: [],
  agents: {},
  agentOrder: [],
  verdicts: [],
  stats: emptyStats(),
  status: "idle",
  notices: [],
  touched: {},
  injections: [],
};

function patchAgent(state: RunState, id: string, fn: (a: AgentState) => AgentState): RunState {
  const a = state.agents[id];
  if (!a) return state;
  return { ...state, agents: { ...state.agents, [id]: fn(a) } };
}

function touch(state: RunState, services: string[], at: number): Record<string, number> {
  if (!services.length) return state.touched;
  const t = { ...state.touched };
  for (const s of services) t[s] = at;
  return t;
}

/** Pure reducer: live stream, stored runs and recordings all replay through it. */
export function reduceRun(state: RunState, e: RunEvent): RunState {
  const s: RunState = { ...state, lastAt: e.at };
  switch (e.type) {
    case "run.started":
      return {
        ...initialRunState,
        runId: e.runId,
        source: e.source,
        alert: e.alert,
        window: e.window,
        services: e.services,
        mode: e.mode,
        models: e.models,
        status: "running",
        startedAt: e.at,
        lastAt: e.at,
      };
    case "phase":
      return { ...s, phase: e.phase, round: e.round, phaseLabel: e.label, phasesSeen: s.phasesSeen.includes(e.phase) ? s.phasesSeen : [...s.phasesSeen, e.phase] };
    case "agent.started":
      return {
        ...s,
        agents: { ...s.agents, [e.agentId]: { id: e.agentId, role: e.role, objective: e.objective, round: e.round, status: "running", steps: [], startedAt: e.at } },
        agentOrder: s.agentOrder.includes(e.agentId) ? s.agentOrder : [...s.agentOrder, e.agentId],
      };
    case "agent.thought":
      return patchAgent(s, e.agentId, (a) => ({ ...a, steps: [...a.steps, { kind: "thought", text: e.text, at: e.at }] }));
    case "tool.call": {
      const svc = typeof e.args.service === "string" ? [e.args.service] : [];
      return {
        ...patchAgent(s, e.agentId, (a) => ({ ...a, steps: [...a.steps, { kind: "tool", callId: e.callId, tool: e.tool, args: e.args, at: e.at }] })),
        touched: touch(s, svc, e.at),
      };
    }
    case "tool.result":
      return {
        ...patchAgent(s, e.agentId, (a) => ({
          ...a,
          steps: a.steps.map((st) =>
            st.kind === "tool" && st.callId === e.callId && !st.result
              ? { ...st, result: { ok: e.ok, summary: e.summary, refs: e.refs, services: e.services, output: e.output, durationMs: e.durationMs, cached: e.cached } }
              : st,
          ),
        })),
        touched: touch(s, e.services, e.at),
      };
    case "agent.finished":
      return patchAgent(s, e.agentId, (a) => ({ ...a, status: e.status, summary: e.summary, error: e.error, output: e.output, finishedAt: e.at }));
    case "hypotheses":
      return { ...s, board: e.board, boardSource: e.source };
    case "verdict":
      return { ...s, verdicts: [...s.verdicts, { round: e.round, hypothesisId: e.hypothesisId, verdict: e.verdict }] };
    case "guardrail.injection": {
      const seen = new Set(s.injections.map((h) => h.ref ?? h.excerpt));
      const fresh = e.hits.filter((h) => !seen.has(h.ref ?? h.excerpt) && (seen.add(h.ref ?? h.excerpt), true)).map((h) => ({ ...h, agentId: e.agentId, tool: e.tool }));
      return fresh.length ? { ...s, injections: [...s.injections, ...fresh] } : s;
    }
    case "escalation":
      return { ...s, escalation: { escalate: e.escalate, reasons: e.reasons, ...(e.stage ? { stage: e.stage } : {}) } };
    case "memory.recalled":
      return { ...s, memory: { searched: e.searched, matches: e.matches } };
    case "memory.stored":
      return { ...s, memory: { searched: s.memory?.searched ?? 0, matches: s.memory?.matches ?? [], storedAs: e.caseId } };
    case "remediation": {
      const { plan, results, recommended, best, twin, degraded, search, coherence, overridden, prevention } = e;
      return { ...s, remediation: { plan, results, recommended, best, twin, degraded, ...(search ? { search } : {}), ...(coherence ? { coherence } : {}), ...(overridden ? { overridden } : {}), ...(prevention ? { prevention } : {}) } };
    }
    case "llm.retry":
      return {
        ...s,
        notices: [...s.notices, { kind: "retry" as const, text: `${e.agentId}: ${e.kind.replace(/_/g, " ")} on ${e.model}, retry ${e.attempt} in ${Math.round(e.delayMs / 100) / 10}s`, at: e.at }].slice(-20),
      };
    case "llm.failover":
      return { ...s, notices: [...s.notices, { kind: "failover" as const, text: `${e.agentId}: failover ${e.from} → ${e.to}`, at: e.at }].slice(-20) };
    case "stats":
      return { ...s, stats: e.stats };
    case "report":
      return { ...s, report: { report: e.report, markdown: e.markdown, verification: e.verification, evidence: e.evidence, degraded: e.degraded } };
    case "run.completed":
      return { ...s, status: e.status, stats: e.stats, durationMs: e.durationMs, agents: closeRunning(s.agents, "failed") };
    case "run.failed":
      return { ...s, status: "failed", error: e.error, stats: e.stats, durationMs: s.startedAt ? e.at - s.startedAt : undefined, agents: closeRunning(s.agents, "failed") };
    default:
      return s;
  }
}

function closeRunning(agents: Record<string, AgentState>, status: "failed"): Record<string, AgentState> {
  const out: Record<string, AgentState> = {};
  for (const [k, a] of Object.entries(agents)) out[k] = a.status === "running" ? { ...a, status, error: a.error ?? "Run ended" } : a;
  return out;
}

export function replayAll(events: RunEvent[]): RunState {
  return events.reduce(reduceRun, initialRunState);
}
