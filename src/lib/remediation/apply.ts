import { simulate, TWIN_DELAY_MINUTES } from "../sim/engine";
import { getScenario, runScenario } from "../sim/scenarios";
import { METRIC_META } from "../sim/topology";
import type { RemediationAction } from "../sim/types";
import { TelemetryStore } from "../telemetry/store";
import { bandOf } from "./measure";
import { dryRun, type DryRunResult } from "./twin";

export type CurrentStatus = "healthy" | "degraded" | "critical";

export interface ServiceNow {
  id: string;
  status: CurrentStatus;
  /** Metrics still outside their normal band at the end of the window. */
  abnormal: string[];
}

export interface ApplyResult {
  result: DryRunResult;
  /** Per-service health at the end of the window, before (nothing done) and after the action. */
  before: ServiceNow[];
  after: ServiceNow[];
  appliedAt: number;
  /** Alert -> action -> recovered, in minutes. */
  timeline: { alertAt: number; appliedAt: number; recoveredAt: number | null; minutesAfterAlert: number | null };
}

/** Health "now" (end of window): is each metric's recent level back inside its baseline band? */
export function healthNow(metrics: Array<{ service: string; metric: string; points: number[] }>, serviceIds: string[]): ServiceNow[] {
  return serviceIds.map((id) => {
    const abnormal: string[] = [];
    let worst = 0;
    for (const s of metrics.filter((m) => m.service === id)) {
      const ratio = Boolean(METRIC_META[s.metric]?.ratio);
      const { med, scale, lo, hi } = bandOf(s.points, ratio);
      const tail = s.points.slice(-3);
      const v = tail.reduce((a, b) => a + b, 0) / tail.length;
      if (v >= lo && v <= hi) continue;
      abnormal.push(s.metric);
      worst = Math.max(worst, Math.abs(v - med) / scale > 25 ? 2 : 1);
    }
    return { id, status: worst === 2 ? "critical" : worst === 1 ? "degraded" : "healthy", abnormal };
  });
}

/**
 * "Approve & apply" for a simulated incident: run the action in the twin and
 * report how the platform looks afterwards. Nothing real is executed.
 */
export function applyInTwin(scenarioId: string, seed: number, action: RemediationAction): ApplyResult {
  const def = getScenario(scenarioId);
  if (!def) throw new Error(`Unknown scenario ${scenarioId}`);
  const original = runScenario(scenarioId, seed).bundle;
  const store = new TelemetryStore(original);
  const result = dryRun(store, action, { strict: true });
  const twin = simulate(def, seed, { intervention: { action: result.action }, metricsOnly: true });
  const ids = original.services.map((s) => s.id);
  const recoveredMin = result.sli?.recoveredAfterMin;
  const appliedAt = twin.twin!.appliedAt;
  const recoveredAt = recoveredMin !== null && recoveredMin !== undefined && result.outcome !== "no_effect" && result.outcome !== "worse" ? appliedAt + recoveredMin * 60_000 : null;
  return {
    result,
    before: healthNow(original.metrics, ids),
    after: healthNow(twin.bundle.metrics, ids),
    appliedAt,
    timeline: {
      alertAt: original.alert.firedAt,
      appliedAt,
      recoveredAt,
      minutesAfterAlert: recoveredAt ? Math.round((recoveredAt - original.alert.firedAt) / 60_000) : null,
    },
  };
}

export { TWIN_DELAY_MINUTES };
