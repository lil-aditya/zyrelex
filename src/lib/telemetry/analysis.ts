/**
 * Deterministic signal analysis used by tools and by the causality guardrail.
 * Robust statistics (median / MAD) so a single spike in the baseline window
 * doesn't hide a real shift.
 */

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export function mad(values: number[], med = median(values)): number {
  return median(values.map((v) => Math.abs(v - med)));
}

export function quantile(values: number[], q: number): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))));
  return s[idx];
}

export function baselineLength(n: number): number {
  return Math.max(5, Math.min(20, Math.floor(n * 0.25)));
}

export interface Shift {
  onsetIndex: number;
  direction: "up" | "down";
  baselineMedian: number;
  peak: number;
  /** Robust z-score of the most extreme point after onset (capped). */
  score: number;
  /** Relative change of the peak vs baseline median (e.g. 5.4 = +540%). */
  relChange: number;
}

export interface ShiftOptions {
  baselineEnd?: number;
  threshold?: number;
  persistence?: number;
  /** Minimum absolute scale to avoid dividing by ~0 for flat series. */
  minScale?: number;
  ratio?: boolean;
}

/**
 * Find the first sustained level shift after the baseline window:
 * `persistence` consecutive points beyond `threshold` robust sigmas, all in
 * the same direction.
 */
export function detectShift(points: number[], opts: ShiftOptions = {}): Shift | null {
  const n = points.length;
  const bEnd = opts.baselineEnd ?? baselineLength(n);
  if (n < bEnd + 3) return null;
  const base = points.slice(0, bEnd);
  const med = median(base);
  const spread = 1.4826 * mad(base, med);
  const threshold = opts.threshold ?? 4;
  const persistence = opts.persistence ?? 3;

  // Count-like series that are flat zero in baseline (restarts, evictions):
  // any non-zero value is notable.
  if (med === 0 && spread === 0) {
    const idx = points.findIndex((v, i) => i >= bEnd && v > 0);
    if (idx < 0) return null;
    const peak = Math.max(...points.slice(idx));
    return { onsetIndex: idx, direction: "up", baselineMedian: 0, peak, score: 50, relChange: Infinity };
  }

  const minScale = opts.minScale ?? (opts.ratio ? 0.004 : Math.abs(med) * 0.03 + 1e-9);
  const scale = Math.max(spread, Math.abs(med) * 0.05, minScale);
  const z = points.map((v) => (v - med) / scale);

  for (let i = bEnd; i <= n - persistence; i++) {
    const window = z.slice(i, i + persistence);
    const up = window.every((x) => x > threshold);
    const down = window.every((x) => x < -threshold);
    if (!up && !down) continue;
    const after = points.slice(i);
    const peak = up ? Math.max(...after) : Math.min(...after);
    const score = Math.min(100, Math.abs((peak - med) / scale));
    const relChange = med !== 0 ? (peak - med) / Math.abs(med) : Infinity;
    return { onsetIndex: i, direction: up ? "up" : "down", baselineMedian: med, peak, score, relChange };
  }
  return null;
}

export function formatRelChange(rel: number): string {
  if (!Number.isFinite(rel)) return "from zero";
  const pct = rel * 100;
  if (Math.abs(pct) >= 1000) return `${pct > 0 ? "+" : ""}${(rel + 1).toFixed(0)}x`;
  return `${pct > 0 ? "+" : ""}${pct.toFixed(0)}%`;
}

export function round(value: number, decimals = 2): number {
  const f = 10 ** decimals;
  return Math.round(value * f) / f;
}

/** Bucket-aggregate a series to at most `maxPoints` points. */
export function downsample(points: number[], maxPoints: number, mode: "mean" | "max" = "mean"): { values: number[]; factor: number } {
  if (points.length <= maxPoints) return { values: points, factor: 1 };
  const factor = Math.ceil(points.length / maxPoints);
  const values: number[] = [];
  for (let i = 0; i < points.length; i += factor) {
    const chunk = points.slice(i, i + factor);
    values.push(mode === "max" ? Math.max(...chunk) : chunk.reduce((a, b) => a + b, 0) / chunk.length);
  }
  return { values, factor };
}
