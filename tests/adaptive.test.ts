import { describe, expect, it } from "vitest";
import type { LLMRequest, LLMResponse } from "../src/lib/llm/types";
import type { RunEvent } from "../src/lib/orchestrator/events";
import { escalationReasons, runInvestigation } from "../src/lib/orchestrator/run";
import { verifyReport } from "../src/lib/orchestrator/verify";
import { runScenario } from "../src/lib/sim/scenarios";
import { TelemetryStore } from "../src/lib/telemetry/store";
import { ScriptedProvider, scriptedClient } from "./helpers/scripted-llm";

const { bundle, truth } = runScenario("checkout-timeouts", 3);

/** A first responder that files a sound, well-cited report. */
class GoodResponder extends ScriptedProvider {
  async generate(req: LLMRequest): Promise<LLMResponse> {
    const names = (req.tools ?? []).map((t) => t.name);
    if (names.includes("submit_report") && names.includes("search_logs")) {
      return {
        text: "",
        toolCalls: [
          {
            id: "r1",
            name: "submit_report",
            args: {
              title: "Checkout timeouts from payments-svc deploy",
              severity: "SEV2",
              summary: "A payments-svc deploy added per-item queries; the pool saturated.",
              root_cause: { service: "payments-svc", category: "code_regression", causal_change: truth.causalChangeId, description: "N+1 queries exhausted the pool", mechanism: ["deploy", "query surge", "pool exhaustion", "timeouts"] },
              confidence: 0.9,
              impact: { user_impact: "checkouts timed out", affected_services: ["payments-svc", "web-gateway"], started_at: "00:00", detected_at: "00:04" },
              timeline: [{ time: "00:00", event: "query surge", evidence: ["M:payments-db/queries_per_s"] }],
              evidence: [{ ref: "M:payments-db/queries_per_s", why_it_matters: "7x queries" }, { ref: truth.causalChangeId!, why_it_matters: "the deploy" }],
              ruled_out: [{ hypothesis: "provider outage", reason: "probes healthy" }],
              remediation: { immediate: ["roll back"], follow_up: ["add an index"] },
            },
          },
        ],
        usage: { inputTokens: 10, outputTokens: 10 },
        provider: this.provider,
        model: this.model,
      };
    }
    return super.generate(req);
  }
}

async function run(provider: ScriptedProvider) {
  const events: RunEvent[] = [];
  const status = await runInvestigation({
    runId: "adaptive",
    bundle,
    source: { kind: "scenario", scenarioId: "checkout-timeouts", seed: 3, title: "t" },
    mode: "standard",
    strategy: "adaptive",
    makeLLM: (hooks) => scriptedClient(provider, hooks),
    emit: (e) => events.push(e),
    signal: new AbortController().signal,
    maxDurationMs: 120_000,
  });
  const started = events.filter((e) => e.type === "agent.started").map((e) => (e.type === "agent.started" ? e.agentId : ""));
  return { status, events, started };
}

describe("adaptive strategy", () => {
  it("takes the fast path when the first responder's report passes every check", async () => {
    const { status, events, started } = await run(new GoodResponder());
    expect(status).toBe("completed");
    const esc = events.find((e) => e.type === "escalation");
    expect(esc?.type === "escalation" && esc.escalate).toBe(false);
    expect(started).toEqual(["investigator", "responder"]); // no team
    const report = events.find((e) => e.type === "report");
    expect(report?.type === "report" && report.report.root_cause.causal_change).toBe(truth.causalChangeId);
    expect(report?.type === "report" && report.verification.counterfactual?.status).toBe("consistent");
    expect(events.some((e) => e.type === "remediation")).toBe(true);
  });

  it("escalates to the full team when the report cites evidence that doesn't exist", async () => {
    const { status, events, started } = await run(new ScriptedProvider());
    expect(status).toBe("completed");
    const esc = events.find((e) => e.type === "escalation");
    expect(esc?.type === "escalation" && esc.escalate).toBe(true);
    expect(esc?.type === "escalation" && esc.reasons.join(" ")).toMatch(/not found in the telemetry/);
    expect(started).toEqual(expect.arrayContaining(["investigator", "commander", "skeptic", "scribe", "responder"]));
  });

  it("gates on causality, counterfactuals, confidence and prompt injection", () => {
    const store = new TelemetryStore(bundle);
    const decoy = bundle.changes.find((c) => c.service === "catalog-svc" && c.kind === "deploy" && c.ts < bundle.alert.firedAt)!;
    const report = {
      title: "t",
      severity: "SEV2" as const,
      summary: "s",
      root_cause: { service: "payments-svc", category: "code_regression" as const, causal_change: decoy.id, description: "d", mechanism: ["m"] },
      confidence: 0.6,
      impact: { user_impact: "u", affected_services: ["payments-svc"], started_at: "00:00", detected_at: "00:00" },
      timeline: [{ time: "00:00", event: "e", evidence: ["M:payments-db/queries_per_s"] }],
      evidence: [{ ref: "M:payments-db/queries_per_s", why_it_matters: "w" }],
      ruled_out: [],
      remediation: { immediate: [], follow_up: [] },
    };
    const reasons = escalationReasons(report, verifyReport(store, report), 2).join(" | ");
    expect(reasons).toMatch(/doesn't change the outcome in the twin/);
    expect(reasons).toMatch(/confidence is only 60%/);
    expect(reasons).toMatch(/tried to instruct the agents/);
  });

  it("resumes the fast path across time slices", async () => {
    const provider = new GoodResponder();
    const events: RunEvent[] = [];
    let cp: Parameters<NonNullable<Parameters<typeof runInvestigation>[0]["onCheckpoint"]>>[0] | undefined;
    let outcome: string;
    let slices = 0;
    do {
      const from = cp;
      cp = undefined;
      outcome = await runInvestigation({
        runId: "adaptive-sliced",
        bundle,
        source: { kind: "scenario", scenarioId: "checkout-timeouts", seed: 3, title: "t" },
        mode: "standard",
        strategy: "adaptive",
        makeLLM: (hooks) => scriptedClient(provider, hooks),
        emit: (e) => events.push(e),
        signal: new AbortController().signal,
        maxDurationMs: 120_000,
        slice: { softMs: -1, hardMs: 60_000 },
        ...(from ? { resumeFrom: JSON.parse(JSON.stringify(from)) } : {}),
        onCheckpoint: (c) => (cp = c),
      });
      slices++;
    } while (outcome === "suspended" && slices < 50);
    expect(outcome).toBe("completed");
    expect(slices).toBeGreaterThan(1);
    events.forEach((e, i) => expect(e.seq).toBe(i));
    expect(events.filter((e) => e.type === "escalation")).toHaveLength(1);
  });
});
