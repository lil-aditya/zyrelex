import { describe, expect, it } from "vitest";
import { gradeReport } from "../src/lib/eval/grade";
import { verifyReport } from "../src/lib/orchestrator/verify";
import { SCENARIOS, runScenario } from "../src/lib/sim/scenarios";
import { simulate } from "../src/lib/sim/engine";
import { detectShift } from "../src/lib/telemetry/analysis";
import { bundleFromRawLogs, bundleFromUpload } from "../src/lib/telemetry/ingest";
import { TelemetryStore } from "../src/lib/telemetry/store";
import { getChange, getTrace, listChanges, queryMetric, scanAnomalies, searchLogs, searchTraces } from "../src/lib/tools/telemetry-tools";
import type { IncidentReport } from "../src/lib/agents/schemas";

describe("simulator", () => {
  it("is deterministic per (scenario, seed) and varies across seeds", () => {
    const def = SCENARIOS[0];
    const a = simulate(def, 11);
    const b = simulate(def, 11);
    const c = simulate(def, 12);
    expect(JSON.stringify(a.bundle)).toBe(JSON.stringify(b.bundle));
    expect(JSON.stringify(a.bundle.metrics)).not.toBe(JSON.stringify(c.bundle.metrics));
  });

  for (const s of SCENARIOS) {
    it(`${s.id}: ground truth is consistent with the telemetry`, () => {
      const { bundle, truth } = runScenario(s.id, 5);
      const store = new TelemetryStore(bundle);
      if (truth.causalChangeId) {
        const change = store.change(truth.causalChangeId);
        expect(change).toBeDefined();
        expect(change!.ts).toBeLessThanOrEqual(truth.incidentStart + 60_000);
      }
      for (const m of truth.keyEvidence) {
        if (m.type === "metric") {
          const series = store.series(m.service, m.metric);
          expect(series, `${m.service}/${m.metric}`).toBeDefined();
          const shift = detectShift(series!.points);
          if (m.steady) expect(shift, `${m.service}/${m.metric} should stay steady`).toBeNull();
          else expect(shift, `${m.service}/${m.metric} should shift`).not.toBeNull();
        }
        if (m.type === "log") expect(store.logs.some((l) => l.service === m.service && new RegExp(m.pattern, "i").test(l.message))).toBe(true);
      }
      expect(bundle.alert.firedAt).toBeGreaterThan(truth.incidentStart);
      // Red herrings exist: more than one change in the window.
      expect(bundle.changes.length).toBeGreaterThan(2);
    });
  }
});

describe("tools", () => {
  const { bundle, truth } = runScenario("checkout-timeouts", 9);
  const store = new TelemetryStore(bundle);

  it("search_logs groups signatures and returns resolvable refs", () => {
    const out = searchLogs.run({ min_level: "ERROR", service: "payments-svc" }, store);
    expect(out.content.total_matches).toBeGreaterThan(10);
    expect(out.refs.length).toBeGreaterThan(0);
    out.refs.forEach((r) => expect(store.hasRef(r)).toBe(true));
  });

  it("scan_anomalies finds the database surge", () => {
    const out = scanAnomalies.run({ limit: 25 }, store);
    expect(out.refs).toContain("M:payments-db/queries_per_s");
  });

  it("query_metric validates the metric name with a helpful error", () => {
    expect(() => queryMetric.run({ service: "payments-db", metric: "nope" }, store)).toThrow(/Available/);
    const ok = queryMetric.run({ service: "payments-svc", metric: "db_pool_wait_ms" }, store);
    expect(ok.content.sustained_shift).not.toBe("none detected");
  });

  it("traces expose the N+1 query pattern after the deploy", () => {
    const res = searchTraces.run({ endpoint: "checkout", status: "error", start: store.fmt(truth.incidentStart + 120_000) }, store);
    const tree = getTrace.run({ trace_id: res.refs[0] }, store);
    expect(JSON.stringify(tree.content.tree)).toMatch(/fraud_rules|pool/);
  });

  it("change tools list and show the diff", () => {
    const list = listChanges.run({}, store);
    expect(list.refs).toContain(truth.causalChangeId);
    const c = getChange.run({ change_id: truth.causalChangeId!.toLowerCase() }, store);
    expect(JSON.stringify(c.content.diff)).toContain("fraud_rules");
  });

  it("rejects unknown services with suggestions", () => {
    expect(() => searchLogs.run({ service: "payments" }, store)).toThrow(/payments-svc/);
  });
});

describe("guardrails and grading", () => {
  const { bundle, truth } = runScenario("checkout-provider-errors", 4);
  const store = new TelemetryStore(bundle);
  const base: IncidentReport = {
    title: "t",
    severity: "SEV2",
    summary: "s",
    root_cause: { service: "payment-provider", category: "dependency_failure", description: "d", mechanism: ["a"] },
    confidence: 0.8,
    impact: { user_impact: "u", affected_services: ["payments-svc"], started_at: "x", detected_at: "y" },
    timeline: [{ time: "x", event: "e", evidence: ["M:payment-provider/probe_success_rate"] }],
    evidence: [
      { ref: "M:payments-svc/provider_error_rate", why_it_matters: "w" },
      { ref: "L-1", why_it_matters: "fake" },
    ],
    ruled_out: [],
    remediation: { immediate: [], follow_up: [] },
  };

  it("grades a correct external-dependency diagnosis", () => {
    const v = verifyReport(store, base);
    expect(v.invalidRefs).toEqual(["L-1"]);
    const g = gradeReport(base, v, truth, bundle);
    expect(g.correct).toBe(true);
    expect(g.evidenceRecall).toBeCloseTo(2 / 3);
  });

  it("flags blaming the red-herring deploy as incorrect", () => {
    const herring = bundle.changes.find((c) => c.service === "payments-svc" && c.kind === "deploy")!;
    const wrong: IncidentReport = { ...base, root_cause: { ...base.root_cause, service: "payments-svc", category: "code_regression", causal_change: herring.id } };
    const g = gradeReport(wrong, verifyReport(store, wrong), truth, bundle);
    expect(g.correct).toBe(false);
  });

  it("does not mistake a pre-incident blip cited as ruled-out evidence for the first symptom", () => {
    const sc = runScenario("payment-auth-failures", 100);
    const st = new TelemetryStore(sc.bundle);
    const r: IncidentReport = {
      ...base,
      root_cause: { service: "payments-svc", category: "secret_or_credential", causal_change: sc.truth.causalChangeId!, description: "d", mechanism: ["a"] },
      impact: { ...base.impact, affected_services: ["payments-svc", "orders-svc"] },
      // the vacuum blip on payments-db ~24 min earlier, cited only to rule it out
      evidence: [{ ref: "M:payments-db/query_latency_ms", why_it_matters: "ruled out: transient vacuum" }, { ref: "M:payments-svc/provider_error_rate", why_it_matters: "401s" }],
    };
    expect(verifyReport(st, r).causality.status).toBe("ok");
  });

  it("detects a cause-after-effect claim", () => {
    const late = bundle.changes.find((c) => c.ts > bundle.alert.firedAt);
    if (!late) return;
    const r: IncidentReport = { ...base, root_cause: { ...base.root_cause, causal_change: late.id } };
    expect(verifyReport(store, r).causality.status).toBe("violation");
  });
});

describe("ingest", () => {
  it("parses mixed raw log formats", () => {
    const b = bundleFromRawLogs(
      [
        "2026-12-05T14:02:11Z ERROR [payments-svc] TimeoutError: pool exhausted",
        "    at Pool.acquire (pool.js:10)",
        '{"ts":"2026-12-05T14:02:12Z","level":"error","service":"orders-svc","message":"upstream 504"}',
        "2026-12-05 14:03:00 WARN gateway: slow upstream",
      ].join("\n"),
      "Checkout errors",
    );
    expect(b.logs).toHaveLength(3);
    expect(b.logs[0].message).toContain("Pool.acquire");
    expect(b.services.map((s) => s.id)).toEqual(expect.arrayContaining(["payments-svc", "orders-svc", "gateway"]));
  });

  it("round-trips the sample bundle format", () => {
    const { bundle } = runScenario("checkout-provider-errors", 42);
    const b = bundleFromUpload({
      alert: { title: bundle.alert.title, service: bundle.alert.service, fired_at: new Date(bundle.alert.firedAt).toISOString() },
      logs: bundle.logs.slice(0, 50).map((l) => ({ ts: new Date(l.ts).toISOString(), service: l.service, level: l.level, message: l.message })),
      metrics: { start: new Date(bundle.meta.start).toISOString(), series: bundle.metrics.slice(0, 5).map((m) => ({ service: m.service, metric: m.metric, points: m.points })) },
      changes: bundle.changes.map((c) => ({ id: c.id, ts: new Date(c.ts).toISOString(), kind: c.kind, service: c.service, summary: c.summary })),
    });
    const store = new TelemetryStore(b);
    expect(store.hasRef(bundle.changes[0].id)).toBe(true);
    expect(store.hasRef(`M:${bundle.metrics[0].service}/${bundle.metrics[0].metric}`)).toBe(true);
  });
});
