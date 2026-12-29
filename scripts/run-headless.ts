import { buildLLMClient } from "../src/lib/llm/config";
import type { MemoryPort } from "../src/lib/memory/cases";
import type { RunEvent, RunMode } from "../src/lib/orchestrator/events";
import { runSingleAgent } from "../src/lib/orchestrator/baseline";
import { runInvestigation } from "../src/lib/orchestrator/run";
import { runScenario } from "../src/lib/sim/scenarios";

/** Run one scenario investigation outside the web server (used by eval + record). */
export type Variant = "team" | "single" | "adaptive";

export async function runHeadless(scenarioId: string, seed: number, mode: RunMode, log = false, memory?: MemoryPort, variant: Variant = "team") {
  const { bundle, truth } = runScenario(scenarioId, seed);
  const events: RunEvent[] = [];
  const run = variant === "single" ? runSingleAgent : runInvestigation;
  const status = await run({
    runId: `${scenarioId}-${seed}`,
    bundle,
    source: { kind: "scenario", scenarioId, seed, title: bundle.meta.title },
    mode,
    makeLLM: (hooks, deadline) => buildLLMClient({}, { hooks, deadline }),
    memory,
    strategy: variant === "adaptive" ? "adaptive" : "team",
    emit: (e) => {
      events.push(e);
      if (!log) return;
      if (e.type === "memory.recalled") console.log(`  ⌕ memory: ${e.matches.length} precedent(s) of ${e.searched}${e.matches.length ? ` (best ${e.matches[0].score} ${e.matches[0].id})` : ""}`);
      if (e.type === "escalation") console.log(`  ⇪ ${e.escalate ? `escalated to the team: ${e.reasons.join("; ")}` : "fast path: checks passed, no escalation"}`);
      if (e.type === "agent.started") console.log(`  ▶ ${e.agentId}: ${e.objective.slice(0, 90)}`);
      if (e.type === "tool.result") console.log(`    · ${e.agentId} ${e.tool}${e.cached ? " (cached)" : ""}: ${e.summary.slice(0, 110)}`);
      if (e.type === "agent.finished") console.log(`  ${e.status === "done" ? "✓" : "✗"} ${e.agentId}: ${(e.error ?? e.summary).slice(0, 140)}`);
      if (e.type === "remediation") e.results.forEach((r, i) => console.log(`    ${i === e.recommended ? "★" : " "} ${r.label}: ${r.outcome} · ${r.policy.decision}`));
      if (e.type === "llm.retry") console.log(`    ↻ retry ${e.model} ${e.kind} in ${e.delayMs}ms`);
      if (e.type === "llm.failover") console.log(`    ⇄ failover ${e.from} -> ${e.to}`);
      if (e.type === "run.failed") console.log(`  RUN FAILED: ${e.error}`);
    },
    signal: new AbortController().signal,
    maxDurationMs: Number(process.env.RUN_MAX_SECONDS ?? 600) * 1000,
  });
  return { status, events, bundle, truth };
}
