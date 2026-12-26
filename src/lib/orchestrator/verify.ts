import type { Finding, HypothesisBoard, IncidentReport } from "../agents/schemas";
import { dryRun } from "../remediation/twin";
import { METRIC_META } from "../sim/topology";
import { baselineLength, detectShift } from "../telemetry/analysis";
import { TelemetryStore, type EvidenceItem } from "../telemetry/store";
import type { Verification } from "./events";

/**
 * Deterministic guardrails applied to LLM output — no model in the loop:
 *  1. citation check: every cited ref must resolve in the telemetry store
 *  2. groundedness: share of report claims backed by ≥1 valid ref
 *  3. causality: a claimed triggering change must precede the symptom onset
 */

export function splitRefs(store: TelemetryStore, refs: string[]): { verified: string[]; unverified: string[] } {
  const verified: string[] = [];
  const unverified: string[] = [];
  for (const r of refs) {
    const n = TelemetryStore.normalizeRef(r);
    (store.hasRef(n) ? verified : unverified).push(n);
  }
  return { verified: [...new Set(verified)], unverified: [...new Set(unverified)] };
}

export function annotateFindings(store: TelemetryStore, findings: Finding[]) {
  return findings.map((f) => ({ ...f, ...splitRefs(store, f.evidence) }));
}

function onsetOf(store: TelemetryStore, ref: string): { ts: number; ref: string } | null {
  if (!ref.startsWith("M:")) return null;
  const [svc, metric] = ref.slice(2).split("/");
  const s = store.series(svc, metric);
  if (!s) return null;
  const shift = detectShift(s.points, { baselineEnd: baselineLength(s.points.length), ratio: METRIC_META[metric]?.ratio });
  return shift ? { ts: store.start + shift.onsetIndex * store.stepMs, ref } : null;
}

/**
 * When did the symptom being explained begin? The alerting metric's own
 * sustained shift is authoritative. Only when it has none (e.g. bursty
 * errors) do we fall back to the earliest shift among the given metric refs —
 * callers pass refs on the root-cause / affected services, so an unrelated
 * blip cited only to rule it out cannot masquerade as the first symptom.
 */
export function symptomOnset(store: TelemetryStore, fallbackRefs: string[]): { ts: number; ref: string } | null {
  const a = store.bundle.alert;
  const own = a.metric ? onsetOf(store, `M:${a.service}/${a.metric}`) : null;
  if (own) return own;
  let best: { ts: number; ref: string } | null = null;
  for (const ref of fallbackRefs) {
    const o = onsetOf(store, ref);
    if (o && (!best || o.ts < best.ts)) best = o;
  }
  return best;
}

export function verifyReport(store: TelemetryStore, report: IncidentReport): Verification {
  const cited = [
    ...(report.root_cause.causal_change ? [report.root_cause.causal_change] : []),
    ...report.timeline.flatMap((t) => t.evidence),
    ...report.evidence.map((e) => e.ref),
  ];
  const { verified, unverified } = splitRefs(store, cited);

  const claims = [...report.timeline.map((t) => t.evidence), ...report.evidence.map((e) => [e.ref])];
  const grounded = claims.filter((refs) => refs.some((r) => store.hasRef(r))).length;

  let causality: Verification["causality"] = { status: "n/a", detail: "No triggering change claimed." };
  if (report.root_cause.causal_change) {
    const change = store.change(TelemetryStore.normalizeRef(report.root_cause.causal_change));
    if (!change) {
      causality = { status: "violation", detail: `Claimed trigger ${report.root_cause.causal_change} does not exist in the change log.` };
    } else {
      const relevant = new Set([report.root_cause.service, ...report.impact.affected_services].map((s) => s.trim().toLowerCase()));
      const onset = symptomOnset(store, verified.filter((r) => r.startsWith("M:") && relevant.has(r.slice(2).split("/")[0])));
      if (!onset) causality = { status: "n/a", detail: `No sustained metric shift found to compare with ${change.id}.` };
      else {
        const lagMin = Math.round((onset.ts - change.ts) / 60_000);
        causality =
          change.ts <= onset.ts + 60_000
            ? { status: "ok", detail: `${change.id} (${store.fmt(change.ts)}) precedes first anomaly ${onset.ref} (${store.fmt(onset.ts)}) by ${lagMin} min.` }
            : { status: "violation", detail: `${change.id} (${store.fmt(change.ts)}) happened AFTER the first anomaly ${onset.ref} (${store.fmt(onset.ts)}).` };
      }
    }
  }

  return {
    citedRefs: new Set(cited.map((r) => TelemetryStore.normalizeRef(r))).size,
    validRefs: verified.length,
    invalidRefs: unverified,
    groundedness: claims.length ? Math.round((grounded / claims.length) * 100) / 100 : 0,
    causality,
    rootCauseServiceKnown: store.services.has(report.root_cause.service),
    ...(counterfactualCheck(store, report) ?? {}),
  };
}

/**
 * Interventional check (digital twin only): if the claimed trigger really
 * caused the incident, reverting it should change the outcome. Shown next to
 * the other checks; it never edits the report or feeds the grade.
 */
function counterfactualCheck(store: TelemetryStore, report: IncidentReport): Pick<Verification, "counterfactual"> | null {
  const claimed = report.root_cause.causal_change ? TelemetryStore.normalizeRef(report.root_cause.causal_change) : null;
  if (!claimed || !store.change(claimed)) return null;
  const r = dryRun(store, { type: "rollback_change", target: claimed });
  if (!r.twin) return null;
  if (r.outcome === "resolved" || r.outcome === "temporary" || r.outcome === "mitigated")
    return { counterfactual: { status: "consistent", detail: `Reverting ${claimed} in the twin ${r.outcome === "resolved" ? "resolves" : "reduces"} the incident, as a real trigger should.` } };
  return { counterfactual: { status: "inconsistent", detail: `Reverting ${claimed} in the twin changes nothing, so it is unlikely to be the trigger.` } };
}

/** Resolve every valid ref the UI may need to show (report + board). */
export function evidenceIndex(store: TelemetryStore, report: IncidentReport, board?: HypothesisBoard): Record<string, EvidenceItem> {
  const refs = new Set<string>();
  const add = (r: string | undefined) => r && refs.add(TelemetryStore.normalizeRef(r));
  add(report.root_cause.causal_change);
  report.timeline.forEach((t) => t.evidence.forEach(add));
  report.evidence.forEach((e) => add(e.ref));
  board?.hypotheses.forEach((h) => {
    add(h.causal_change);
    h.supporting_evidence.forEach(add);
    h.contradicting_evidence.forEach(add);
  });
  const out: Record<string, EvidenceItem> = {};
  for (const r of [...refs].slice(0, 40)) {
    const item = store.resolveRef(r);
    if (item) {
      // Keep trace payloads small for the wire.
      out[r] = item.kind === "trace" ? { ...item, spans: item.spans.slice(0, 60) } : item;
    }
  }
  return out;
}
