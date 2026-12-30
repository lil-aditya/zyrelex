import { describe, expect, it } from "vitest";
import type { IncidentReport } from "../src/lib/agents/schemas";
import { verifyReport } from "../src/lib/orchestrator/verify";
import { recall, type IncidentCase, type MemoryPort } from "../src/lib/memory/cases";
import { fingerprint, similarity } from "../src/lib/memory/fingerprint";
import type { RunEvent } from "../src/lib/orchestrator/events";
import { pickBest, runInvestigation } from "../src/lib/orchestrator/run";
import { evaluatePolicy } from "../src/lib/remediation/policy";
import { dryRun } from "../src/lib/remediation/twin";
import { runScenario } from "../src/lib/sim/scenarios";
import { bundleFromRawLogs } from "../src/lib/telemetry/ingest";
import { TelemetryStore } from "../src/lib/telemetry/store";
import { ScriptedProvider, scriptedClient } from "./helpers/scripted-llm";

const storeFor = (id: string, seed: number) => {
  const sim = runScenario(id, seed);
  return { store: new TelemetryStore(sim.bundle), truth: sim.truth, bundle: sim.bundle };
};

describe("digital twin", () => {
  it("resolves the incident when the true trigger is rolled back, and shows no effect for a red herring", () => {
    const { store, truth, bundle } = storeFor("checkout-timeouts", 31);
    const fix = dryRun(store, { type: "rollback_change", target: truth.causalChangeId! });
    expect(fix.twin).toBe(true);
    expect(fix.outcome).toBe("resolved");
    expect(fix.abnormal!.after).toBeLessThan(fix.abnormal!.before);
    const herring = bundle.changes.find((c) => c.service === "catalog-svc" && c.kind === "deploy" && c.ts < bundle.alert.firedAt)!;
    expect(dryRun(store, { type: "rollback_change", target: herring.id }).outcome).toBe("no_effect");
  });

  it("catches a restart that only helps until the leak refills memory", () => {
    const { store, truth } = storeFor("orders-intermittent-503", 31);
    expect(dryRun(store, { type: "restart_service", target: "orders-svc" }).outcome).toBe("temporary");
    expect(dryRun(store, { type: "rollback_change", target: truth.causalChangeId! }).outcome).toBe("resolved");
  });

  it("fails over around a third-party outage, which a rollback cannot fix", () => {
    const { store, bundle } = storeFor("checkout-provider-errors", 31);
    expect(dryRun(store, { type: "failover_dependency", target: "payment-provider" }).outcome).toBe("resolved");
    const deploy = bundle.changes.find((c) => c.service === "payments-svc" && c.kind === "deploy")!;
    expect(dryRun(store, { type: "rollback_change", target: deploy.id }).outcome).toBe("no_effect");
  });

  it("rejects impossible actions and has no twin for uploaded telemetry", () => {
    const { store } = storeFor("checkout-timeouts", 31);
    expect(dryRun(store, { type: "rollback_change", target: "C-0000" }).outcome).toBe("invalid");
    expect(dryRun(store, { type: "failover_dependency", target: "payments-svc" }).outcome).toBe("invalid");
    expect(() => dryRun(store, { type: "restart_service", target: "nope-svc" }, { strict: true })).toThrow(/Unknown service/);
    const upload = new TelemetryStore(bundleFromRawLogs("2026-12-05T14:02:11Z ERROR [api] boom\n2026-12-05T14:03:11Z ERROR [api] boom", "API errors"));
    expect(dryRun(upload, { type: "restart_service", target: "api" }).outcome).toBe("unavailable");
  });
});

describe("counterfactual guardrail", () => {
  it("flags a claimed trigger whose rollback changes nothing in the twin", () => {
    const { store, truth, bundle } = storeFor("cert-expiry", 31);
    expect(truth.causalChangeId).toBeNull();
    const deploy = bundle.changes.find((c) => c.service === "inventory-svc" && c.kind === "deploy")!;
    const report = (trigger?: string): IncidentReport => ({
      title: "t",
      severity: "SEV1",
      summary: "s",
      root_cause: { service: "inventory-svc", category: "secret_or_credential", ...(trigger ? { causal_change: trigger } : {}), description: "d", mechanism: ["m"] },
      confidence: 0.8,
      impact: { user_impact: "u", affected_services: ["inventory-svc"], started_at: "00:00", detected_at: "00:00" },
      timeline: [],
      evidence: [],
      ruled_out: [],
      remediation: { immediate: [], follow_up: [] },
    });
    expect(verifyReport(store, report(deploy.id)).counterfactual?.status).toBe("inconsistent");
    expect(verifyReport(store, report()).counterfactual).toBeUndefined();
    const ct = storeFor("checkout-timeouts", 31);
    expect(verifyReport(ct.store, report(ct.truth.causalChangeId!)).counterfactual?.status).toBe("consistent");
  });
});

describe("remediation policy", () => {
  it("applies policy-as-code rules", () => {
    const { store, truth } = storeFor("payment-auth-failures", 31);
    const secret = evaluatePolicy(store, { type: "rollback_change", target: truth.causalChangeId! });
    expect(secret.decision).toBe("escalate");
    expect(secret.approver).toMatch(/security/);
    expect(evaluatePolicy(store, { type: "restart_service", target: "payments-svc" }).decision).toBe("auto");
    expect(evaluatePolicy(store, { type: "restart_service", target: "payments-db" }).decision).toBe("escalate");
    const radius = evaluatePolicy(store, { type: "restart_service", target: "payments-svc" }).blastRadius;
    expect(radius).toEqual(expect.arrayContaining(["payments-svc", "orders-svc", "web-gateway"]));
  });

  it("prefers the resolving action with the least friction", () => {
    const { store, truth } = storeFor("payment-auth-failures", 31);
    const results = [
      dryRun(store, { type: "rollback_change", target: truth.causalChangeId! }),
      dryRun(store, { type: "restart_service", target: "payments-svc" }),
      dryRun(store, { type: "failover_dependency", target: "payment-provider" }),
    ];
    expect(results.map((r) => r.outcome)).toEqual(["resolved", "resolved", "no_effect"]);
    expect(pickBest(results)).toBe(1); // both resolve; a restart needs no approval, re-enabling a revoked key does
  });
});

describe("incident memory", () => {
  it("matches the same failure mode across seeds far above unrelated incidents", () => {
    const a = fingerprint(storeFor("checkout-timeouts", 41).store);
    const b = fingerprint(storeFor("checkout-timeouts", 42).store);
    const c = fingerprint(storeFor("slow-product-pages", 41).store);
    const same = similarity(a, b);
    expect(same.score).toBeGreaterThan(0.65);
    expect(similarity(a, c).score).toBeLessThan(same.score - 0.25);
    expect(same.shared.anomalies.length).toBeGreaterThan(0);
  });

  it("never recalls the run's own scenario and seed", () => {
    const { store } = storeFor("checkout-timeouts", 41);
    const fp = fingerprint(store);
    const mk = (seed: number): IncidentCase => ({
      id: `INC-${seed}`,
      createdAt: 0,
      incidentAt: 0,
      title: "t",
      source: { kind: "scenario", scenarioId: "checkout-timeouts", seed },
      fingerprint: fingerprint(storeFor("checkout-timeouts", seed).store),
      diagnosis: { service: "payments-svc", category: "code_regression", summary: "s" },
      verification: { citations: "1/1", causality: "ok" },
    });
    const ids = recall([mk(41), mk(43)], fp, { scenarioId: "checkout-timeouts", seed: 41 }).map((m) => m.id);
    expect(ids).toEqual(["INC-43"]);
  });
});

describe("orchestrator: remediation, memory, cache", () => {
  const run = async (provider: ScriptedProvider, memory?: MemoryPort) => {
    const { bundle } = runScenario("checkout-timeouts", 3);
    const events: RunEvent[] = [];
    const status = await runInvestigation({
      runId: "test-rem",
      bundle,
      source: { kind: "scenario", scenarioId: "checkout-timeouts", seed: 3, title: "t" },
      mode: "standard",
      makeLLM: (hooks) => scriptedClient(provider, hooks),
      emit: (e) => events.push(e),
      signal: new AbortController().signal,
      maxDurationMs: 120_000,
      memory,
    });
    return { status, events };
  };

  it("tests every proposed fix in the twin and stores the case in memory", async () => {
    const cases: IncidentCase[] = [];
    const memory: MemoryPort = { list: async () => [...cases], add: async (c) => void cases.push(c) };
    const { status, events } = await run(new ScriptedProvider(), memory);
    expect(status).toBe("completed");
    const rem = events.find((e) => e.type === "remediation");
    expect(rem?.type).toBe("remediation");
    if (rem?.type !== "remediation") return;
    expect(rem.twin).toBe(true);
    // restart doesn't fix a code regression; C-0000 doesn't exist; so the twin search adds the rollback that does
    expect(rem.results.map((r) => r.outcome)).toEqual(["no_effect", "invalid", "resolved"]);
    expect(rem.search).toMatchObject({ from: 2, added: 1 });
    expect(rem.results[2].action.type).toBe("rollback_change");
    expect(rem.recommended).toBe(2);
    expect(rem.overridden).toBe(true);
    expect(rem.coherence?.status).toBe("coherent");
    expect(events.some((e) => e.type === "tool.result" && e.tool === "dry_run_remediation")).toBe(true);
    const report = events.find((e) => e.type === "report");
    expect(report?.type === "report" && report.markdown).toContain("Remediation plan (tested in the digital twin)");
    // the postmortem action item: a detection rule, written and backtested by code
    expect(rem.prevention?.healthy.falsePages).toBe(0);
    expect(report?.type === "report" && report.markdown).toContain("Prevention (backtested in the digital twin)");
    expect(events.some((e) => e.type === "memory.recalled")).toBe(true);
    expect(events.some((e) => e.type === "memory.stored")).toBe(true);
    expect(cases).toHaveLength(1);
  });

  it("falls back to code-generated fixes when the responder fails", async () => {
    const { status, events } = await run(new ScriptedProvider({ failResponder: true }));
    expect(status).toBe("completed");
    const rem = events.find((e) => e.type === "remediation");
    if (rem?.type !== "remediation") throw new Error("no remediation event");
    expect(rem.degraded).toBe(true);
    expect(rem.recommended).toBe(rem.best);
    expect(rem.results.length).toBeGreaterThan(0);
  });

  it("answers repeated identical tool calls from the shared cache", async () => {
    const { events } = await run(new ScriptedProvider());
    const cached = events.filter((e) => e.type === "tool.result" && e.cached);
    expect(cached.length).toBeGreaterThan(0); // metrics and changes analysts both run scan_anomalies with no args
    const done = events.at(-1);
    expect(done?.type === "run.completed" && done.stats.cacheHits).toBeGreaterThan(0);
  });
});
