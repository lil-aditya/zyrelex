import { WarRoomApp, type EvalSummary } from "@/components/WarRoomApp";
import { listScenarios } from "@/lib/sim/scenarios";
import results from "../../eval/results.json";

/** Headline numbers for the landing page, taken from the committed eval run (never hand-written). */
function evalSummary(): EvalSummary | null {
  const rows = results.rows ?? [];
  if (!rows.length) return null;
  return {
    runs: rows.length,
    correct: rows.filter((r) => r.grade?.correct).length,
    scenarios: new Set(rows.map((r) => r.scenario)).size,
    seeds: new Set(rows.map((r) => r.seed)).size,
    citationPrecision: results.summary.meanCitationPrecision,
    evidenceRecall: results.summary.meanEvidenceRecall,
    medianDurationS: results.summary.medianDurationS,
    meanLlmCalls: results.summary.meanLlmCalls,
    smart: results.models.smart[0],
    fast: results.models.fast[0],
  };
}

export default function Home() {
  return <WarRoomApp scenarios={listScenarios()} evalSummary={evalSummary()} />;
}
