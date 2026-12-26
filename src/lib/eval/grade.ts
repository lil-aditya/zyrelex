import type { IncidentReport } from "../agents/schemas";
import type { Verification } from "../orchestrator/events";
import type { GroundTruth, TelemetryBundle } from "../sim/types";
import { TelemetryStore } from "../telemetry/store";

export interface Grade {
  rootCauseService: boolean;
  category: boolean;
  causalChange: boolean;
  /** Fraction of the scenario's key evidence the report cited. */
  evidenceRecall: number;
  citationPrecision: number;
  groundedness: number;
  causality: Verification["causality"]["status"];
  /** All of: right service, acceptable category, right trigger (or correctly none). */
  correct: boolean;
}

/** Score a report against scenario ground truth (deterministic, no LLM judge). */
export function gradeReport(report: IncidentReport, verification: Verification, truth: GroundTruth, bundle: TelemetryBundle): Grade {
  const store = new TelemetryStore(bundle);
  const service = truth.rootCauseServices.includes(report.root_cause.service.trim().toLowerCase());
  const category = truth.acceptableCategories.includes(report.root_cause.category);
  const claimed = report.root_cause.causal_change ? TelemetryStore.normalizeRef(report.root_cause.causal_change) : null;
  const causalChange =
    truth.causalChangeId === null ? claimed === null || !store.change(claimed) : claimed === truth.causalChangeId || Boolean(claimed && truth.acceptableChangeIds?.includes(claimed));

  const cited = new Set(
    [
      ...(claimed ? [claimed] : []),
      ...report.timeline.flatMap((t) => t.evidence),
      ...report.evidence.map((e) => e.ref),
    ].map((r) => TelemetryStore.normalizeRef(r)),
  );
  let hits = 0;
  for (const m of truth.keyEvidence) {
    if (m.type === "change" && cited.has(m.id)) hits++;
    else if (m.type === "metric" && cited.has(`M:${m.service}/${m.metric}`)) hits++;
    else if (m.type === "log") {
      const re = new RegExp(m.pattern, "i");
      if ([...cited].some((r) => r.startsWith("L-") && (() => {
        const l = store.log(r);
        return Boolean(l && l.service === m.service && re.test(l.message));
      })())) hits++;
    }
  }

  return {
    rootCauseService: service,
    category,
    causalChange,
    evidenceRecall: truth.keyEvidence.length ? hits / truth.keyEvidence.length : 1,
    citationPrecision: verification.citedRefs ? verification.validRefs / verification.citedRefs : 0,
    groundedness: verification.groundedness,
    causality: verification.causality.status,
    correct: service && category && causalChange,
  };
}
