import { METRIC_META } from "../sim/topology";
import { LOG_LEVEL_RANK } from "../sim/types";
import { baselineLength, detectShift } from "../telemetry/analysis";
import type { TelemetryStore } from "../telemetry/store";
import { signature } from "../tools/common";

/**
 * A deterministic description of what an incident looked like at alert time,
 * computed from the telemetry (never from model output): which signals had
 * shifted and in which direction, and which warning/error signatures were new
 * compared with the baseline. Two incidents with the same mechanism produce
 * similar fingerprints even when ids, values and timestamps differ.
 */
export interface Fingerprint {
  alert: { service: string; metric?: string };
  /** "service/metric:up|down" -> strength in (0, 1]. */
  anomalies: Record<string, number>;
  /** "service|normalised message" for WARN+ lines absent from the baseline. */
  signatures: string[];
}

export function fingerprint(store: TelemetryStore): Fingerprint {
  const a = store.bundle.alert;
  const alertIdx = Math.max(0, store.minuteIndex(a.firedAt));

  const anomalies: Array<[string, number]> = [];
  for (const s of store.metrics) {
    const shift = detectShift(s.points.slice(0, alertIdx + 3), { baselineEnd: baselineLength(s.points.length), ratio: METRIC_META[s.metric]?.ratio });
    if (shift) anomalies.push([`${s.service}/${s.metric}:${shift.direction}`, Math.min(1, 0.4 + shift.score / 50)]);
  }
  anomalies.sort((x, y) => y[1] - x[1]);

  const baselineEnd = store.start + baselineLength(Math.round((store.end - store.start) / store.stepMs)) * store.stepMs;
  const from = a.firedAt - 45 * 60_000;
  const to = a.firedAt + 2 * 60_000;
  const inBase = new Set<string>();
  const counts = new Map<string, number>();
  for (const l of store.logs) {
    if (LOG_LEVEL_RANK[l.level] < LOG_LEVEL_RANK.WARN) continue;
    const sig = `${l.service}|${signature(l.message).slice(0, 80)}`;
    if (l.ts < baselineEnd) inBase.add(sig);
    else if (l.ts >= from && l.ts <= to) counts.set(sig, (counts.get(sig) ?? 0) + 1);
  }
  const signatures = [...counts.entries()]
    .filter(([sig, n]) => n >= 2 && !inBase.has(sig))
    .sort((x, y) => y[1] - x[1])
    .slice(0, 15)
    .map(([sig]) => sig);

  return { alert: { service: a.service, ...(a.metric ? { metric: a.metric } : {}) }, anomalies: Object.fromEntries(anomalies.slice(0, 24)), signatures };
}

export interface Similarity {
  score: number;
  shared: { anomalies: string[]; signatures: string[] };
}

/** Weighted mix of alert match, weighted Jaccard over shifted signals and Jaccard over new log signatures. */
export function similarity(a: Fingerprint, b: Fingerprint): Similarity {
  const alert = a.alert.service === b.alert.service ? (a.alert.metric && a.alert.metric === b.alert.metric ? 1 : 0.5) : 0;

  const keys = new Set([...Object.keys(a.anomalies), ...Object.keys(b.anomalies)]);
  let num = 0;
  let den = 0;
  const sharedAnoms: Array<[string, number]> = [];
  for (const k of keys) {
    const x = a.anomalies[k] ?? 0;
    const y = b.anomalies[k] ?? 0;
    num += Math.min(x, y);
    den += Math.max(x, y);
    if (x > 0 && y > 0) sharedAnoms.push([k, Math.min(x, y)]);
  }
  const anom = den ? num / den : 0;

  const sb = new Set(b.signatures);
  const sharedSigs = a.signatures.filter((s) => sb.has(s));
  const union = new Set([...a.signatures, ...b.signatures]).size;
  const sig = union ? sharedSigs.length / union : 0;

  return {
    score: Math.round((0.15 * alert + 0.5 * anom + 0.35 * sig) * 100) / 100,
    shared: {
      anomalies: sharedAnoms
        .sort((x, y) => y[1] - x[1])
        .slice(0, 5)
        .map(([k]) => k),
      signatures: sharedSigs.slice(0, 3),
    },
  };
}
