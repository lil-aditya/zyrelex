import { simulate } from "../sim/engine";
import { getScenario } from "../sim/scenarios";
import { METRIC_META } from "../sim/topology";
import type { MetricSeries, RemediationAction } from "../sim/types";
import type { TelemetryStore } from "../telemetry/store";
import { actionKey, describeAction, validateAction } from "./actions";
import { abnormalSeries, classify, measureSli, type Outcome, type SliMeasurement } from "./measure";
import { evaluatePolicy, type PolicyResult } from "./policy";

/**
 * Digital-twin dry runs. For simulated incidents, the scenario is re-simulated
 * from the same seed with the action applied a few minutes after the alert, and
 * the result is measured against the run where nothing was done. The model never
 * judges whether a fix worked: the twin's telemetry does.
 */

export interface DryRunResult {
  action: RemediationAction;
  label: string;
  /** False when there is no twin (uploaded telemetry). */
  twin: boolean;
  outcome: Outcome | "unavailable" | "invalid";
  detail: string;
  /** What the action physically did in the simulated world, if it had any effect. */
  note?: string;
  sli?: SliMeasurement;
  abnormal?: { before: number; after: number; total: number };
  policy: PolicyResult;
  appliedAt?: number;
}

const cache = new Map<string, { metrics: MetricSeries[]; fixMinute: number; appliedAt: number; note: string | null }>();

function twinMetrics(scenarioId: string, seed: number, action: RemediationAction) {
  const key = `${scenarioId}:${seed}:${actionKey(action)}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const def = getScenario(scenarioId);
  if (!def) throw new Error(`Unknown scenario ${scenarioId}`);
  const sim = simulate(def, seed, { intervention: { action }, metricsOnly: true });
  const out = { metrics: sim.bundle.metrics, fixMinute: sim.twin!.fixMinute, appliedAt: sim.twin!.appliedAt, note: sim.twin!.matched?.note ?? null };
  if (cache.size > 200) cache.delete(cache.keys().next().value as string);
  cache.set(key, out);
  return out;
}

const fmtVal = (v: number, ratio: boolean, unit: string, decimals: number) =>
  ratio ? `${(v * 100).toFixed(v < 0.01 ? 2 : 1)}%` : `${v >= 100 ? Math.round(v) : v.toFixed(Math.min(2, decimals))} ${unit}`;

function describe(outcome: Outcome, m: SliMeasurement, decimals: number): string {
  const f = (v: number) => fmtVal(v, m.ratio, m.unit, decimals);
  const metric = m.ref.slice(2);
  switch (outcome) {
    case "resolved":
      return `${metric} back inside its normal band ${m.recoveredAfterMin} min after the action and stayed there (${f(m.before)} → ${f(m.after)}).`;
    case "temporary":
      return `${metric} recovered after ${m.recoveredAfterMin} min but the problem came back ${m.regressedAfterMin} min after the action.`;
    case "mitigated":
      return `${metric} improved (${Math.round(m.reduction * 100)}% of the excess removed, ${f(m.before)} → ${f(m.after)}) but did not return to normal.`;
    case "worse":
      return `${metric} got worse than doing nothing (${f(m.noAction)} → ${f(m.after)}).`;
    default:
      return `No measurable effect: ${metric} is ${f(m.after)} at the end of the window, the same as doing nothing (${f(m.noAction)}).`;
  }
}

/**
 * Validate, police and (when a twin exists) simulate one action.
 * With `strict`, invalid actions throw (so a tool call reports the error to the model).
 */
export function dryRun(store: TelemetryStore, raw: RemediationAction, opts: { strict?: boolean } = {}): DryRunResult {
  let action: RemediationAction;
  try {
    action = validateAction(store, raw);
  } catch (e) {
    if (opts.strict) throw e;
    return {
      action: raw,
      label: `${raw.type} ${raw.target}`,
      twin: false,
      outcome: "invalid",
      detail: e instanceof Error ? e.message : String(e),
      policy: { decision: "deny", approver: "nobody", reasons: ["Invalid action"], blastRadius: [] },
    };
  }
  const label = describeAction(store, action);
  const policy = evaluatePolicy(store, action);
  const meta = store.bundle.meta;
  const alert = store.bundle.alert;
  if (meta.source !== "simulator" || !meta.scenarioId || meta.seed === undefined || !getScenario(meta.scenarioId) || !alert.metric) {
    return { action, label, twin: false, outcome: "unavailable", detail: "No digital twin for uploaded telemetry: this action can only be verified after it is applied.", policy };
  }

  const twin = twinMetrics(meta.scenarioId, meta.seed, action);
  const cfBy = new Map(twin.metrics.map((s) => [`${s.service}/${s.metric}`, s.points]));
  const sliSeries = store.series(alert.service, alert.metric);
  if (!sliSeries) return { action, label, twin: false, outcome: "unavailable", detail: `Alert metric ${alert.service}/${alert.metric} not found.`, policy };
  const mm = METRIC_META[alert.metric];
  const sli = measureSli(`M:${alert.service}/${alert.metric}`, sliSeries.unit, Boolean(mm?.ratio), sliSeries.points, cfBy.get(`${alert.service}/${alert.metric}`) ?? sliSeries.points, twin.fixMinute);
  const outcome = classify(sli);
  const series = store.metrics.filter((s) => cfBy.has(`${s.service}/${s.metric}`));
  const abnormal = abnormalSeries(
    series.map((s) => ({ points: s.points, ratio: Boolean(METRIC_META[s.metric]?.ratio) })),
    series.map((s) => cfBy.get(`${s.service}/${s.metric}`)!),
    sli.fixIndex,
  );
  return {
    action,
    label,
    twin: true,
    outcome,
    detail: describe(outcome, sli, mm?.decimals ?? 2),
    ...(twin.note ? { note: twin.note } : {}),
    sli,
    abnormal,
    policy,
    appliedAt: twin.appliedAt,
  };
}

/** Compact form for the model (no point arrays). */
export function dryRunForModel(r: DryRunResult): Record<string, unknown> {
  return {
    action: r.label,
    outcome: r.outcome,
    detail: r.detail,
    ...(r.sli
      ? {
          sli: r.sli.ref,
          before: Number(r.sli.before.toFixed(4)),
          after: Number(r.sli.after.toFixed(4)),
          if_nothing_is_done: Number(r.sli.noAction.toFixed(4)),
          recovered_after_min: r.sli.recoveredAfterMin,
          regressed_after_min: r.sli.regressedAfterMin,
        }
      : {}),
    ...(r.abnormal ? { abnormal_series: `${r.abnormal.before} before → ${r.abnormal.after} after (of ${r.abnormal.total})` } : {}),
    policy: { decision: r.policy.decision, approver: r.policy.approver, reasons: r.policy.reasons, blast_radius: r.policy.blastRadius },
  };
}
