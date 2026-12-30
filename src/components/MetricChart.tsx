"use client";

import { useMemo, useRef, useState } from "react";
import { fmtTime } from "./ui";

/**
 * Single-series time chart: 2px line, recessive grid, onset + alert markers
 * (optionally a detection-rule threshold and the minute it pages),
 * crosshair tooltip on hover, and a values table for accessibility.
 */
export function MetricChart({
  points,
  start,
  stepMs,
  unit,
  onset,
  alertAt,
  title,
  threshold,
  firesAt,
}: {
  points: number[];
  start: number;
  stepMs: number;
  unit: string;
  onset?: number | null;
  alertAt?: number;
  title: string;
  /** Detection rule threshold, drawn as a dashed line. */
  threshold?: number;
  /** When the detection rule would have paged. */
  firesAt?: number;
}) {
  const W = 560;
  const H = 200;
  const PAD = { l: 52, r: 12, t: 14, b: 26 };
  const [hover, setHover] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  const { min, max, ticks } = useMemo(() => {
    const lo = Math.min(0, ...points);
    const hi = Math.max(...points, threshold ?? -Infinity);
    const span = hi - lo || Math.abs(hi) || 1;
    const top = hi + span * 0.08;
    return { min: lo, max: top, ticks: [lo, lo + (top - lo) / 2, top] };
  }, [points, threshold]);

  const x = (i: number) => PAD.l + (i / Math.max(1, points.length - 1)) * (W - PAD.l - PAD.r);
  const y = (v: number) => PAD.t + (1 - (v - min) / (max - min || 1)) * (H - PAD.t - PAD.b);
  const idxOf = (ts: number) => (ts - start) / stepMs;
  const path = points.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("");
  const fmtV = (v: number) => (Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(1)}k` : Math.abs(v) < 1 && v !== 0 ? v.toFixed(3) : String(Math.round(v * 10) / 10));
  const xTicks = [0, Math.floor(points.length / 3), Math.floor((2 * points.length) / 3), points.length - 1];

  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return;
    const px = ((e.clientX - rect.left) / rect.width) * W;
    const i = Math.round(((px - PAD.l) / (W - PAD.l - PAD.r)) * (points.length - 1));
    setHover(i >= 0 && i < points.length ? i : null);
  };

  return (
    <figure className="space-y-2">
      <figcaption className="font-mono text-[11.5px] text-ink-2">
        {title} <span className="text-ink-3">({unit})</span>
      </figcaption>
      <div className="relative">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${W} ${H}`}
          className="h-auto w-full touch-none select-none"
          onPointerMove={onMove}
          onPointerLeave={() => setHover(null)}
          role="img"
          aria-label={`${title} time series`}
        >
          {ticks.map((t, i) => (
            <g key={i}>
              <line x1={PAD.l} x2={W - PAD.r} y1={y(t)} y2={y(t)} stroke="var(--border)" strokeOpacity={1} strokeDasharray={i === 0 ? undefined : "2 4"} />
              <text x={PAD.l - 6} y={y(t) + 3.5} fontSize={10} textAnchor="end" fill="var(--text-muted)" className="font-mono">
                {fmtV(t)}
              </text>
            </g>
          ))}
          {xTicks.map((i) => (
            <text key={i} x={x(i)} y={H - 8} fontSize={10} textAnchor={i === points.length - 1 ? "end" : "middle"} fill="var(--text-muted)" className="font-mono">
              {fmtTime(start + i * stepMs)}
            </text>
          ))}
          {onset != null && (
            <g>
              <line x1={x(idxOf(onset))} x2={x(idxOf(onset))} y1={PAD.t} y2={H - PAD.b} stroke="var(--warning)" strokeDasharray="4 3" strokeWidth={1.25} />
              <text x={x(idxOf(onset)) + 4} y={PAD.t + 9} fontSize={10} fill="var(--text-secondary)" className="font-mono">
                onset {fmtTime(onset)}
              </text>
            </g>
          )}
          {alertAt !== undefined && alertAt >= start && (
            <g>
              <line x1={x(idxOf(alertAt))} x2={x(idxOf(alertAt))} y1={PAD.t} y2={H - PAD.b} stroke="var(--critical)" strokeDasharray="2 3" strokeWidth={1.25} />
              <text x={x(idxOf(alertAt)) + 4} y={H - PAD.b - 5} fontSize={10} fill="var(--text-secondary)" className="font-mono">
                alert
              </text>
            </g>
          )}
          {threshold !== undefined && (
            <g>
              <line x1={PAD.l} x2={W - PAD.r} y1={y(threshold)} y2={y(threshold)} stroke="var(--text-primary)" strokeDasharray="6 3" strokeWidth={1.25} />
              <text x={W - PAD.r - 2} y={y(threshold) - 4} fontSize={10} textAnchor="end" fill="var(--text-secondary)" className="font-mono">
                rule {fmtV(threshold)}
              </text>
            </g>
          )}
          {firesAt !== undefined && firesAt >= start && (
            <g>
              <line x1={x(idxOf(firesAt))} x2={x(idxOf(firesAt))} y1={PAD.t} y2={H - PAD.b} stroke="var(--good)" strokeWidth={1.5} />
              <text x={x(idxOf(firesAt)) + (idxOf(firesAt) > points.length / 2 ? -4 : 4)} y={PAD.t + 9} fontSize={10} textAnchor={idxOf(firesAt) > points.length / 2 ? "end" : "start"} fill="var(--good)" className="font-mono">
                rule pages {fmtTime(firesAt)}
              </text>
            </g>
          )}
          <path d={path} fill="none" stroke="var(--series-1)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          {hover !== null && (
            <g>
              <line x1={x(hover)} x2={x(hover)} y1={PAD.t} y2={H - PAD.b} stroke="var(--text-muted)" strokeWidth={1} />
              <circle cx={x(hover)} cy={y(points[hover])} r={4} fill="var(--series-1)" stroke="var(--surface-1)" strokeWidth={2} />
            </g>
          )}
        </svg>
        {hover !== null && (
          <div
            className="pointer-events-none absolute top-1 rounded-[4px] border border-line-strong bg-surface-1 px-2 py-1 text-[11px] shadow-[0_6px_16px_-8px_rgba(26,25,22,0.35)]"
            style={{ left: `${Math.min(78, Math.max(2, (x(hover) / W) * 100))}%` }}
          >
            <div className="font-mono text-ink-3">{fmtTime(start + hover * stepMs)} UTC</div>
            <div className="font-mono text-ink">
              {points[hover]} {unit}
            </div>
          </div>
        )}
      </div>
      <details className="font-mono text-[11px] text-ink-3">
        <summary className="cursor-pointer hover:text-ink-2">Show values table</summary>
        <div className="scroll-thin mt-1 max-h-40 overflow-auto rounded border border-line">
          <table className="w-full font-mono">
            <tbody>
              {points.map((v, i) => (
                <tr key={i} className="odd:bg-surface-2/60">
                  <td className="px-2 py-0.5">{fmtTime(start + i * stepMs)}</td>
                  <td className="px-2 py-0.5 text-right text-ink-2">{v}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}
