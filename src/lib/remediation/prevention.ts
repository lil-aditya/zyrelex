import { BASELINE_MINUTES, healthyMetrics, simulate } from "../sim/engine";
import { getScenario } from "../sim/scenarios";
import { METRIC_META } from "../sim/topology";
import type { ServiceDef } from "../sim/types";
import type { TelemetryStore } from "../telemetry/store";
import type { Diagnosis } from "./search";

/**
 * Prevention: the postmortem's "add an alert" action item, written and
 * backtested by code.
 *
 * Code searches threshold rules on the metrics along the diagnosed path (from
 * the alerting service down to the blamed one), keeps the ones that stay quiet
 * on normal traffic, and picks the one that would have paged earliest in this
 * incident. The pick is then tested on data it was never chosen on: fresh
 * recurrences of the same failure (other seeds of the twin) and other windows
 * of normal traffic. No model call; a wrong diagnosis watches the wrong
 * service and finds no earlier signal.
 */

export interface DetectionRule {
  service: string;
  metric: string;
  op: ">" | "<";
  threshold: number;
  forMinutes: number;
  unit: string;
  text: string;
}

export interface PreventionView {
  rule: DetectionRule;
  /** The incident the rule was chosen on. Lead = minutes before the existing page. */
  incident: { firesAt: number; alertAt: number; leadMinutes: number };
  /** Held out: the same failure on other seeds of the twin. */
  recurrences: { tested: number; caught: number; caughtEarly: number; earlyWarnings: number; medianLeadMinutes: number | null };
  /** Held out: windows of normal traffic not used to choose the rule. */
  healthy: { windows: number; hours: number; falsePages: number };
  calibration: { windows: number };
  /** Rules that passed calibration and fired in this incident. */
  considered: number;
  /** Services searched, nearest to the diagnosis first. */
  scope: string[];
  /**
   * early_warning: pages at least EARLY_WARNING_MINUTES before the existing alert.
   * sooner: a tighter page, but the metrics moved about when the alert did.
   * none: nothing on the diagnosed path beats the existing alert.
   */
  verdict: "early_warning" | "sooner" | "none";
  /** The incident's series for the rule's metric (for the chart). */
  series: { points: number[]; start: number; stepMs: number };
  alternatives: Array<{ text: string; leadMinutes: number }>;
}

const CALIBRATION = Array.from({ length: 12 }, (_, i) => `cal-${i}`);
const HEALTHY_TEST = Array.from({ length: 24 }, (_, i) => `test-${i}`);
const RECURRENCE_SEEDS = [9001, 9002, 9003, 9004, 9005];
const MARGINS = [0.02, 0.05, 0.1, 0.2, 0.35, 0.5, 1];
const DURATIONS = [1, 2, 3, 5];
/** Rules within this many minutes of the earliest are "as early"; among them the most robust wins. */
const SLACK_MINUTES = 1;
/** A page must be a state, not a blip: the condition holds this share of the minutes from the page to the alert. */
const SUSTAIN = 0.8;
/** A lead this long is an early warning someone can act on before customers notice. */
export const EARLY_WARNING_MINUTES = 10;

const windows = new Map<string, Map<string, number[]>>();
function healthyWindow(label: string): Map<string, number[]> {
  let w = windows.get(label);
  if (!w) {
    w = new Map(healthyMetrics(label).map((m) => [`${m.service}/${m.metric}`, m.points]));
    windows.set(label, w);
  }
  return w;
}

/** Index of the minute at which the rule pages (condition held for `forMinutes`), or null. */
export function firstFire(points: number[], rule: Pick<DetectionRule, "op" | "threshold" | "forMinutes">): number | null {
  let run = 0;
  for (let i = 0; i < points.length; i++) {
    const hit = rule.op === ">" ? points[i] > rule.threshold : points[i] < rule.threshold;
    run = hit ? run + 1 : 0;
    if (run >= rule.forMinutes) return i;
  }
  return null;
}

/** Share of minutes in [from, to] where the rule's condition holds. */
function heldShare(points: number[], rule: Pick<DetectionRule, "op" | "threshold">, from: number, to: number): number {
  let n = 0;
  let held = 0;
  for (let i = Math.max(0, from); i <= Math.min(points.length - 1, to); i++) {
    n++;
    if (rule.op === ">" ? points[i] > rule.threshold : points[i] < rule.threshold) held++;
  }
  return n ? held / n : 0;
}

/** Services on a dependency path from the alerting service to the diagnosed one, nearest to the diagnosis first. */
export function detectionScope(services: ServiceDef[], alertService: string, dx: Diagnosis): string[] {
  const byId = new Map(services.map((s) => [s.id, s]));
  const d = dx.service.trim().toLowerCase();
  const dist = (from: string, to: string): number | null => {
    const seen = new Map([[from, 0]]);
    const queue = [from];
    while (queue.length) {
      const cur = queue.shift()!;
      if (cur === to) return seen.get(cur)!;
      for (const next of byId.get(cur)?.dependsOn ?? []) {
        if (!seen.has(next)) {
          seen.set(next, seen.get(cur)! + 1);
          queue.push(next);
        }
      }
    }
    return null;
  };
  if (!byId.has(d)) return byId.has(alertService) ? [alertService] : [];
  const onPath = services
    .map((s) => ({ id: s.id, up: dist(alertService, s.id), down: dist(s.id, d) }))
    .filter((s) => s.up !== null && s.down !== null)
    .sort((a, b) => a.down! - b.down!)
    .map((s) => s.id);
  if (!onPath.length) return [...new Set([d, alertService])].filter((s) => byId.has(s));
  return onPath;
}

function nice(v: number, up: boolean): number {
  if (v === 0) return 0;
  const p = 10 ** (Math.floor(Math.log10(Math.abs(v))) - 1);
  return Number(((up ? Math.ceil(v / p) : Math.floor(v / p)) * p).toPrecision(12));
}

export function formatThreshold(metric: string, v: number): string {
  const meta = METRIC_META[metric];
  if (meta?.ratio) return `${Number((v * 100).toPrecision(3))}%`;
  if (meta?.unit === "%") return `${v}%`;
  return `${v} ${meta?.unit ?? ""}`.trim();
}

function ruleText(r: Omit<DetectionRule, "text" | "unit">): string {
  return `${r.service} ${r.metric} ${r.op} ${formatThreshold(r.metric, r.threshold)} for ${r.forMinutes} min`;
}

interface Candidate {
  rule: DetectionRule;
  fire: number;
  lead: number;
  /** Gap between threshold and the edge of normal, in units of the normal range (capped). */
  robustness: number;
  scopeIndex: number;
}

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

const cache = new Map<string, PreventionView | null>();

/**
 * Write and backtest a detection rule for this incident. Simulator incidents
 * only: the held-out recurrences and normal windows come from the twin.
 */
export function proposeDetection(store: TelemetryStore, dx: Diagnosis): PreventionView | null {
  const meta = store.bundle.meta;
  const def = meta.source === "simulator" && meta.scenarioId ? getScenario(meta.scenarioId) : undefined;
  if (!def || meta.seed === undefined) return null;
  const key = `${def.id}:${meta.seed}:${dx.service.trim().toLowerCase()}`;
  if (cache.has(key)) return cache.get(key)!;

  const alertMin = store.minuteIndex(store.bundle.alert.firedAt);
  const scope = detectionScope(store.bundle.services, store.bundle.alert.service, dx);
  const cal = CALIBRATION.map(healthyWindow);
  const candidates: Candidate[] = [];
  const seen = new Set<string>();

  scope.forEach((service, scopeIndex) => {
    for (const metric of store.services.get(service)?.metrics ?? []) {
      const points = store.series(service, metric)?.points;
      if (!points || !METRIC_META[metric]) continue;
      const k = `${service}/${metric}`;
      const calSeries = cal.map((w) => w.get(k)).filter((p): p is number[] => Boolean(p));
      const baseline = points.slice(0, BASELINE_MINUTES);
      const normal = [...calSeries.flat(), ...baseline];
      const hi = Math.max(...normal);
      const lo = Math.min(...normal);
      const range = Math.max(hi - lo, Math.abs(hi) * 0.01, 1e-9);
      const near = points.slice(BASELINE_MINUTES, alertMin + 6);
      const ops: Array<">" | "<"> = [];
      if (Math.max(...near) > hi) ops.push(">");
      if (Math.min(...near) < lo) ops.push("<");
      for (const op of ops) {
        for (const m of MARGINS) {
          let threshold = op === ">" ? nice(hi * (1 + m), true) : nice(lo * (1 - m), false);
          // Whole-number metrics: "> 4.1 pods" pages exactly when "> 4 pods" does.
          if (METRIC_META[metric].integer) threshold = op === ">" ? Math.floor(threshold) : Math.ceil(threshold);
          if (op === "<" && threshold <= 0) continue;
          for (const forMinutes of DURATIONS) {
            const id = `${k}${op}${threshold}/${forMinutes}`;
            if (seen.has(id)) continue;
            seen.add(id);
            const r = { service, metric, op, threshold, forMinutes };
            if (firstFire(baseline, r) !== null || calSeries.some((p) => firstFire(p, r) !== null)) continue;
            const fire = firstFire(points, r);
            if (fire === null) continue;
            if (heldShare(points, r, fire, Math.max(alertMin + 5, fire + 5)) < SUSTAIN) continue;
            const gap = op === ">" ? threshold - hi : lo - threshold;
            candidates.push({
              rule: { ...r, unit: METRIC_META[metric].unit, text: ruleText(r) },
              fire,
              lead: alertMin - fire,
              robustness: Math.min(2, Math.max(0, gap / range)),
              scopeIndex,
            });
          }
        }
      }
    }
  });

  if (!candidates.length) {
    cache.set(key, null);
    return null;
  }
  const bestLead = Math.max(...candidates.map((c) => c.lead));
  const pool = candidates.filter((c) => c.lead >= bestLead - SLACK_MINUTES);
  pool.sort(
    (a, b) =>
      b.robustness - a.robustness ||
      b.rule.forMinutes - a.rule.forMinutes ||
      a.scopeIndex - b.scopeIndex ||
      b.lead - a.lead,
  );
  const pick = pool[0];
  const { rule } = pick;

  // Held out: fresh recurrences of the same failure.
  const leads: number[] = [];
  let tested = 0;
  let caught = 0;
  for (const seed of RECURRENCE_SEEDS) {
    if (seed === meta.seed) continue;
    tested++;
    const sim = simulate(def, seed, { metricsOnly: true });
    const series = sim.bundle.metrics.find((m) => m.service === rule.service && m.metric === rule.metric);
    const fire = series ? firstFire(series.points, rule) : null;
    if (fire === null) continue;
    caught++;
    leads.push(Math.round((sim.bundle.alert.firedAt - sim.bundle.meta.start) / sim.bundle.meta.stepMs) - fire);
  }

  // Held out: normal traffic.
  const k = `${rule.service}/${rule.metric}`;
  const falsePages = HEALTHY_TEST.filter((l) => {
    const p = healthyWindow(l).get(k);
    return p ? firstFire(p, rule) !== null : false;
  }).length;

  const others = new Map<string, Candidate>();
  for (const c of [...candidates].sort((a, b) => b.lead - a.lead || b.robustness - a.robustness)) {
    const m = `${c.rule.service}/${c.rule.metric}`;
    if (m !== k && !others.has(m)) others.set(m, c);
  }

  const view: PreventionView = {
    rule,
    incident: { firesAt: store.start + pick.fire * store.stepMs, alertAt: store.bundle.alert.firedAt, leadMinutes: pick.lead },
    recurrences: { tested, caught, caughtEarly: leads.filter((l) => l >= 1).length, earlyWarnings: leads.filter((l) => l >= EARLY_WARNING_MINUTES).length, medianLeadMinutes: median(leads) },
    healthy: { windows: HEALTHY_TEST.length, hours: (HEALTHY_TEST.length * (store.end - store.start)) / 3_600_000, falsePages },
    calibration: { windows: CALIBRATION.length },
    considered: candidates.length,
    scope,
    verdict: pick.lead >= EARLY_WARNING_MINUTES ? "early_warning" : pick.lead >= 1 ? "sooner" : "none",
    series: { points: store.series(rule.service, rule.metric)!.points, start: store.start, stepMs: store.stepMs },
    alternatives: [...others.values()].slice(0, 2).map((c) => ({ text: c.rule.text, leadMinutes: c.lead })),
  };
  if (cache.size > 100) cache.delete(cache.keys().next().value as string);
  cache.set(key, view);
  return view;
}
