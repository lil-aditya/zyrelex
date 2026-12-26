import { runAgent, Budget, type AgentContext } from "../agents/runtime";
import {
  COMMANDER_SYSTEM,
  contextBlock,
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
import { buildCase, precedentsBlock, recall, type MemoryMatch, type MemoryPort } from "../memory/cases";
import { fingerprint } from "../memory/fingerprint";
import { OUTCOME_RANK } from "../remediation/measure";
import { DECISION_RANK } from "../remediation/policy";
import { dryRun, type DryRunResult } from "../remediation/twin";
import { dryRunRemediation } from "../tools/remediation-tools";
import type { ToolOutput } from "../tools/types";
import type { LLMClient, LLMHooks } from "../llm/client";
import { isAbortError } from "../llm/types";
import type { TelemetryBundle } from "../sim/types";
import { TelemetryStore } from "../telemetry/store";
import { getChange, getTrace, healthSnapshot, listChanges, queryMetric, scanAnomalies, searchLogs, searchTraces, ALL_TOOLS } from "../tools/telemetry-tools";
import type { ToolDef } from "../tools/types";
import { emptyStats, type AgentRole, type RemediationView, type RunEvent, type RunEventBody, type RunMode, type RunSource } from "./events";
import { reportToMarkdown } from "./markdown";
import { annotateFindings, evidenceIndex, symptomOnset, verifyReport } from "./verify";

const TOOLSETS: Record<SpecialistRole, ToolDef[]> = {
  logs: [searchLogs],
  metrics: [scanAnomalies, queryMetric],
  traces: [searchTraces, getTrace],
  changes: [listChanges, getChange, scanAnomalies],
};

const MODE = {
  standard: { specialistSteps: 4, skepticSteps: 4, responderSteps: 3, rounds: 2, maxAssignments: 4, maxLlmCalls: 50, maxToolCalls: 80 },
  lean: { specialistSteps: 3, skepticSteps: 3, responderSteps: 2, rounds: 1, maxAssignments: 3, maxLlmCalls: 30, maxToolCalls: 44 },
} as const;

export interface RunInput {
  runId: string;
  bundle: TelemetryBundle;
  source: RunSource;
  mode: RunMode;
  makeLLM: (hooks: LLMHooks, deadline: number) => LLMClient;
  emit: (event: RunEvent) => void;
  signal: AbortSignal;
  /** Wall-clock budget for the whole run (platform timeout minus margin). */
  maxDurationMs: number;
  /** Incident memory (recall before triage, store after a verified report). Omit to run without memory. */
  memory?: MemoryPort;
}

interface SpecialistResult {
  agent: SpecialistRole;
  round: number;
  report?: FindingsReport;
  error?: string;
}

/**
 * The investigation state machine:
 *
 *   triage ─▶ investigate (parallel specialists) ─▶ synthesize ─▶ challenge (skeptic)
 *                 ▲                                                   │ weakened / refuted
 *                 └──────────── follow-up plan (round 2) ◀────────────┘
 *   ─▶ report (scribe) ─▶ deterministic verification (citations, causality)
 *
 * Every step degrades gracefully: a failed specialist is reported and skipped,
 * a failed commander falls back to a default plan, a failed scribe yields a
 * deterministic report built from the hypothesis board.
 */
export async function runInvestigation(input: RunInput): Promise<"completed" | "degraded" | "failed"> {
  const started = Date.now();
  const cfg = MODE[input.mode];
  const stats = emptyStats();
  let seq = 0;
  const emit = (body: RunEventBody) => input.emit({ ...body, seq: seq++, at: Date.now() } as RunEvent);
  const budget = new Budget(cfg.maxLlmCalls, cfg.maxToolCalls, started + input.maxDurationMs);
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
    budget.deadline,
  );

  const store = new TelemetryStore(input.bundle);
  const alert = input.bundle.alert;
  const health = healthSnapshot(store, alert.firedAt);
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

  const cache = new Map<string, ToolOutput>();
  const ctx: AgentContext = {
    llm,
    store,
    emit,
    signal: input.signal,
    budget,
    cache,
    onCacheHit: () => {
      stats.cacheHits = (stats.cacheHits ?? 0) + 1;
      pushStats();
    },
  };
  const ctxText = contextBlock(store, health);
  let toolsUsed = 0;
  const countTools = () => (toolsUsed = budget.toolCalls);

  const agentStart = (agentId: string, role: AgentRole, objective: string, round: number) =>
    emit({ type: "agent.started", agentId, role, objective, round });

  try {
    if (!llm.configured) throw new Error("No LLM provider is configured on the server. Add GEMINI_API_KEY, or paste your own Gemini key in Settings.");

    // ---- 0. Recall similar past incidents (deterministic) ---------------------------
    let precedents: MemoryMatch[] = [];
    let searched = 0;
    if (input.memory) {
      try {
        const cases = await input.memory.list();
        searched = cases.length;
        precedents = recall(cases, fingerprint(store), input.source.kind === "scenario" ? { scenarioId: input.source.scenarioId, seed: input.source.seed } : undefined);
      } catch {
        precedents = [];
      }
      emit({ type: "memory.recalled", searched, matches: precedents });
    }
    const precedentText = precedentsBlock(precedents);

    // ---- 1. Triage --------------------------------------------------------------
    emit({ type: "phase", phase: "triage", round: 1, label: "Commander triages the alert" });
    agentStart("commander", "commander", "Triage the alert, form hypotheses, dispatch specialists", 1);
    let plan: TriagePlan;
    try {
      plan = await runAgent(ctx, {
        agentId: "commander",
        model: "smart",
        system: COMMANDER_SYSTEM,
        prompt: triagePrompt(ctxText, cfg.maxAssignments, precedentText),
        tools: [],
        final: { name: "submit_triage", description: "Submit the triage plan: situation, hypotheses and specialist assignments.", schema: TriagePlan },
        maxSteps: 1,
      });
      emit({ type: "agent.finished", agentId: "commander", role: "commander", status: "done", summary: plan.situation, output: plan });
    } catch (e) {
      if (isAbortError(e)) throw e;
      plan = defaultPlan(store);
      emit({ type: "agent.finished", agentId: "commander", role: "commander", status: "failed", summary: "Triage failed — using default plan (all specialists).", error: errMsg(e) });
    }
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

    // ---- 2. Investigate ---------------------------------------------------------
    const allResults: SpecialistResult[] = [];
    const investigate = async (assignments: TriagePlan["assignments"], round: number, hypotheses: Array<{ id: string; statement: string }>) => {
      emit({ type: "phase", phase: "investigate", round, label: round === 1 ? "Specialists investigate in parallel" : "Follow-up investigation" });
      const merged = new Map<SpecialistRole, { objective: string; focus: string[] }>();
      for (const a of assignments.slice(0, cfg.maxAssignments)) {
        const prev = merged.get(a.agent);
        merged.set(a.agent, prev ? { objective: `${prev.objective} Also: ${a.objective}`, focus: [...new Set([...prev.focus, ...a.focus_services])] } : { objective: a.objective, focus: a.focus_services });
      }
      const results = await Promise.all(
        [...merged.entries()].map(async ([agent, a]): Promise<SpecialistResult> => {
          const agentId = round === 1 ? agent : `${agent}-r${round}`;
          agentStart(agentId, agent, a.objective, round);
          try {
            const report = await runAgent(ctx, {
              agentId,
              model: "fast",
              system: specialistSystem(agent),
              prompt: specialistPrompt(ctxText, a.objective, a.focus, hypotheses, cfg.specialistSteps),
              tools: TOOLSETS[agent],
              final: { name: "submit_findings", description: "Submit verified findings with evidence refs.", schema: FindingsReport },
              maxSteps: cfg.specialistSteps,
            });
            emit({ type: "agent.finished", agentId, role: agent, status: "done", summary: report.summary, output: report });
            return { agent, round, report };
          } catch (e) {
            if (isAbortError(e)) throw e;
            emit({ type: "agent.finished", agentId, role: agent, status: "failed", summary: "Investigation failed", error: errMsg(e) });
            return { agent, round, error: errMsg(e) };
          } finally {
            countTools();
          }
        }),
      );
      allResults.push(...results);
      return results;
    };

    const findingsFor = (results: SpecialistResult[]) =>
      results.map((r) => ({
        agent: r.round > 1 ? `${r.agent} (round ${r.round})` : r.agent,
        summary: r.report?.summary ?? "",
        findings: r.report ? annotateFindings(store, r.report.findings) : [],
        error: r.error,
      }));

    await investigate(plan.assignments, 1, plan.hypotheses);
    if (allResults.every((r) => r.error)) throw new Error(`All specialists failed: ${allResults[0]?.error ?? "unknown error"}`);

    // ---- 3. Synthesize + 4. Challenge (up to N rounds) --------------------------
    let board: HypothesisBoard | undefined;
    let verdict: SkepticVerdict | undefined;
    for (let round = 1; round <= cfg.rounds; round++) {
      emit({ type: "phase", phase: "synthesize", round, label: "Commander weighs the evidence" });
      const synthId = round === 1 ? "commander-synthesis" : `commander-synthesis-r${round}`;
      agentStart(synthId, "commander", "Rank hypotheses against the evidence", round);
      try {
        board = normalizeBoard(
          await runAgent(ctx, {
            agentId: synthId,
            model: "smart",
            system: COMMANDER_SYSTEM,
            prompt: synthesisPrompt(ctxText, findingsFor(allResults), board ?? plan, verdict),
            tools: [],
            final: { name: "submit_hypotheses", description: "Submit the updated hypothesis board.", schema: HypothesisBoard },
            maxSteps: 1,
          }),
        );
        emit({ type: "agent.finished", agentId: synthId, role: "commander", status: "done", summary: board.assessment, output: board });
        emit({ type: "hypotheses", round, source: "synthesis", board });
      } catch (e) {
        if (isAbortError(e)) throw e;
        emit({ type: "agent.finished", agentId: synthId, role: "commander", status: "failed", summary: "Synthesis failed", error: errMsg(e) });
        if (!board) throw new Error(`Commander could not synthesise findings: ${errMsg(e)}`);
        break;
      }

      if (budget.shouldWrapUp(70_000, 7)) break;
      emit({ type: "phase", phase: "challenge", round, label: "Skeptic tries to falsify the leading hypothesis" });
      const skId = round === 1 ? "skeptic" : `skeptic-r${round}`;
      agentStart(skId, "skeptic", `Falsify ${board.leading_id}`, round);
      try {
        verdict = await runAgent(ctx, {
          agentId: skId,
          model: "smart",
          system: SKEPTIC_SYSTEM,
          prompt: skepticPrompt(ctxText, board, cfg.skepticSteps),
          tools: ALL_TOOLS,
          final: { name: "submit_verdict", description: "Submit your verdict on the leading hypothesis.", schema: SkepticVerdict },
          maxSteps: cfg.skepticSteps,
        });
        emit({ type: "agent.finished", agentId: skId, role: "skeptic", status: "done", summary: `${verdict.verdict}: ${verdict.reasoning}`, output: verdict });
        emit({ type: "verdict", round, hypothesisId: board.leading_id, verdict });
      } catch (e) {
        if (isAbortError(e)) throw e;
        emit({ type: "agent.finished", agentId: skId, role: "skeptic", status: "failed", summary: "Skeptic review failed", error: errMsg(e) });
        break;
      } finally {
        countTools();
      }

      if (verdict.verdict === "confirmed" || round === cfg.rounds || budget.shouldWrapUp(110_000, 16)) break;

      // Follow-up round driven by the skeptic's objections.
      const fuId = `commander-followup-r${round + 1}`;
      agentStart(fuId, "commander", "Plan follow-up to resolve the skeptic's objections", round + 1);
      let followUp: FollowUpPlan;
      try {
        followUp = await runAgent(ctx, {
          agentId: fuId,
          model: "smart",
          system: COMMANDER_SYSTEM,
          prompt: followUpPrompt(ctxText, board, verdict),
          tools: [],
          final: { name: "submit_followup", description: "Submit the follow-up assignments.", schema: FollowUpPlan },
          maxSteps: 1,
        });
        emit({ type: "agent.finished", agentId: fuId, role: "commander", status: "done", summary: followUp.rationale, output: followUp });
      } catch (e) {
        if (isAbortError(e)) throw e;
        emit({ type: "agent.finished", agentId: fuId, role: "commander", status: "failed", summary: "Follow-up planning failed", error: errMsg(e) });
        break;
      }
      await investigate(followUp.assignments, round + 1, board.hypotheses);
    }
    if (!board) throw new Error("No hypothesis board was produced");

    // ---- 5. Report + remediation (in parallel) ------------------------------------
    emit({ type: "phase", phase: "report", round: 1, label: "Scribe writes the report · Responder tests fixes in the digital twin" });
    const finalBoard = board;
    const changesLine = store.changes.map((c) => `${c.id} ${c.kind} ${c.service} ${store.fmt(c.ts)} "${c.summary}"`).join("; ");
    let degraded = false;

    const writeReport = async (): Promise<IncidentReport> => {
      agentStart("scribe", "scribe", "Write the incident report and postmortem draft", 1);
      try {
        const report = await runAgent(ctx, {
          agentId: "scribe",
          model: "smart",
          system: SCRIBE_SYSTEM,
          prompt: scribePrompt(
            ctxText,
            finalBoard,
            verdict,
            allResults.filter((r) => r.report).map((r) => ({ agent: r.agent, summary: r.report!.summary, findings: r.report!.findings })),
            changesLine,
          ),
          tools: [],
          final: { name: "submit_report", description: "Submit the incident report.", schema: IncidentReport },
          maxSteps: 1,
        });
        emit({ type: "agent.finished", agentId: "scribe", role: "scribe", status: "done", summary: report.summary, output: report });
        return report;
      } catch (e) {
        if (isAbortError(e)) throw e;
        degraded = true;
        emit({ type: "agent.finished", agentId: "scribe", role: "scribe", status: "failed", summary: "Scribe failed — deterministic report generated from the hypothesis board.", error: errMsg(e) });
        return fallbackReport(store, finalBoard, verdict, allResults.flatMap((r) => r.report?.findings ?? []));
      }
    };

    const planRemediation = async (): Promise<RemediationView> => {
      agentStart("responder", "responder", "Propose fixes and test them in the digital twin", 1);
      try {
        const plan = await runAgent(ctx, {
          agentId: "responder",
          model: "smart",
          system: RESPONDER_SYSTEM,
          prompt: responderPrompt(ctxText, finalBoard, verdict, changesLine, precedentText, cfg.responderSteps),
          tools: [dryRunRemediation, listChanges, getChange],
          final: { name: "submit_remediation", description: "Submit the remediation plan.", schema: RemediationPlan },
          maxSteps: cfg.responderSteps,
        });
        emit({ type: "agent.finished", agentId: "responder", role: "responder", status: "done", summary: plan.summary, output: plan });
        return verifyPlan(store, plan, false);
      } catch (e) {
        if (isAbortError(e)) throw e;
        emit({ type: "agent.finished", agentId: "responder", role: "responder", status: "failed", summary: "Responder failed — candidate fixes generated from the leading hypothesis and tested by code.", error: errMsg(e) });
        return verifyPlan(store, fallbackPlan(store, finalBoard), true);
      } finally {
        countTools();
      }
    };

    const [report, remediation] = await Promise.all([writeReport(), planRemediation()]);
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
        emit({ type: "memory.stored", caseId: c.id, total: searched + 1 });
      } catch {
        /* memory is best-effort */
      }
    }
    pushStats(true);
    const status = degraded ? "degraded" : "completed";
    emit({ type: "run.completed", status, durationMs: Date.now() - started, stats: { ...stats, toolCalls: Math.max(toolsUsed, budget.toolCalls) } });
    return status;
  } catch (e) {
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
