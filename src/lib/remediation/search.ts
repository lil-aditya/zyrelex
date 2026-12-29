import type { RemediationAction } from "../sim/types";
import { TelemetryStore } from "../telemetry/store";
import { actionKey, normalizeAction } from "./actions";
import { dryRun, type DryRunResult } from "./twin";

/**
 * Closing the loop between the diagnosis and the digital twin.
 *
 *  - twin search: when none of the proposed fixes resolves the incident, code
 *    tests the rest of the action space around the diagnosis (dry runs cost
 *    ~10 ms and no model calls), nearest first.
 *  - fix coherence: if the diagnosis is right, a fix that works should act on
 *    it. When the only fixes that work act somewhere else, the twin is evidence
 *    that the report named a symptom, not the origin.
 */

export interface Diagnosis {
  service: string;
  causalChange?: string;
}

export interface FixCoherence {
  status: "coherent" | "incoherent" | "unresolved";
  detail: string;
}

const lc = (s: string) => s.trim().toLowerCase();

/** The service an action physically changes (a rollback acts on the changed service). */
export function actionService(store: TelemetryStore, a: RemediationAction): string {
  if (a.type === "rollback_change") return store.change(TelemetryStore.normalizeRef(a.target))?.service ?? a.target;
  return lc(a.target);
}

/** Does this action act on the diagnosis: its trigger, or the diagnosed service itself? */
export function actsOnDiagnosis(store: TelemetryStore, d: Diagnosis, a: RemediationAction): boolean {
  if (a.type === "rollback_change" && d.causalChange && TelemetryStore.normalizeRef(a.target) === TelemetryStore.normalizeRef(d.causalChange)) return true;
  return actionService(store, a) === lc(d.service);
}

/**
 * Candidate actions around a diagnosis, nearest first: undo the claimed
 * trigger; act on the diagnosed service (its recent changes, restart, scale,
 * fresh credential); then its direct dependencies (fail over third-party
 * ones, undo recent changes on internal ones). Bounded by the topology, so a
 * wrong diagnosis does not get a free sweep of the whole system.
 */
export function neighborhood(store: TelemetryStore, d: Diagnosis): RemediationAction[] {
  const out: RemediationAction[] = [];
  const firedAt = store.bundle.alert.firedAt;
  const rollbacks = (svc: string): RemediationAction[] =>
    store.changes
      .filter((c) => c.service === svc && c.ts <= firedAt)
      .sort((a, b) => b.ts - a.ts)
      .map((c) => ({ type: "rollback_change", target: c.id }));
  if (d.causalChange && store.change(TelemetryStore.normalizeRef(d.causalChange))) out.push({ type: "rollback_change", target: TelemetryStore.normalizeRef(d.causalChange) });
  const svc = store.services.get(lc(d.service));
  if (svc) {
    if (svc.kind === "external") out.push({ type: "failover_dependency", target: svc.id });
    else
      out.push(
        ...rollbacks(svc.id),
        { type: "restart_service", target: svc.id },
        { type: "scale_service", target: svc.id },
        { type: "rotate_credential", target: svc.id },
      );
    for (const id of svc.dependsOn) {
      const dep = store.services.get(id);
      if (!dep) continue;
      if (dep.kind === "external") out.push({ type: "failover_dependency", target: dep.id });
      else out.push(...rollbacks(dep.id));
    }
  }
  const seen = new Set<string>();
  return out.filter((a) => {
    const k = actionKey(normalizeAction(a));
    return !seen.has(k) && (seen.add(k), true);
  });
}

/** Dry-run the untried actions around the diagnosis. Only meaningful with a twin. */
export function twinSearch(store: TelemetryStore, d: Diagnosis, tried: RemediationAction[], limit = 12): DryRunResult[] {
  const seen = new Set(tried.map((a) => actionKey(normalizeAction(a))));
  return neighborhood(store, d)
    .filter((a) => !seen.has(actionKey(normalizeAction(a))))
    .slice(0, limit)
    .map((a) => dryRun(store, a))
    .filter((r) => r.twin && r.outcome !== "invalid");
}

/**
 * Does what works in the twin agree with the diagnosis? Looks at the best tier
 * that anything reached (resolves, else partial relief): at least one action in
 * that tier must act on the diagnosis. Undefined without a twin.
 */
export function fixCoherence(store: TelemetryStore, d: Diagnosis, results: DryRunResult[]): FixCoherence | undefined {
  const tested = results.filter((r) => r.twin);
  if (!tested.length) return undefined;
  const resolved = tested.filter((r) => r.outcome === "resolved");
  const working = resolved.length ? resolved : tested.filter((r) => r.outcome === "mitigated" || r.outcome === "temporary");
  const verb = resolved.length ? "resolve" : "partly relieve";
  if (!working.length)
    return { status: "unresolved", detail: `None of the ${tested.length} action${tested.length === 1 ? "" : "s"} tested in the twin resolves or even relieves the incident.` };
  const onDiagnosis = working.find((r) => actsOnDiagnosis(store, d, r.action));
  if (onDiagnosis) return { status: "coherent", detail: `${onDiagnosis.label} ${verb}s it in the twin and acts on the diagnosis (${d.service}).` };
  const where = [...new Set(working.map((r) => actionService(store, r.action)))];
  return {
    status: "incoherent",
    detail: `Only ${working.map((r) => r.label).join(" / ")} ${working.length === 1 ? `${verb}s` : verb} it in the twin, and ${working.length === 1 ? "it acts" : "they act"} on ${where.join(", ")}, not on ${d.service}, the diagnosed root cause.`,
  };
}
