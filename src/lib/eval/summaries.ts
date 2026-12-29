import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Row shape written by scripts/eval.ts (only the fields the site reads). */
interface EvalRow {
  scenario: string;
  seed: number;
  status: string;
  durationMs: number;
  llmCalls: number;
  grade?: { correct: boolean; rootCauseService: boolean; evidenceRecall: number; citationPrecision: number };
  remediation?: { outcome: string };
  escalated?: boolean;
}

export interface VariantSummary {
  key: string;
  label: string;
  note: string;
  runs: number;
  correct: number;
  serviceCorrect: number;
  recall: number;
  precision: number;
  fixResolves: number | null;
  medianS: number;
  meanCalls: number;
  byScenario: Record<string, { correct: number; runs: number }>;
  /** Adaptive only: runs the gate escalated to the full team. */
  escalated?: number;
}

function load(path: string): { rows: EvalRow[]; models?: { smart: string[]; fast: string[] }; memory?: boolean } | null {
  const file = join(process.cwd(), path);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function summarise(key: string, label: string, note: string, rows: EvalRow[]): VariantSummary {
  const graded = rows.filter((r) => r.grade);
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const durations = rows.map((r) => r.durationMs).sort((a, b) => a - b);
  const withFix = rows.filter((r) => r.remediation);
  const byScenario: VariantSummary["byScenario"] = {};
  for (const r of rows) {
    const s = (byScenario[r.scenario] ??= { correct: 0, runs: 0 });
    s.runs++;
    if (r.grade?.correct) s.correct++;
  }
  return {
    key,
    label,
    note,
    runs: rows.length,
    correct: graded.filter((r) => r.grade!.correct).length,
    serviceCorrect: graded.filter((r) => r.grade!.rootCauseService).length,
    recall: avg(graded.map((r) => r.grade!.evidenceRecall)),
    precision: avg(graded.map((r) => r.grade!.citationPrecision)),
    fixResolves: withFix.length ? withFix.filter((r) => r.remediation!.outcome === "resolved").length / withFix.length : null,
    medianS: durations.length ? Math.round(durations[Math.floor(durations.length / 2)] / 1000) : 0,
    meanCalls: avg(rows.map((r) => r.llmCalls)),
    byScenario,
    ...(rows.some((r) => r.escalated !== undefined) ? { escalated: rows.filter((r) => r.escalated).length } : {}),
  };
}

/**
 * The ablation shown on the landing page: the same seeds and the same model
 * (Flash-Lite for every role) with different architectures. Read from the
 * committed eval output at build time; variants that weren't run are omitted.
 */
export function ablationSummaries(): VariantSummary[] {
  const out: VariantSummary[] = [];
  const single = load("eval/ablation/single/results.json");
  const team = load("eval/ablation/team/results.json");
  const memory = load("eval/ablation/memory/results.json");
  const adaptive = load("eval/ablation/adaptive/results.json");
  if (single?.rows.length) out.push(summarise("single", "Single agent", "one agent, all tools, no skeptic", single.rows));
  if (team?.rows.length) out.push(summarise("team", "Agent team", "commander, 4 specialists, skeptic, scribe, responder", team.rows));
  if (memory?.rows.length) out.push(summarise("memory", "Team + memory", "the same team, with incident memory on", memory.rows));
  if (adaptive?.rows.length) out.push(summarise("adaptive", "Adaptive (shipped)", "first responder; full team only when code checks fail", adaptive.rows));
  return out;
}
