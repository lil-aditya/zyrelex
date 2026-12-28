import { describe, expect, it } from "vitest";
import { sleep } from "../src/lib/llm/limiter";
import type { LLMRequest, LLMResponse } from "../src/lib/llm/types";
import type { RunEvent } from "../src/lib/orchestrator/events";
import { runInvestigation, type RunCheckpoint, type SliceOptions } from "../src/lib/orchestrator/run";
import { runScenario } from "../src/lib/sim/scenarios";
import { ScriptedProvider, scriptedClient } from "./helpers/scripted-llm";

/** Scripted model that takes `delayMs` per call and honours aborts. */
class SlowProvider extends ScriptedProvider {
  constructor(private readonly delayMs: number) {
    super();
  }
  async generate(req: LLMRequest): Promise<LLMResponse> {
    await sleep(this.delayMs, req.signal);
    return super.generate(req);
  }
}

async function runSliced(provider: ScriptedProvider, slice?: SliceOptions) {
  const { bundle } = runScenario("checkout-timeouts", 3);
  const events: RunEvent[] = [];
  let checkpoint: RunCheckpoint | undefined;
  let slices = 0;
  let outcome: string;
  do {
    const from = checkpoint;
    checkpoint = undefined;
    outcome = await runInvestigation({
      runId: "slice-test",
      bundle,
      source: { kind: "scenario", scenarioId: "checkout-timeouts", seed: 3, title: "t" },
      mode: "standard",
      makeLLM: (hooks) => scriptedClient(provider, hooks),
      emit: (e) => events.push(e),
      signal: new AbortController().signal,
      maxDurationMs: 120_000,
      ...(slice ? { slice } : {}),
      ...(from ? { resumeFrom: JSON.parse(JSON.stringify(from)) as RunCheckpoint } : {}),
      onCheckpoint: (cp) => (checkpoint = cp),
    });
    slices++;
  } while (outcome === "suspended" && slices < 200);
  return { outcome, events, slices };
}

const shape = (events: RunEvent[]) => events.filter((e) => e.type !== "stats").map((e) => (e.type === "agent.started" || e.type === "agent.finished" ? `${e.type}:${e.agentId}` : e.type));

describe("sliced (resumable) runs", () => {
  it("pausing after every model call reaches the same result as one uninterrupted run", async () => {
    const whole = await runSliced(new ScriptedProvider());
    const sliced = await runSliced(new ScriptedProvider(), { softMs: -1, hardMs: 60_000 });
    expect(whole.outcome).toBe("completed");
    expect(sliced.outcome).toBe("completed");
    expect(sliced.slices).toBeGreaterThan(5);
    // Event numbering continues across slices with no gaps or repeats.
    sliced.events.forEach((e, i) => expect(e.seq).toBe(i));
    // Same agents, same phases, same verdicts, same report.
    expect(new Set(shape(sliced.events))).toEqual(new Set(shape(whole.events)));
    const started = sliced.events.filter((e) => e.type === "agent.started").map((e) => (e.type === "agent.started" ? e.agentId : ""));
    expect(new Set(started).size).toBe(started.length);
    expect(sliced.events.filter((e) => e.type === "run.started")).toHaveLength(1);
    expect(sliced.events.filter((e) => e.type === "phase")).toHaveLength(whole.events.filter((e) => e.type === "phase").length);
    const report = (es: RunEvent[]) => es.find((e) => e.type === "report");
    const r1 = report(whole.events);
    const r2 = report(sliced.events);
    expect(r2?.type === "report" && r2.report.root_cause.service).toBe(r1?.type === "report" && r1.report.root_cause.service);
    expect(sliced.events.at(-1)?.type).toBe("run.completed");
  });

  it("resumes calls that a slice's hard deadline cut off mid-flight", async () => {
    const { outcome, events, slices } = await runSliced(new SlowProvider(40), { softMs: 0, hardMs: 100 });
    expect(outcome).toBe("completed");
    expect(slices).toBeGreaterThan(2);
    events.forEach((e, i) => expect(e.seq).toBe(i));
    expect(events.some((e) => e.type === "remediation")).toBe(true);
    expect(events.at(-1)?.type).toBe("run.completed");
  });

  it("produces a checkpoint that survives a JSON round trip", async () => {
    const { bundle } = runScenario("checkout-timeouts", 3);
    let cp: RunCheckpoint | undefined;
    const out = await runInvestigation({
      runId: "cp",
      bundle,
      source: { kind: "scenario", scenarioId: "checkout-timeouts", seed: 3, title: "t" },
      mode: "standard",
      makeLLM: (hooks) => scriptedClient(new ScriptedProvider(), hooks),
      emit: () => undefined,
      signal: new AbortController().signal,
      maxDurationMs: 120_000,
      slice: { softMs: -1, hardMs: 60_000 },
      onCheckpoint: (c) => (cp = c),
    });
    expect(out).toBe("suspended");
    expect(cp).toBeDefined();
    expect(JSON.parse(JSON.stringify(cp))).toEqual(cp);
    expect(cp!.slices).toBe(1);
    expect(cp!.stats.llmCalls).toBeGreaterThan(0);
  });
});
