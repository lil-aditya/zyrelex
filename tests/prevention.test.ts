import { describe, expect, it } from "vitest";
import { detectionScope, firstFire, proposeDetection } from "../src/lib/remediation/prevention";
import { BASELINE_MINUTES } from "../src/lib/sim/engine";
import { SCENARIOS, runScenario } from "../src/lib/sim/scenarios";
import { bundleFromRawLogs } from "../src/lib/telemetry/ingest";
import { TelemetryStore } from "../src/lib/telemetry/store";

const storeFor = (id: string, seed: number) => {
  const sim = runScenario(id, seed);
  return { store: new TelemetryStore(sim.bundle), truth: sim.truth };
};

describe("prevention: detection rules backtested in the twin", () => {
  it("pages only once the condition has held for the whole duration", () => {
    expect(firstFire([1, 5, 1, 5, 5, 5], { op: ">", threshold: 4, forMinutes: 2 })).toBe(4);
    expect(firstFire([9, 9, 2, 9], { op: "<", threshold: 3, forMinutes: 1 })).toBe(2);
    expect(firstFire([1, 2, 3], { op: ">", threshold: 3, forMinutes: 1 })).toBeNull();
  });

  it("searches the dependency path from the alerting service down to the diagnosis, nearest first", () => {
    const { store, truth } = storeFor("orders-db-disk-full", 3);
    const scope = detectionScope(store.bundle.services, store.bundle.alert.service, { service: truth.rootCauseServices[0] });
    expect(scope[0]).toBe("orders-db");
    expect(scope).toContain(store.bundle.alert.service);
  });

  it("finds the early warning a filling disk gives, and it holds out of sample", () => {
    const { store } = storeFor("orders-db-disk-full", 3);
    const p = proposeDetection(store, { service: "orders-db" });
    expect(p?.rule).toMatchObject({ service: "orders-db", metric: "disk_used_pct", op: ">" });
    expect(p?.verdict).toBe("early_warning");
    expect(p!.incident.leadMinutes).toBeGreaterThanOrEqual(10);
    expect(p!.recurrences.caughtEarly).toBe(p!.recurrences.tested);
    expect(p!.recurrences.medianLeadMinutes).toBeGreaterThanOrEqual(10);
    expect(p!.healthy.falsePages).toBe(0);
  });

  it("depends on the diagnosis: watching only the alerting service loses the warning", () => {
    const { store } = storeFor("orders-db-disk-full", 3);
    const right = proposeDetection(store, { service: "orders-db" })!;
    const symptom = proposeDetection(store, { service: store.bundle.alert.service })!;
    expect(symptom.rule.service).not.toBe("orders-db");
    expect(symptom.incident.leadMinutes).toBeLessThan(right.incident.leadMinutes - 10);
  });

  it("never pages on held-out normal traffic or in the baseline, for every scenario", () => {
    for (const s of SCENARIOS) {
      for (const seed of [3, 7]) {
        const { store, truth } = storeFor(s.id, seed);
        const p = proposeDetection(store, { service: truth.rootCauseServices[0] });
        expect(p, `${s.id} ${seed}`).not.toBeNull();
        expect(p!.healthy.falsePages, `${s.id} ${seed}`).toBe(0);
        expect(store.minuteIndex(p!.incident.firesAt), `${s.id} ${seed}`).toBeGreaterThanOrEqual(BASELINE_MINUTES);
        expect(p!.recurrences.caught, `${s.id} ${seed}`).toBe(p!.recurrences.tested);
      }
    }
  });

  it("is not offered for uploaded telemetry (no twin to backtest against)", () => {
    const upload = new TelemetryStore(bundleFromRawLogs("2026-12-05T14:02:11Z ERROR [api] boom\n2026-12-05T14:03:11Z ERROR [api] boom", "API errors"));
    expect(proposeDetection(upload, { service: "api" })).toBeNull();
  });
});
