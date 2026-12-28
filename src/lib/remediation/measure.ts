import { baselineLength, mad, median } from "../telemetry/analysis";

/**
 * Deterministic recovery measurement for digital-twin dry runs. Compares the
 * world where the action was applied with the world where nothing was done,
 * using the same robust baseline band as the anomaly detector.
 */

export type Outcome = "resolved" | "temporary" | "mitigated" | "no_effect" | "worse";

export const OUTCOME_RANK: Record<Outcome, number> = { resolved: 0, temporary: 2, mitigated: 1, no_effect: 3, worse: 4 };

export interface SliMeasurement {
  ref: string;
  unit: string;
  ratio: boolean;
  baseline: number;
  /** Mean in the minutes before the action. */
  before: number;
  /** Mean over the last minutes of the window with the action applied. */
  after: number;
  /** Same window, nothing done. */
  noAction: number;
  band: [number, number];
  recoveredAfterMin: number | null;
  regressedAfterMin: number | null;
  /** Share of the post-action excess removed compared with doing nothing (1 = all of it). */
  reduction: number;
  original: number[];
  counterfactual: number[];
  fixIndex: number;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

export function bandOf(points: number[], ratio: boolean) {
  const base = points.slice(0, baselineLength(points.length));
  const med = median(base);
  const scale = Math.max(1.4826 * mad(base, med), Math.abs(med) * 0.05, ratio ? 0.004 : Math.abs(med) * 0.03 + 1e-9);
  return { med, scale, lo: med - 4 * scale, hi: med + 4 * scale };
}

export function measureSli(ref: string, unit: string, ratio: boolean, original: number[], counterfactual: number[], fixIndex: number): SliMeasurement {
  const n = original.length;
  const fix = Math.max(1, Math.min(n - 4, fixIndex));
  const { med, scale, lo, hi } = bandOf(original, ratio);
  const preWin = original.slice(Math.max(baselineLength(n), fix - 8), fix);
  const dir = mean(preWin) >= med ? 1 : -1;
  const excess = (v: number) => Math.max(0, dir * (v - med) - 4 * scale);

  const cfPost = counterfactual.slice(fix);
  const orPost = original.slice(fix);
  const peak = Math.max(...preWin.map(excess), ...orPost.map(excess), 0);
  const orMean = mean(orPost.map(excess));
  const cfMean = mean(cfPost.map(excess));
  const reduction = orMean > 0 ? Math.max(-5, 1 - cfMean / orMean) : 0;

  let recovered: number | null = null;
  for (let i = 0; i + 2 < cfPost.length; i++) {
    if (excess(cfPost[i]) === 0 && excess(cfPost[i + 1]) === 0 && excess(cfPost[i + 2]) === 0) {
      recovered = i;
      break;
    }
  }
  let regressed: number | null = null;
  if (recovered !== null) {
    for (let j = recovered + 3; j < cfPost.length; j++) {
      if (excess(cfPost[j]) > 0.25 * peak) {
        regressed = j;
        break;
      }
    }
  }
  return {
    ref,
    unit,
    ratio,
    baseline: med,
    before: mean(preWin),
    after: mean(counterfactual.slice(-5)),
    noAction: mean(original.slice(-5)),
    band: [lo, hi],
    recoveredAfterMin: recovered,
    regressedAfterMin: regressed,
    reduction,
    original,
    counterfactual,
    fixIndex: fix,
  };
}

export function classify(m: SliMeasurement): Outcome {
  // An action that barely differs from doing nothing has no effect, even if a
  // bursty signal happens to dip back into its band between bursts.
  if (Math.abs(m.reduction) < 0.15) return "no_effect";
  const tailClean = m.counterfactual.slice(-3).every((v) => v >= m.band[0] && v <= m.band[1]);
  if (m.recoveredAfterMin !== null && m.regressedAfterMin === null && tailClean) return "resolved";
  if (m.recoveredAfterMin !== null && m.regressedAfterMin !== null) return "temporary";
  if (m.reduction >= 0.35) return "mitigated";
  if (m.reduction <= -0.2) return "worse";
  return "no_effect";
}

/** How many series are outside their normal band just before the action vs at the end with it applied. */
export function abnormalSeries(original: Array<{ points: number[]; ratio: boolean }>, counterfactual: number[][], fixIndex: number) {
  let before = 0;
  let after = 0;
  original.forEach((s, i) => {
    const { lo, hi } = bandOf(s.points, s.ratio);
    const out = (xs: number[]) => {
      const v = mean(xs);
      return v < lo || v > hi;
    };
    if (out(s.points.slice(Math.max(0, fixIndex - 3), fixIndex))) before++;
    if (out(counterfactual[i].slice(-4))) after++;
  });
  return { before, after, total: original.length };
}
