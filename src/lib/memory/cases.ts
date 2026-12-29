import type { IncidentReport } from "../agents/schemas";
import type { Verification } from "../orchestrator/events";
import type { DryRunResult } from "../remediation/twin";
import type { TelemetryStore } from "../telemetry/store";
import { fingerprint, similarity, type Fingerprint } from "./fingerprint";

/**
 * Incident memory: every verified investigation becomes a case. New incidents
 * recall the closest cases by telemetry fingerprint. Precedents are priors for
 * the agents to test, never evidence: they cannot be cited, and every claim in
 * the new report still has to resolve against the new telemetry.
 */

export interface IncidentCase {
  id: string;
  createdAt: number;
  /** When the incident happened (alert time). */
  incidentAt: number;
  title: string;
  source: { kind: "scenario" | "upload"; scenarioId?: string; seed?: number };
  fingerprint: Fingerprint;
  diagnosis: { service: string; category: string; triggerKind?: string; summary: string };
  remediation?: { label: string; type: string; outcome: string; recoveredAfterMin?: number | null };
  verification: { citations: string; causality: string };
  runId?: string;
  /** A human's verdict on the diagnosis (on-call review). Rejected cases are never recalled. */
  review?: CaseReview;
}

export interface CaseReview {
  verdict: "confirmed" | "rejected";
  at: number;
}

export interface MemoryMatch {
  id: string;
  title: string;
  incidentAt: number;
  score: number;
  strength: "strong" | "partial";
  diagnosis: IncidentCase["diagnosis"];
  remediation?: IncidentCase["remediation"];
  shared: { anomalies: string[]; signatures: string[] };
  confirmed?: boolean;
}

/** Where cases live (in-memory, Redis, bundled seeds). Injected into the orchestrator. */
export interface MemoryPort {
  list(): Promise<IncidentCase[]>;
  add(c: IncidentCase): Promise<void>;
}

/** Same failure mode across seeds scores 0.75-0.85; different incidents with look-alike symptoms stay below ~0.42. */
export const MIN_SCORE = 0.45;
export const STRONG_SCORE = 0.65;

export function recall(cases: IncidentCase[], fp: Fingerprint, self?: { scenarioId?: string; seed?: number }, limit = 3): MemoryMatch[] {
  return cases
    .filter((c) => c.review?.verdict !== "rejected")
    .filter((c) => !(self?.scenarioId && c.source.scenarioId === self.scenarioId && c.source.seed === self.seed))
    .map((c) => ({ c, sim: similarity(fp, c.fingerprint) }))
    .filter(({ sim }) => sim.score >= MIN_SCORE)
    .sort((x, y) => y.sim.score - x.sim.score)
    .slice(0, limit)
    .map(({ c, sim }) => ({
      id: c.id,
      title: c.title,
      incidentAt: c.incidentAt,
      score: sim.score,
      strength: sim.score >= STRONG_SCORE ? "strong" : "partial",
      diagnosis: c.diagnosis,
      ...(c.remediation ? { remediation: c.remediation } : {}),
      shared: sim.shared,
      ...(c.review?.verdict === "confirmed" ? { confirmed: true } : {}),
    }));
}

export function buildCase(
  store: TelemetryStore,
  runId: string,
  report: IncidentReport,
  verification: Verification,
  remediation: DryRunResult | undefined,
): IncidentCase {
  const a = store.bundle.alert;
  const meta = store.bundle.meta;
  const change = report.root_cause.causal_change ? store.change(report.root_cause.causal_change) : undefined;
  const day = new Date(a.firedAt).toISOString().slice(0, 10).replace(/-/g, "");
  return {
    id: `INC-${day}-${runId.slice(0, 6)}`,
    createdAt: Date.now(),
    incidentAt: a.firedAt,
    title: a.title,
    source: meta.source === "simulator" ? { kind: "scenario", scenarioId: meta.scenarioId, seed: meta.seed } : { kind: "upload" },
    fingerprint: fingerprint(store),
    diagnosis: {
      service: report.root_cause.service,
      category: report.root_cause.category,
      ...(change ? { triggerKind: change.kind } : {}),
      summary: report.summary.slice(0, 400),
    },
    ...(remediation
      ? { remediation: { label: remediation.label, type: remediation.action.type, outcome: remediation.outcome, recoveredAfterMin: remediation.sli?.recoveredAfterMin ?? null } }
      : {}),
    verification: { citations: `${verification.validRefs}/${verification.citedRefs}`, causality: verification.causality.status },
    runId,
  };
}

/** Text block for prompts. */
export function precedentsBlock(matches: MemoryMatch[]): string {
  if (!matches.length) return "";
  return `PRECEDENTS FROM INCIDENT MEMORY (similar past incidents, matched on telemetry fingerprints). They are priors to test, NOT evidence: never cite them, and drop them if this incident's evidence disagrees.
${matches
  .map(
    (m) =>
      `- ${m.id} (${m.strength} match, similarity ${m.score}${m.confirmed ? ", diagnosis confirmed by on-call" : ""}): "${m.title}" -> root cause ${m.diagnosis.service} (${m.diagnosis.category.replace(/_/g, " ")}${m.diagnosis.triggerKind ? `, triggered by a ${m.diagnosis.triggerKind.replace("_", " ")}` : ""}).${m.remediation ? (m.remediation.outcome === "resolved" ? ` Fix that resolved it in the twin: ${m.remediation.label}.` : ` Tried: ${m.remediation.label} -> ${m.remediation.outcome.replace("_", " ")} (it did not resolve the incident).`) : ""} Shared signals: ${[...m.shared.anomalies, ...m.shared.signatures.map((s) => `"${s.split("|")[1]}"`)].slice(0, 5).join(", ") || "few"}.`,
  )
  .join("\n")}`;
}
