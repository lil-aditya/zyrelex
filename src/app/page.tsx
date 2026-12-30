import { WarRoomApp, type EvalSummary } from "@/components/WarRoomApp";
import { ablationSummaries } from "@/lib/eval/summaries";
import { listScenarios } from "@/lib/sim/scenarios";
import prevention from "../../eval/prevention/results.json";
import results from "../../eval/results.json";

/** Headline numbers for the landing page, taken from the committed eval run (never hand-written). */
function evalSummary(): EvalSummary | null {
  const rows = results.rows ?? [];
  if (!rows.length) return null;
  const summary = results.summary as Record<string, unknown>;
  return {
    runs: rows.length,
    correct: rows.filter((r) => r.grade?.correct).length,
    scenarios: new Set(rows.map((r) => r.scenario)).size,
    seeds: new Set(rows.map((r) => r.seed)).size,
    citationPrecision: String(summary.meanCitationPrecision),
    evidenceRecall: String(summary.meanEvidenceRecall),
    medianDurationS: Number(summary.medianDurationS),
    meanLlmCalls: String(summary.meanLlmCalls),
    smart: results.models.smart[0],
    fast: results.models.fast[0],
    ...(typeof summary.recommendedFixResolves === "string" ? { fixResolves: summary.recommendedFixResolves } : {}),
    // The models that actually answered (after failover), most calls first.
    ...(typeof summary.modelCallsServedBy === "string"
      ? { servedBy: summary.modelCallsServedBy.split(", ").map((x) => ({ model: x.split(":")[0].trim(), calls: Number(x.split(":")[1]) || 0 })) }
      : {}),
    ...preventionSummary(),
  };
}

/** The prevention backtest over the eval runs' diagnoses (scripts/eval-prevention.ts). */
function preventionSummary(): Pick<EvalSummary, "prevention"> {
  const w = prevention.summary?.withDiagnosis;
  const early = (prevention.rows ?? []).filter((r) => r.verdict === "early_warning" && typeof r.leadMinutes === "number").map((r) => r.leadMinutes as number);
  if (!w || !early.length) return {};
  return {
    prevention: {
      runs: w.runs,
      earlyWarnings: w.earlyWarnings,
      minLead: Math.min(...early),
      maxLead: Math.max(...early),
      falsePages: w.falsePages,
      hours: w.rules * w.healthyHoursPerRule,
    },
  };
}

export default function Home() {
  return <WarRoomApp scenarios={listScenarios()} evalSummary={evalSummary()} ablation={ablationSummaries()} />;
}
