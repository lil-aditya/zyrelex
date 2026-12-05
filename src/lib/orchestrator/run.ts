import { runAgent, Budget, type AgentContext } from "../agents/runtime";
import {
  COMMANDER_SYSTEM,
  contextBlock,
  followUpPrompt,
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
  SkepticVerdict,
  TriagePlan,
  type Finding,
  type SpecialistRole,
} from "../agents/schemas";
import type { LLMClient, LLMHooks } from "../llm/client";
import { isAbortError } from "../llm/types";
import type { TelemetryBundle } from "../sim/types";
import { TelemetryStore } from "../telemetry/store";
import { getChange, getTrace, healthSnapshot, listChanges, queryMetric, scanAnomalies, searchLogs, searchTraces, ALL_TOOLS } from "../tools/telemetry-tools";
import type { ToolDef } from "../tools/types";
import { emptyStats, type AgentRole, type RunEvent, type RunEventBody, type RunMode, type RunSource } from "./events";
import { reportToMarkdown } from "./markdown";
import { annotateFindings, evidenceIndex, symptomOnset, verifyReport } from "./verify";

const TOOLSETS: Record<SpecialistRole, ToolDef[]> = {
  logs: [searchLogs],
  metrics: [scanAnomalies, queryMetric],
  traces: [searchTraces, getTrace],
  changes: [listChanges, getChange, scanAnomalies],
};

const MODE = {
  standard: { specialistSteps: 4, skepticSteps: 4, rounds: 2, maxAssignments: 4, maxLlmCalls: 44, maxToolCalls: 70 },
  lean: { specialistSteps: 3, skepticSteps: 3, rounds: 1, maxAssignments: 3, maxLlmCalls: 26, maxToolCalls: 36 },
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

  const ctx: AgentContext = { llm, store, emit, signal: input.signal, budget };
  const ctxText = contextBlock(store, health);
  let toolsUsed = 0;
  const countTools = () => (toolsUsed = budget.toolCalls);

  const agentStart = (agentId: string, role: AgentRole, objective: string, round: number) =>
    emit({ type: "agent.started", agentId, role, objective, round });

  try {
    if (!llm.configured) throw new Error("No LLM provider is configured on the server. Add GEMINI_API_KEY, or paste your own Gemini key in Settings.");

    // ---- 1. Triage --------------------------------------------------------------
    emit({ type: "phase", phase: "triage", round: 1, label: "Commander triages the alert" });
    agentStart("commander", "commander", "Triage the alert, form hypotheses, dispatch specialists", 1);
    let plan: TriagePlan;
    try {
      plan = await runAgent(ctx, {
        agentId: "commander",
        model: "smart",
        system: COMMANDER_SYSTEM,
        prompt: triagePrompt(ctxText, cfg.maxAssignments),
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

      if (budget.shouldWrapUp(60_000, 3)) break;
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

      if (verdict.verdict === "confirmed" || round === cfg.rounds || budget.shouldWrapUp(110_000, 12)) break;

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

    // ---- 5. Report ----------------------------------------------------------------
    emit({ type: "phase", phase: "report", round: 1, label: "Scribe writes the incident report" });
    agentStart("scribe", "scribe", "Write the incident report and postmortem draft", 1);
    let report: IncidentReport;
    let degraded = false;
    try {
      report = await runAgent(ctx, {
        agentId: "scribe",
        model: "smart",
        system: SCRIBE_SYSTEM,
        prompt: scribePrompt(
          ctxText,
          board,
          verdict,
          allResults.filter((r) => r.report).map((r) => ({ agent: r.agent, summary: r.report!.summary, findings: r.report!.findings })),
          store.changes.map((c) => `${c.id} ${c.kind} ${c.service} ${store.fmt(c.ts)} "${c.summary}"`).join("; "),
        ),
        tools: [],
        final: { name: "submit_report", description: "Submit the incident report.", schema: IncidentReport },
        maxSteps: 1,
      });
      emit({ type: "agent.finished", agentId: "scribe", role: "scribe", status: "done", summary: report.summary, output: report });
    } catch (e) {
      if (isAbortError(e)) throw e;
      degraded = true;
      report = fallbackReport(store, board, verdict, allResults.flatMap((r) => r.report?.findings ?? []));
      emit({ type: "agent.finished", agentId: "scribe", role: "scribe", status: "failed", summary: "Scribe failed — deterministic report generated from the hypothesis board.", error: errMsg(e) });
    }

    const verification = verifyReport(store, report);
    emit({
      type: "report",
      report,
      markdown: reportToMarkdown(report, alert, verification, Date.now()),
      verification,
      evidence: evidenceIndex(store, report, board),
      degraded,
    });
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
