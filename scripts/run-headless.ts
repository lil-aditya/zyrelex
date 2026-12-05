import { buildLLMClient } from "../src/lib/llm/config";
import type { RunEvent, RunMode } from "../src/lib/orchestrator/events";
import { runInvestigation } from "../src/lib/orchestrator/run";
import { runScenario } from "../src/lib/sim/scenarios";

/** Run one scenario investigation outside the web server (used by eval + record). */
export async function runHeadless(scenarioId: string, seed: number, mode: RunMode, log = false) {
  const { bundle, truth } = runScenario(scenarioId, seed);
  const events: RunEvent[] = [];
  const status = await runInvestigation({
    runId: `${scenarioId}-${seed}`,
    bundle,
    source: { kind: "scenario", scenarioId, seed, title: bundle.meta.title },
    mode,
    makeLLM: (hooks, deadline) => buildLLMClient({}, { hooks, deadline }),
    emit: (e) => {
      events.push(e);
      if (!log) return;
      if (e.type === "agent.started") console.log(`  ▶ ${e.agentId}: ${e.objective.slice(0, 90)}`);
      if (e.type === "tool.result") console.log(`    · ${e.agentId} ${e.tool}: ${e.summary.slice(0, 110)}`);
      if (e.type === "agent.finished") console.log(`  ${e.status === "done" ? "✓" : "✗"} ${e.agentId}: ${(e.error ?? e.summary).slice(0, 140)}`);
      if (e.type === "llm.retry") console.log(`    ↻ retry ${e.model} ${e.kind} in ${e.delayMs}ms`);
      if (e.type === "llm.failover") console.log(`    ⇄ failover ${e.from} -> ${e.to}`);
      if (e.type === "run.failed") console.log(`  RUN FAILED: ${e.error}`);
    },
    signal: new AbortController().signal,
    maxDurationMs: Number(process.env.RUN_MAX_SECONDS ?? 600) * 1000,
  });
  return { status, events, bundle, truth };
}
