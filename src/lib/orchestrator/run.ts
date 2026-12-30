import type { z } from "zod";
import { Budget, runAgentResumable, type AgentContext, type AgentOptions, type AgentSnapshot, type SliceControl } from "../agents/runtime";
import {
  COMMANDER_SYSTEM,
  contextBlock,
  SOLO_SYSTEM,
  soloPrompt,
  followUpPrompt,
  RESPONDER_SYSTEM,
  responderPrompt,
  SCRIBE_SYSTEM,
  scribePrompt,
  skepticPrompt,
  SKEPTIC_SYSTEM,
  specialistPrompt,
  specialistSystem,
  synthesisPrompt,
  triagePrompt,
} from "../agents/prompts";
import {
  FindingsReport,
  FollowUpPlan,
  HypothesisBoard,
  IncidentReport,
  RemediationPlan,
  SkepticVerdict,
  TriagePlan,
  type Finding,
  type SpecialistRole,
} from "../agents/schemas";
import type { LLMClient, LLMHooks } from "../llm/client";
import { isAbortError } from "../llm/types";
import { buildCase, precedentsBlock, recall, type MemoryMatch, type MemoryPort } from "../memory/cases";
import { fingerprint } from "../memory/fingerprint";
import { OUTCOME_RANK } from "../remediation/measure";
import { DECISION_RANK } from "../remediation/policy";
import { proposeDetection } from "../remediation/prevention";
import { actsOnDiagnosis, fixCoherence, twinSearch, type Diagnosis } from "../remediation/search";
import { dryRun, type DryRunResult } from "../remediation/twin";
import type { TelemetryBundle } from "../sim/types";
import { TelemetryStore } from "../telemetry/store";
import { dryRunRemediation } from "../tools/remediation-tools";
import { ALL_TOOLS, getChange, getTrace, healthSnapshot, listChanges, queryMetric, scanAnomalies, searchLogs, searchTraces } from "../tools/telemetry-tools";
import type { ToolDef, ToolOutput } from "../tools/types";
import { emptyStats, type AgentRole, type RemediationView, type RunEvent, type RunEventBody, type RunMode, type RunSource, type RunStats, type Verification } from "./events";
import { reportToMarkdown } from "./markdown";
import { annotateFindings, evidenceIndex, symptomOnset, verifyReport } from "./verify";

const TOOLSETS: Record<SpecialistRole, ToolDef[]> = {
  logs: [searchLogs],
  metrics: [scanAnomalies, queryMetric],
  traces: [searchTraces, getTrace],
  changes: [listChanges, getChange, scanAnomalies],
};

const MODE = {
  standard: { soloSteps: 10, specialistSteps: 4, skepticSteps: 4, responderSteps: 3, rounds: 2, maxAssignments: 4, maxLlmCalls: 60, maxToolCalls: 100 },
  lean: { soloSteps: 8, specialistSteps: 3, skepticSteps: 3, responderSteps: 2, rounds: 1, maxAssignments: 3, maxLlmCalls: 38, maxToolCalls: 60 },
} as const;

interface SpecialistResult {
  agent: SpecialistRole;
  round: number;
  report?: FindingsReport;
  error?: string;
}

type Assignment = { agent: SpecialistRole; objective: string; focus: string[] };
type Step = "solo" | "triage" | "investigate" | "synthesize" | "challenge" | "followup" | "finalize";

/**
 * adaptive: one investigator works the incident first; deterministic checks on
 *           its report decide whether the full team is called in.
 * team:     always run the full team.
 */
export type Strategy = "adaptive" | "team";

/**
 * Everything the investigation has done so far, as plain JSON. Between time
 * slices the API signs it into a continuation token, so a run can continue in
 * a fresh serverless invocation (or after a dropped connection) without any
 * server-side state.
 */
export interface RunCheckpoint {
  v: 1;
  runId: string;
  mode: RunMode;
  startedAt: number;
  deadline: number;
  seq: number;
  slices: number;
  stats: RunStats;
  budget: { llmCalls: number; toolCalls: number };
  precedents: MemoryMatch[];
  searched: number;
  step: Step;
  /** Which step+round already announced its phase (avoids duplicate phase events on resume). */
  announced: string;
  round: number;
  plan?: TriagePlan;
  results: SpecialistResult[];
  investigate?: { round: number; assignments: Assignment[]; hypotheses: Array<{ id: string; statement: string }> };
  board?: HypothesisBoard;
  verdict?: SkepticVerdict;
  /** Agents that started but have not finished; snapshot is absent until they first yield. */
  agents: Record<string, { snapshot?: AgentSnapshot }>;
  finalize: { report?: IncidentReport; reportDegraded?: boolean; remediation?: RemediationView; closed?: boolean };
  strategy: Strategy;
  /** Prompt-injection hits seen so far (an escalation signal). */
  injections: number;
  /** Set when the fast path escalated: what the first responder concluded and why it was not enough. */
  handoff?: string;
  /** The fast path escalated after remediation, because the twin contradicted the first responder. */
  fixEscalated?: boolean;
}

export interface SliceOptions {
  /** After this many ms, no new model calls start (once the slice made progress). */
  softMs: number;
  /** After this many ms, model calls still in flight are aborted and resumed next slice. */
  hardMs: number;
}

export interface RunInput {
  runId: string;
  bundle: TelemetryBundle;
  source: RunSource;
  mode: RunMode;
  makeLLM: (hooks: LLMHooks, deadline: number) => LLMClient;
  emit: (event: RunEvent) => void;
  signal: AbortSignal;
  /** Wall-clock budget for the whole run, across slices. */
  maxDurationMs: number;
  /** Incident memory (recall before triage, store after a verified report). Omit to run without memory. */
  memory?: MemoryPort;
  /** Run in time slices; the run returns "suspended" with a checkpoint when a slice ends. */
  slice?: SliceOptions;
  /** adaptive or team (always the full team). Defaults to team. */
  strategy?: Strategy;
  /** Continue a suspended run. */
  resumeFrom?: RunCheckpoint;
  onCheckpoint?: (cp: RunCheckpoint) => void;
}

export type RunOutcome = "completed" | "degraded" | "failed" | "suspended";

class Suspend extends Error {}

/**
 * The investigation state machine:
 *
 *   recall ─▶ triage ─▶ investigate (parallel specialists) ─▶ synthesize ─▶ challenge (skeptic)
 *                           ▲                                                   │ weakened / refuted
 *                           └──────────── follow-up plan (round 2) ◀────────────┘
 *   ─▶ finalize: scribe ∥ responder (twin dry runs) ─▶ deterministic verification ─▶ remember the case
 *
 * Progress lives in a RunCheckpoint, so every step can stop at an agent-step
 * boundary and resume later. Every step degrades gracefully: a failed
 * specialist is skipped, a failed commander falls back to a default plan, a
 * failed scribe yields a deterministic report, a failed responder yields
 * code-generated fixes that are still tested in the twin.
 */
export async function runInvestigation(input: RunInput): Promise<RunOutcome> {
  const cfg = MODE[input.mode];
  const now = Date.now();
  const cp: RunCheckpoint = input.resumeFrom
    ? structuredClone(input.resumeFrom)
    : {
        v: 1,
        runId: input.runId,
        mode: input.mode,
        startedAt: now,
        deadline: now + input.maxDurationMs,
        seq: 0,
        slices: 0,
        stats: emptyStats(),
        budget: { llmCalls: 0, toolCalls: 0 },
        precedents: [],
        searched: 0,
        step: input.strategy === "adaptive" ? "solo" : "triage",
        strategy: input.strategy ?? "team",
        injections: 0,
        announced: "",
        round: 1,
        results: [],
        agents: {},
        finalize: {},
      };
  const stats = cp.stats;
  const emit = (body: RunEventBody) => {
    if (body.type === "guardrail.injection") cp.injections += body.hits.length;
    input.emit({ ...body, seq: cp.seq++, at: Date.now() } as RunEvent);
  };
  const budget = new Budget(cfg.maxLlmCalls, cfg.maxToolCalls, cp.deadline);
  budget.llmCalls = cp.budget.llmCalls;
  budget.toolCalls = cp.budget.toolCalls;
  let lastStats = 0;
  const pushStats = (force = false) => {
    if (force || Date.now() - lastStats > 400) {
      lastStats = Date.now();
      emit({ type: "stats", stats: { ...stats, models: { ...stats.models } } });
    }
  };

  const llm = input.makeLLM(
    {
      onCall: (i) => {
        stats.llmCalls++;
        budget.llmCalls++;
        stats.inputTokens += i.inputTokens;
        stats.outputTokens += i.outputTokens;
        const k = `${i.provider}/${i.model}`;
        stats.models[k] = (stats.models[k] ?? 0) + 1;
        pushStats();
      },
      onRetry: (i) => {
        stats.retries++;
        emit({ type: "llm.retry", ...i });
      },
      onFailover: (i) => {
        stats.failovers++;
        emit({ type: "llm.failover", ...i });
      },
    },
    cp.deadline,
  );

  const store = new TelemetryStore(input.bundle);
  const alert = input.bundle.alert;
  const health = healthSnapshot(store, alert.firedAt);
  if (!input.resumeFrom) {
    emit({
      type: "run.started",
      runId: input.runId,
      source: input.source,
      alert,
      window: { start: store.start, end: store.end },
      services: health,
      mode: input.mode,
      models: llm.describe(),
    });
  }

  // Slice control: stop starting calls after softMs (once something happened), abort in-flight calls at hardMs.
  let callsThisSlice = 0;
  const sliceStart = Date.now();
  const slice: SliceControl | undefined = input.slice
    ? {
        shouldYield: () => callsThisSlice > 0 && Date.now() - sliceStart > input.slice!.softMs,
        signal: AbortSignal.timeout(input.slice.hardMs),
        onCall: () => void callsThisSlice++,
      }
    : undefined;

  const ctx: AgentContext = {
    llm,
    store,
    emit,
    signal: input.signal,
    budget,
    cache: new Map<string, ToolOutput>(),
    onCacheHit: () => {
      stats.cacheHits = (stats.cacheHits ?? 0) + 1;
      pushStats();
    },
    ...(slice ? { slice } : {}),
  };
  const ctxText = contextBlock(store, health);
  const precedentText = () => precedentsBlock(cp.precedents);

  /** Announce a phase once per step+round, even across slices. */
  const phase = (key: string, body: Extract<RunEventBody, { type: "phase" }>) => {
    if (cp.announced === key) return;
    cp.announced = key;
    emit(body);
  };

  /** Run (or resume) one agent. Returns its output, an error, or throws Suspend. */
  const agent = async <T>(id: string, role: AgentRole, objective: string, round: number, opts: Omit<AgentOptions<z.ZodType>, "agentId">): Promise<{ output?: T; error?: string }> => {
    if (!cp.agents[id]) {
      cp.agents[id] = {};
      emit({ type: "agent.started", agentId: id, role, objective, round });
    }
    try {
      const r = await runAgentResumable(ctx, { ...opts, agentId: id }, cp.agents[id].snapshot);
      if (!r.done) {
        cp.agents[id] = { snapshot: r.snapshot };
        throw new Suspend();
      }
      delete cp.agents[id];
      return { output: r.output as T };
    } catch (e) {
      if (e instanceof Suspend || isAbortError(e)) throw e;
      delete cp.agents[id];
      return { error: errMsg(e) };
    } finally {
      cp.budget.toolCalls = budget.toolCalls;
    }
  };

  /** Run several agents concurrently; suspend if any of them suspended. */
  const all = async (jobs: Array<() => Promise<void>>) => {
    const settled = await Promise.allSettled(jobs.map((j) => j()));
    const failure = settled.find((s): s is PromiseRejectedResult => s.status === "rejected" && !(s.reason instanceof Suspend));
    if (failure) throw failure.reason;
    if (settled.some((s) => s.status === "rejected")) throw new Suspend();
  };

  const findingsFor = (results: SpecialistResult[]) =>
    results.map((r) => ({
      agent: r.round > 1 ? `${r.agent} (round ${r.round})` : r.agent,
      summary: r.report?.summary ?? "",
      findings: r.report ? annotateFindings(store, r.report.findings) : [],
      error: r.error,
    }));

  const mergeAssignments = (assignments: Array<{ agent: SpecialistRole; objective: string; focus_services: string[] }>): Assignment[] => {
    const merged = new Map<SpecialistRole, Assignment>();
    for (const a of assignments.slice(0, cfg.maxAssignments)) {
      const prev = merged.get(a.agent);
      merged.set(a.agent, prev ? { agent: a.agent, objective: `${prev.objective} Also: ${a.objective}`, focus: [...new Set([...prev.focus, ...a.focus_services])] } : { agent: a.agent, objective: a.objective, focus: a.focus_services });
    }
    return [...merged.values()];
  };

  try {
    if (!llm.configured) throw new Error("No LLM provider is configured on the server. Add GEMINI_API_KEY, or paste your own Gemini key in Settings.");

    // ---- 0. Recall similar past incidents (deterministic, first slice only) -------
    if (!input.resumeFrom && input.memory) {
      try {
        const cases = await input.memory.list();
        cp.searched = cases.length;
        cp.precedents = recall(cases, fingerprint(store), input.source.kind === "scenario" ? { scenarioId: input.source.scenarioId, seed: input.source.seed } : undefined);
      } catch {
        cp.precedents = [];
      }
      emit({ type: "memory.recalled", searched: cp.searched, matches: cp.precedents });
    }

    for (;;) {
      switch (cp.step) {
        // ---- 0b. Fast path: one investigator, then a deterministic escalation gate ----
        case "solo": {
          phase("solo", { type: "phase", phase: "investigate", round: 1, label: "Fast path: one investigator works the incident; the team joins only if the checks fail" });
          const r = await agent<IncidentReport>("investigator", "investigator", "Investigate alone and write the incident report; the full team is called in if the checks fail", 1, {
            model: "smart",
            system: SOLO_SYSTEM,
            prompt: soloPrompt(ctxText, precedentText(), cfg.soloSteps),
            tools: ALL_TOOLS,
            final: { name: "submit_report", description: "Submit the incident report.", schema: IncidentReport },
            maxSteps: cfg.soloSteps,
          });
          const reasons = r.output ? escalationReasons(r.output, verifyReport(store, r.output), cp.injections) : [`the investigator could not finish: ${r.error}`];
          if (r.output) emit({ type: "agent.finished", agentId: "investigator", role: "investigator", status: "done", summary: r.output.summary, output: r.output });
          else emit({ type: "agent.finished", agentId: "investigator", role: "investigator", status: "failed", summary: "Investigation failed — escalating to the full team.", error: r.error });
          emit({ type: "escalation", escalate: reasons.length > 0, reasons, stage: "report" });
          if (r.output && !reasons.length) {
            cp.board = boardFromReport(r.output);
            emit({ type: "hypotheses", round: 1, source: "synthesis", board: cp.board });
            cp.finalize.report = r.output;
            cp.step = "finalize";
          } else {
            cp.handoff = handoffBlock(r.output, reasons);
            cp.step = "triage";
          }
          break;
        }

        // ---- 1. Triage ------------------------------------------------------------
        case "triage": {
          phase("triage", { type: "phase", phase: "triage", round: 1, label: "Commander triages the alert" });
          const r = await agent<TriagePlan>("commander", "commander", "Triage the alert, form hypotheses, dispatch specialists", 1, {
            model: "smart",
            system: COMMANDER_SYSTEM,
            prompt: triagePrompt(ctxText, cfg.maxAssignments, [precedentText(), cp.handoff ?? ""].filter(Boolean).join("\n\n")),
            tools: [],
            final: { name: "submit_triage", description: "Submit the triage plan: situation, hypotheses and specialist assignments.", schema: TriagePlan },
            maxSteps: 1,
          });
          const plan = r.output ?? defaultPlan(store);
          if (r.output) emit({ type: "agent.finished", agentId: "commander", role: "commander", status: "done", summary: plan.situation, output: plan });
          else emit({ type: "agent.finished", agentId: "commander", role: "commander", status: "failed", summary: "Triage failed — using default plan (all specialists).", error: r.error });
          emit({
            type: "hypotheses",
            round: 1,
            source: "triage",
            board: {
              assessment: plan.situation,
              hypotheses: plan.hypotheses.map((h) => ({
                id: h.id,
                statement: h.statement,
                root_cause_service: h.suspected_service,
                category: h.category,
                confidence: Math.round((1 / plan.hypotheses.length) * 100) / 100,
                status: "plausible",
                supporting_evidence: [],
                contradicting_evidence: [],
              })),
              leading_id: plan.hypotheses[0].id,
              open_questions: [],
            },
          });
          cp.plan = plan;
          cp.investigate = { round: 1, assignments: mergeAssignments(plan.assignments), hypotheses: plan.hypotheses.map((h) => ({ id: h.id, statement: h.statement })) };
          cp.step = "investigate";
          break;
        }

        // ---- 2. Investigate (specialists in parallel) -----------------------------
        case "investigate": {
          const inv = cp.investigate!;
          phase(`investigate:${inv.round}`, { type: "phase", phase: "investigate", round: inv.round, label: inv.round === 1 ? "Specialists investigate in parallel" : "Follow-up investigation" });
          const pending = inv.assignments.filter((a) => !cp.results.some((r) => r.agent === a.agent && r.round === inv.round));
          await all(
            pending.map((a) => async () => {
              const id = inv.round === 1 ? a.agent : `${a.agent}-r${inv.round}`;
              const r = await agent<FindingsReport>(id, a.agent, a.objective, inv.round, {
                model: "fast",
                system: specialistSystem(a.agent),
                prompt: specialistPrompt(ctxText, a.objective, a.focus, inv.hypotheses, cfg.specialistSteps),
                tools: TOOLSETS[a.agent],
                final: { name: "submit_findings", description: "Submit verified findings with evidence refs.", schema: FindingsReport },
                maxSteps: cfg.specialistSteps,
              });
              if (r.output) {
                emit({ type: "agent.finished", agentId: id, role: a.agent, status: "done", summary: r.output.summary, output: r.output });
                cp.results.push({ agent: a.agent, round: inv.round, report: r.output });
              } else {
                emit({ type: "agent.finished", agentId: id, role: a.agent, status: "failed", summary: "Investigation failed", error: r.error });
                cp.results.push({ agent: a.agent, round: inv.round, error: r.error });
              }
            }),
          );
          if (inv.round === 1 && cp.results.every((r) => r.error)) throw new Error(`All specialists failed: ${cp.results[0]?.error ?? "unknown error"}`);
          cp.round = inv.round;
          cp.step = "synthesize";
          break;
        }

        // ---- 3. Synthesize ---------------------------------------------------------
        case "synthesize": {
          const round = cp.round;
          phase(`synthesize:${round}`, { type: "phase", phase: "synthesize", round, label: "Commander weighs the evidence" });
          const synthId = round === 1 ? "commander-synthesis" : `commander-synthesis-r${round}`;
          const r = await agent<HypothesisBoard>(synthId, "commander", "Rank hypotheses against the evidence", round, {
            model: "smart",
            system: COMMANDER_SYSTEM,
            prompt: synthesisPrompt(ctxText, findingsFor(cp.results), cp.board ?? cp.plan!, cp.verdict),
            tools: [],
            final: { name: "submit_hypotheses", description: "Submit the updated hypothesis board.", schema: HypothesisBoard },
            maxSteps: 1,
          });
          if (r.output) {
            cp.board = normalizeBoard(r.output);
            emit({ type: "agent.finished", agentId: synthId, role: "commander", status: "done", summary: cp.board.assessment, output: cp.board });
            emit({ type: "hypotheses", round, source: "synthesis", board: cp.board });
            cp.step = budget.shouldWrapUp(70_000, 7) ? "finalize" : "challenge";
          } else {
            emit({ type: "agent.finished", agentId: synthId, role: "commander", status: "failed", summary: "Synthesis failed", error: r.error });
            if (!cp.board) throw new Error(`Commander could not synthesise findings: ${r.error}`);
            cp.step = "finalize";
          }
          break;
        }

        // ---- 4. Challenge (skeptic) -------------------------------------------------
        case "challenge": {
          const round = cp.round;
          const board = cp.board!;
          phase(`challenge:${round}`, { type: "phase", phase: "challenge", round, label: "Skeptic tries to falsify the leading hypothesis" });
          const skId = round === 1 ? "skeptic" : `skeptic-r${round}`;
          const r = await agent<SkepticVerdict>(skId, "skeptic", `Falsify ${board.leading_id}`, round, {
            model: "smart",
            system: SKEPTIC_SYSTEM,
            prompt: skepticPrompt(ctxText, board, cfg.skepticSteps),
            tools: ALL_TOOLS,
            final: { name: "submit_verdict", description: "Submit your verdict on the leading hypothesis.", schema: SkepticVerdict },
            maxSteps: cfg.skepticSteps,
          });
          if (!r.output) {
            emit({ type: "agent.finished", agentId: skId, role: "skeptic", status: "failed", summary: "Skeptic review failed", error: r.error });
            cp.step = "finalize";
            break;
          }
          cp.verdict = r.output;
          emit({ type: "agent.finished", agentId: skId, role: "skeptic", status: "done", summary: `${r.output.verdict}: ${r.output.reasoning}`, output: r.output });
          emit({ type: "verdict", round, hypothesisId: board.leading_id, verdict: r.output });
          cp.step = r.output.verdict === "confirmed" || round === cfg.rounds || budget.shouldWrapUp(110_000, 16) ? "finalize" : "followup";
          break;
        }

        // ---- 4b. Follow-up plan driven by the skeptic's objections ------------------
        case "followup": {
          const round = cp.round;
          const board = cp.board!;
          const fuId = `commander-followup-r${round + 1}`;
          const r = await agent<FollowUpPlan>(fuId, "commander", "Plan follow-up to resolve the skeptic's objections", round + 1, {
            model: "smart",
            system: COMMANDER_SYSTEM,
            prompt: followUpPrompt(ctxText, board, cp.verdict!),
            tools: [],
            final: { name: "submit_followup", description: "Submit the follow-up assignments.", schema: FollowUpPlan },
            maxSteps: 1,
          });
          if (!r.output) {
            emit({ type: "agent.finished", agentId: fuId, role: "commander", status: "failed", summary: "Follow-up planning failed", error: r.error });
            cp.step = "finalize";
            break;
          }
          emit({ type: "agent.finished", agentId: fuId, role: "commander", status: "done", summary: r.output.rationale, output: r.output });
          cp.investigate = { round: round + 1, assignments: mergeAssignments(r.output.assignments), hypotheses: board.hypotheses.map((h) => ({ id: h.id, statement: h.statement })) };
          cp.step = "investigate";
          break;
        }

        // ---- 5. Report + remediation (in parallel), then verification ---------------
        case "finalize": {
          if (!cp.board) throw new Error("No hypothesis board was produced");
          const board = cp.board;
          phase("finalize", { type: "phase", phase: "report", round: 1, label: "Scribe writes the report · Responder tests fixes in the digital twin" });
          const changesLine = store.changes.map((c) => `${c.id} ${c.kind} ${c.service} ${store.fmt(c.ts)} "${c.summary}"`).join("; ");
          const responderId = cp.fixEscalated ? "responder-2" : "responder";
          const jobs: Array<() => Promise<void>> = [];
          if (!cp.finalize.report)
            jobs.push(async () => {
              const r = await agent<IncidentReport>("scribe", "scribe", "Write the incident report and postmortem draft", 1, {
                model: "smart",
                system: SCRIBE_SYSTEM,
                prompt: scribePrompt(
                  ctxText,
                  board,
                  cp.verdict,
                  cp.results.filter((x) => x.report).map((x) => ({ agent: x.agent, summary: x.report!.summary, findings: x.report!.findings })),
                  changesLine,
                ),
                tools: [],
                final: { name: "submit_report", description: "Submit the incident report.", schema: IncidentReport },
                maxSteps: 1,
              });
              if (r.output) {
                emit({ type: "agent.finished", agentId: "scribe", role: "scribe", status: "done", summary: r.output.summary, output: r.output });
                cp.finalize.report = r.output;
              } else {
                emit({ type: "agent.finished", agentId: "scribe", role: "scribe", status: "failed", summary: "Scribe failed — deterministic report generated from the hypothesis board.", error: r.error });
                cp.finalize.report = fallbackReport(store, board, cp.verdict, cp.results.flatMap((x) => x.report?.findings ?? []));
                cp.finalize.reportDegraded = true;
              }
            });
          if (!cp.finalize.remediation)
            jobs.push(async () => {
              const r = await agent<RemediationPlan>(responderId, "responder", cp.fixEscalated ? "Propose fixes for the team's diagnosis and test them in the digital twin" : "Propose fixes and test them in the digital twin", 1, {
                model: "smart",
                system: RESPONDER_SYSTEM,
                prompt: responderPrompt(ctxText, board, cp.verdict, changesLine, precedentText(), cfg.responderSteps),
                tools: [dryRunRemediation, listChanges, getChange],
                final: { name: "submit_remediation", description: "Submit the remediation plan.", schema: RemediationPlan },
                maxSteps: cfg.responderSteps,
              });
              if (r.output) {
                emit({ type: "agent.finished", agentId: responderId, role: "responder", status: "done", summary: r.output.summary, output: r.output });
                cp.finalize.remediation = verifyPlan(store, r.output, false);
              } else {
                emit({ type: "agent.finished", agentId: responderId, role: "responder", status: "failed", summary: "Responder failed — candidate fixes generated from the leading hypothesis and tested by code.", error: r.error });
                cp.finalize.remediation = verifyPlan(store, fallbackPlan(store, board), true);
              }
            });
          await all(jobs);

          const report = cp.finalize.report!;
          const dx: Diagnosis = { service: report.root_cause.service, ...(report.root_cause.causal_change ? { causalChange: report.root_cause.causal_change } : {}) };
          if (!cp.finalize.closed) {
            cp.finalize.remediation = closeTheLoop(store, cp.finalize.remediation!, dx);
            cp.finalize.closed = true;
          }
          const remediation = cp.finalize.remediation!;

          // Fast path, second gate: the twin must agree with the first responder.
          const coh = remediation.coherence;
          if (cp.strategy === "adaptive" && !cp.handoff && coh && coh.status !== "coherent") {
            const reasons = [
              coh.status === "incoherent"
                ? `the digital twin contradicts the diagnosis: ${coh.detail}`
                : `no fix works in the digital twin, even after a search around the diagnosis (${coh.detail.replace(/\.$/, "")}), so the diagnosis is probably wrong`,
            ];
            emit({ type: "escalation", escalate: true, reasons, stage: "fix" });
            cp.handoff = `${handoffBlock(report, reasons)}
Digital twin results for fixes around that diagnosis: ${remediation.results.map((r) => `${r.label} → ${r.outcome.replace("_", " ")}`).join("; ")}.`;
            cp.fixEscalated = true;
            cp.finalize = {};
            cp.step = "triage";
            break;
          }
          const degraded = Boolean(cp.finalize.reportDegraded);
          // Prevention: code writes the alert that would have caught it earlier and backtests it in the twin.
          const prevention = proposeDetection(store, dx);
          if (prevention) remediation.prevention = prevention;
          emit({ type: "remediation", ...remediation });
          const verification = verifyReport(store, report);
          emit({
            type: "report",
            report,
            markdown: reportToMarkdown(report, alert, verification, Date.now(), remediation),
            verification,
            evidence: evidenceIndex(store, report, board),
            degraded,
          });
          if (input.memory) {
            try {
              const best = remediation.results[remediation.best];
              const c = buildCase(store, input.runId, report, verification, best && best.outcome !== "invalid" ? best : undefined);
              await input.memory.add(c);
              emit({ type: "memory.stored", caseId: c.id, total: cp.searched + 1 });
            } catch {
              /* memory is best-effort */
            }
          }
          stats.toolCalls = budget.toolCalls;
          pushStats(true);
          const status = degraded ? "degraded" : "completed";
          emit({ type: "run.completed", status, durationMs: Date.now() - cp.startedAt, stats: { ...stats, toolCalls: budget.toolCalls } });
          return status;
        }
      }
    }
  } catch (e) {
    if (e instanceof Suspend) {
      cp.slices++;
      cp.budget = { llmCalls: budget.llmCalls, toolCalls: budget.toolCalls };
      stats.toolCalls = budget.toolCalls;
      pushStats(true);
      input.onCheckpoint?.(structuredClone(cp));
      return "suspended";
    }
    stats.toolCalls = budget.toolCalls;
    emit({ type: "run.failed", error: isAbortError(e) ? "Run cancelled" : errMsg(e), stats });
    return "failed";
  }
}

const OUTCOME_ORDER = (r: DryRunResult) => (r.outcome === "invalid" ? 9 : r.outcome === "unavailable" ? 8 : OUTCOME_RANK[r.outcome]);

/** Index of the best verified option: measured outcome first, then least policy friction; denied actions last. */
export function pickBest(results: DryRunResult[]): number {
  let best = 0;
  const key = (r: DryRunResult) => (r.policy.decision === "deny" ? 100 : 0) + OUTCOME_ORDER(r) * 10 + DECISION_RANK[r.policy.decision];
  results.forEach((r, i) => {
    if (key(r) < key(results[best])) best = i;
  });
  return best;
}

/** Re-run every candidate deterministically: the UI shows what the twin measured, not what the agent said. */
function verifyPlan(store: TelemetryStore, plan: RemediationPlan, degraded: boolean): RemediationView {
  const results = plan.candidates.map((c) => dryRun(store, { type: c.type, target: c.target }));
  const best = pickBest(results);
  const recommended = degraded ? best : Math.max(0, Math.min(results.length - 1, plan.recommended - 1));
  return { plan: degraded ? { ...plan, recommended: best + 1 } : plan, results, recommended, best, twin: results.some((r) => r.twin), degraded };
}

const TIER = (r: DryRunResult) => (r.outcome === "resolved" ? 0 : r.outcome === "mitigated" || r.outcome === "temporary" ? 1 : 2);
const RISK = { auto: "low", approve: "medium", escalate: "high", deny: "high" } as const;

/**
 * Close the loop with the twin. If nothing proposed resolves the incident, or
 * what works contradicts the diagnosis, code dry-runs the untried actions
 * around the diagnosis and adds the ones that beat everything so far. If the
 * Responder's pick then does worse than the twin's best, the best is
 * recommended instead. Finally: does the fix that works act on the diagnosis?
 */
export function closeTheLoop(store: TelemetryStore, view: RemediationView, dx: Diagnosis): RemediationView {
  if (!view.twin) return view;
  let { results, plan } = view;
  let search: RemediationView["search"];
  const before = fixCoherence(store, dx, results);
  if (!results.some((r) => r.outcome === "resolved") || before?.status !== "coherent") {
    const found = twinSearch(store, dx, results.map((r) => r.action));
    const floor = Math.min(...results.map(TIER));
    // Keep what beats everything tried so far, or what works as well while acting on the diagnosis.
    const better = found
      .filter((r) => TIER(r) < floor || (TIER(r) === floor && floor < 2 && before?.status === "incoherent" && actsOnDiagnosis(store, dx, r.action)))
      .sort((a, b) => TIER(a) - TIER(b) || DECISION_RANK[a.policy.decision] - DECISION_RANK[b.policy.decision])
      .slice(0, 2);
    search = { tested: found.length, added: better.length, from: results.length };
    if (better.length) {
      results = [...results, ...better];
      plan = {
        ...plan,
        candidates: [
          ...plan.candidates,
          ...better.map((r) => ({
            type: r.action.type,
            target: r.action.target,
            rationale: "Found by the twin search: code dry-ran the actions around the diagnosis that the Responder had not tried.",
            expected_effect: r.detail,
            risk: RISK[r.policy.decision],
          })),
        ],
      };
    }
  }
  const best = pickBest(results);
  let recommended = view.recommended;
  const overridden = TIER(results[best]) < TIER(results[recommended]) || (results[recommended].policy.decision === "deny" && results[best].policy.decision !== "deny");
  if (overridden) {
    recommended = best;
    plan = { ...plan, recommended: best + 1 };
  }
  const coherence = fixCoherence(store, dx, results);
  return { ...view, plan, results, best, recommended, ...(search ? { search } : {}), ...(coherence ? { coherence } : {}), ...(overridden ? { overridden } : {}) };
}

/** Candidate fixes derived from the leading hypothesis when the Responder agent is unavailable. */
function fallbackPlan(store: TelemetryStore, board: HypothesisBoard): RemediationPlan {
  const lead = board.hypotheses.find((h) => h.id === board.leading_id) ?? board.hypotheses[0];
  const svc = store.services.get(lead.root_cause_service.trim().toLowerCase());
  const why = "Derived from the leading hypothesis (Responder agent unavailable).";
  const candidates: RemediationPlan["candidates"] = [];
  if (lead.causal_change && store.change(lead.causal_change)) candidates.push({ type: "rollback_change", target: lead.causal_change, rationale: why, expected_effect: "Removes the trigger", risk: "low" });
  if (svc?.kind === "external") candidates.push({ type: "failover_dependency", target: svc.id, rationale: why, expected_effect: "Routes around the failing provider", risk: "medium" });
  else if (svc && (svc.kind === "service" || svc.kind === "gateway")) {
    candidates.push({ type: "restart_service", target: svc.id, rationale: why, expected_effect: "Clears bad in-process state", risk: "low" });
    candidates.push({ type: "scale_service", target: svc.id, rationale: why, expected_effect: "Adds capacity", risk: "low" });
  }
  if (!candidates.length) candidates.push({ type: "restart_service", target: store.bundle.alert.service, rationale: why, expected_effect: "Clears bad in-process state", risk: "low" });
  return {
    summary: "Candidate fixes generated by code from the leading hypothesis and tested in the digital twin.",
    candidates: candidates.slice(0, 3),
    recommended: 1,
    rollback_plan: "Revert the action through the same deployment tooling and re-check the alert metric.",
    watch: [`M:${store.bundle.alert.service}/${store.bundle.alert.metric ?? "error_rate"}`],
  };
}

function errMsg(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).slice(0, 400);
}

function normalizeBoard(b: HypothesisBoard): HypothesisBoard {
  const ids = new Set(b.hypotheses.map((h) => h.id));
  const leading = ids.has(b.leading_id) ? b.leading_id : [...b.hypotheses].sort((x, y) => y.confidence - x.confidence)[0].id;
  return {
    ...b,
    leading_id: leading,
    hypotheses: b.hypotheses
      .map((h) => ({
        ...h,
        causal_change: h.causal_change ? TelemetryStore.normalizeRef(h.causal_change) : undefined,
        supporting_evidence: h.supporting_evidence.map(TelemetryStore.normalizeRef),
        contradicting_evidence: h.contradicting_evidence.map(TelemetryStore.normalizeRef),
        status: h.id === leading ? ("leading" as const) : h.status === "leading" ? ("plausible" as const) : h.status,
      }))
      .sort((x, y) => (x.id === leading ? -1 : y.id === leading ? 1 : y.confidence - x.confidence)),
  };
}

function defaultPlan(store: TelemetryStore): TriagePlan {
  const a = store.bundle.alert;
  return {
    situation: `Alert "${a.title}" on ${a.service}. Triage unavailable; investigating with all specialists.`,
    hypotheses: [
      { id: "H1", statement: `A recent change broke a dependency of ${a.service}`, suspected_service: a.service, category: "code_regression", rationale: "default" },
      { id: "H2", statement: "A shared resource or external dependency is saturated or failing", suspected_service: a.service, category: "dependency_failure", rationale: "default" },
    ],
    assignments: (["metrics", "logs", "changes", "traces"] as const).map((agent) => ({
      agent,
      objective: `Find where the problem behind "${a.title}" originates and when it started.`,
      focus_services: [a.service],
    })),
  };
}

/** Deterministic report when the scribe is unavailable (budget / provider failure). */
function fallbackReport(store: TelemetryStore, board: HypothesisBoard, verdict: SkepticVerdict | undefined, findings: Finding[]): IncidentReport {
  const a = store.bundle.alert;
  const lead = board.hypotheses.find((h) => h.id === board.leading_id) ?? board.hypotheses[0];
  const onset = symptomOnset(store, lead.supporting_evidence.filter((r) => r.startsWith("M:")));
  const timeline = findings
    .filter((f) => f.time && f.evidence.length)
    .sort((x, y) => (x.time ?? "").localeCompare(y.time ?? ""))
    .slice(0, 8)
    .map((f) => ({ time: f.time ?? "", event: f.claim, evidence: f.evidence }));
  return {
    title: `${a.title}: ${lead.root_cause_service} (${lead.category.replace(/_/g, " ")})`,
    severity: a.severity,
    summary: `${lead.statement} (Report assembled automatically from the hypothesis board because the scribe agent was unavailable.)`,
    root_cause: {
      service: lead.root_cause_service,
      category: lead.category,
      ...(lead.causal_change ? { causal_change: lead.causal_change } : {}),
      description: board.assessment,
      mechanism: [lead.statement],
    },
    confidence: Math.round(lead.confidence * (verdict && verdict.verdict !== "confirmed" ? 0.7 : 1) * 100) / 100,
    impact: {
      user_impact: a.description,
      affected_services: [...new Set([a.service, lead.root_cause_service])],
      started_at: onset ? store.fmt(onset.ts) : store.fmt(a.firedAt),
      detected_at: store.fmt(a.firedAt),
    },
    timeline: timeline.length ? timeline : [{ time: store.fmt(a.firedAt), event: `Alert fired: ${a.title}`, evidence: [] }],
    evidence: lead.supporting_evidence.slice(0, 8).map((ref) => ({ ref, why_it_matters: "Supports the leading hypothesis" })),
    ruled_out: board.hypotheses.filter((h) => h.status === "refuted").map((h) => ({ hypothesis: h.statement, reason: "Refuted by the commander's synthesis" })),
    remediation: {
      immediate: lead.causal_change ? [`Roll back / revert ${lead.causal_change} on ${lead.root_cause_service}`] : [`Mitigate impact on ${lead.root_cause_service} (failover, rate-limit, degrade gracefully)`],
      follow_up: board.open_questions.length ? board.open_questions : ["Complete a human-reviewed postmortem"],
    },
  };
}

/**
 * The deterministic escalation gate for the fast path: any of these sends the
 * incident to the full team (specialists, skeptic, second round).
 */
export function escalationReasons(report: IncidentReport, v: Verification, injections: number): string[] {
  const reasons: string[] = [];
  if (v.invalidRefs.length) reasons.push(`${v.invalidRefs.length} citation${v.invalidRefs.length === 1 ? "" : "s"} not found in the telemetry (${v.invalidRefs.slice(0, 3).join(", ")})`);
  if (v.causality.status === "violation") reasons.push("the claimed trigger comes after the first anomaly");
  if (v.counterfactual?.status === "inconsistent") reasons.push("undoing the claimed trigger doesn't change the outcome in the twin");
  if (v.groundedness < 0.8) reasons.push(`only ${Math.round(v.groundedness * 100)}% of the report's claims are backed by valid evidence`);
  if (!v.rootCauseServiceKnown) reasons.push(`the root cause names a service that isn't in the system (${report.root_cause.service})`);
  if (report.confidence < 0.7) reasons.push(`the investigator's own confidence is only ${Math.round(report.confidence * 100)}%`);
  if (injections > 0) reasons.push("the telemetry contains text that tried to instruct the agents (possible attack), so a skeptic should review");
  return reasons;
}

/** A hypothesis board built from the fast-path report, so the UI and the responder see the same structure. */
function boardFromReport(r: IncidentReport): HypothesisBoard {
  const refs = [...new Set([...(r.root_cause.causal_change ? [r.root_cause.causal_change] : []), ...r.evidence.map((e) => e.ref), ...r.timeline.flatMap((t) => t.evidence)])].map(TelemetryStore.normalizeRef);
  return {
    assessment: r.summary,
    hypotheses: [
      {
        id: "H1",
        statement: r.root_cause.description,
        root_cause_service: r.root_cause.service,
        category: r.root_cause.category,
        ...(r.root_cause.causal_change ? { causal_change: TelemetryStore.normalizeRef(r.root_cause.causal_change) } : {}),
        confidence: r.confidence,
        status: "leading",
        supporting_evidence: refs.slice(0, 8),
        contradicting_evidence: [],
      },
      ...r.ruled_out.slice(0, 3).map((x, i) => ({
        id: `H${i + 2}`,
        statement: `${x.hypothesis} (${x.reason})`,
        root_cause_service: r.root_cause.service,
        category: "unknown" as const,
        confidence: 0,
        status: "refuted" as const,
        supporting_evidence: [],
        contradicting_evidence: [],
      })),
    ],
    leading_id: "H1",
    open_questions: [],
  };
}

function handoffBlock(r: IncidentReport | undefined, reasons: string[]): string {
  return `FIRST RESPONDER (a single investigator worked this incident first and was escalated to the team)
${r ? `Its conclusion: ${r.root_cause.service} (${r.root_cause.category.replace(/_/g, " ")})${r.root_cause.causal_change ? `, trigger ${r.root_cause.causal_change}` : ", no trigger"}. ${r.summary}` : "It did not produce a report."}
Escalated because: ${reasons.join("; ")}.
Treat its conclusion as one hypothesis to test, not as settled; make sure at least one competing hypothesis is investigated.`;
}
