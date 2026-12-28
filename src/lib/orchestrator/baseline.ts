import { Budget, runAgent, type AgentContext } from "../agents/runtime";
import { contextBlock, RULES } from "../agents/prompts";
import { IncidentReport } from "../agents/schemas";
import { isAbortError } from "../llm/types";
import { TelemetryStore } from "../telemetry/store";
import type { ToolOutput } from "../tools/types";
import { ALL_TOOLS, healthSnapshot } from "../tools/telemetry-tools";
import { emptyStats, type RunEvent, type RunEventBody } from "./events";
import { reportToMarkdown } from "./markdown";
import type { RunInput } from "./run";
import { evidenceIndex, verifyReport } from "./verify";

/**
 * Ablation baseline for the eval: ONE agent on the stronger model, with the
 * same seven tools, telemetry, prompt-injection guardrail, budgets and
 * deterministic verification, but no specialists, no skeptic, no structure.
 * It answers "does the multi-agent architecture earn its complexity?"
 */
const STEPS = 12;
const MAX_LLM_CALLS = 22;

export async function runSingleAgent(input: Pick<RunInput, "runId" | "bundle" | "source" | "mode" | "makeLLM" | "emit" | "signal" | "maxDurationMs">): Promise<"completed" | "failed"> {
  const started = Date.now();
  const stats = emptyStats();
  let seq = 0;
  const emit = (body: RunEventBody) => input.emit({ ...body, seq: seq++, at: Date.now() } as RunEvent);
  const budget = new Budget(MAX_LLM_CALLS, 80, started + input.maxDurationMs);
  const llm = input.makeLLM(
    {
      onCall: (i) => {
        stats.llmCalls++;
        budget.llmCalls++;
        stats.inputTokens += i.inputTokens;
        stats.outputTokens += i.outputTokens;
        const k = `${i.provider}/${i.model}`;
        stats.models[k] = (stats.models[k] ?? 0) + 1;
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
  emit({ type: "run.started", runId: input.runId, source: input.source, alert, window: { start: store.start, end: store.end }, services: health, mode: input.mode, models: llm.describe() });
  const ctx: AgentContext = { llm, store, emit, signal: input.signal, budget, cache: new Map<string, ToolOutput>() };
  try {
    emit({ type: "agent.started", agentId: "solo", role: "commander", objective: "Investigate alone and write the incident report", round: 1 });
    const report = await runAgent(ctx, {
      agentId: "solo",
      model: "smart",
      system: `${RULES}\n\nROLE: Incident investigator working alone. Use the tools to find where the problem originates and what triggered it, then write the incident report.`,
      prompt: `${contextBlock(store, health)}\n\nTASK: Investigate this incident with the tools (you have at most ${STEPS - 1} rounds of tool calls; batch independent calls), then call submit_report with the full incident report: root cause service, category, the triggering change ref if any, causal chain, timeline with evidence refs, ruled-out hypotheses and remediation.`,
      tools: ALL_TOOLS,
      final: { name: "submit_report", description: "Submit the incident report.", schema: IncidentReport },
      maxSteps: STEPS,
    });
    emit({ type: "agent.finished", agentId: "solo", role: "commander", status: "done", summary: report.summary, output: report });
    const verification = verifyReport(store, report);
    emit({ type: "report", report, markdown: reportToMarkdown(report, alert, verification, Date.now()), verification, evidence: evidenceIndex(store, report), degraded: false });
    stats.toolCalls = budget.toolCalls;
    emit({ type: "run.completed", status: "completed", durationMs: Date.now() - started, stats });
    return "completed";
  } catch (e) {
    stats.toolCalls = budget.toolCalls;
    emit({ type: "run.failed", error: isAbortError(e) ? "Run cancelled" : (e instanceof Error ? e.message : String(e)).slice(0, 300), stats });
    return "failed";
  }
}
