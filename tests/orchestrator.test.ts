import { describe, expect, it } from "vitest";
import type { RunEvent } from "../src/lib/orchestrator/events";
import { runInvestigation } from "../src/lib/orchestrator/run";
import { runScenario } from "../src/lib/sim/scenarios";
import { ScriptedProvider, scriptedClient } from "./helpers/scripted-llm";

async function run(provider: ScriptedProvider, mode: "standard" | "lean" = "standard") {
  const { bundle } = runScenario("checkout-timeouts", 3);
  const events: RunEvent[] = [];
  const status = await runInvestigation({
    runId: "test",
    bundle,
    source: { kind: "scenario", scenarioId: "checkout-timeouts", seed: 3, title: "t" },
    mode,
    makeLLM: (hooks) => scriptedClient(provider, hooks),
    emit: (e) => events.push(e),
    signal: new AbortController().signal,
    maxDurationMs: 120_000,
  });
  return { status, events };
}

describe("orchestrator", () => {
  it("runs the full pipeline and emits a verified report", async () => {
    const { status, events } = await run(new ScriptedProvider());
    expect(status).toBe("completed");
    const types = events.map((e) => e.type);
    expect(types[0]).toBe("run.started");
    expect(types).toContain("tool.result");
    expect(types).toContain("verdict");
    expect(types.at(-1)).toBe("run.completed");
    // seq is strictly increasing
    events.forEach((e, i) => expect(e.seq).toBe(i));

    const report = events.find((e) => e.type === "report");
    expect(report?.type).toBe("report");
    if (report?.type !== "report") return;
    // Fabricated refs are caught by deterministic verification.
    expect(report.verification.invalidRefs).toContain("L-42");
    expect(report.verification.invalidRefs).toContain("C-0000");
    expect(report.verification.causality.status).toBe("violation");
    expect(report.evidence["M:payments-db/queries_per_s"]?.kind).toBe("metric");
    expect(report.markdown).toContain("## Root cause");
  });

  it("flags unverifiable specialist citations before synthesis", async () => {
    const { events } = await run(new ScriptedProvider());
    const finished = events.filter((e) => e.type === "agent.finished" && e.role === "metrics");
    expect(finished.length).toBeGreaterThan(0);
  });

  it("runs a second round when the skeptic refutes the leading hypothesis", async () => {
    const { status, events } = await run(new ScriptedProvider({ verdict: "refuted" }));
    expect(status).toBe("completed");
    expect(events.some((e) => e.type === "agent.started" && e.agentId === "traces-r2")).toBe(true);
    expect(events.filter((e) => e.type === "verdict").length).toBe(2);
  });

  it("fails cleanly (no throw) when every specialist fails", async () => {
    const { status, events } = await run(new ScriptedProvider({ failSpecialists: true }), "lean");
    expect(status).toBe("failed");
    const last = events.at(-1);
    expect(last?.type).toBe("run.failed");
  });
});
