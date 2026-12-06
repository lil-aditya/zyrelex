"use client";

import { useEffect, useState } from "react";
import type { ServiceHealth } from "@/lib/tools/telemetry-tools";

/** Fixed layout for the simulator platform; uploads fall back to a layered auto-layout. */
const LAYOUT: Record<string, [number, number]> = {
  "web-gateway": [520, 42],
  "auth-svc": [160, 142],
  "catalog-svc": [430, 142],
  "orders-svc": [720, 142],
  "notification-svc": [990, 142],
  "inventory-svc": [430, 250],
  "payments-svc": [760, 250],
  "email-provider": [990, 250],
  "users-db": [70, 365],
  "redis-cache": [225, 365],
  "catalog-db": [395, 365],
  "orders-db": [560, 365],
  "payments-db": [715, 365],
  "payment-provider": [870, 365],
  kafka: [1010, 365],
};
const W = 1080;
const H = 410;
const NODE_W = 134;
const NODE_H = 40;

function autoLayout(services: ServiceHealth[]): Record<string, [number, number]> {
  const rows: Record<"top" | "mid" | "data", ServiceHealth[]> = { top: [], mid: [], data: [] };
  for (const s of services) {
    if (s.kind === "gateway") rows.top.push(s);
    else if (s.kind === "service") rows.mid.push(s);
    else rows.data.push(s);
  }
  if (!rows.top.length && rows.mid.length > 4) rows.top.push(...rows.mid.splice(0, Math.ceil(rows.mid.length / 2)));
  const out: Record<string, [number, number]> = {};
  const ys: Record<"top" | "mid" | "data", number> = { top: 50, mid: 190, data: 340 };
  (Object.keys(rows) as Array<keyof typeof rows>).forEach((k) => {
    const list = rows[k].slice(0, 9);
    list.forEach((s, i) => (out[s.id] = [((i + 1) * W) / (list.length + 1), ys[k]]));
  });
  return out;
}

const STATUS = {
  healthy: { stroke: "var(--good)", label: "healthy" },
  degraded: { stroke: "#d99a00", label: "degraded" },
  critical: { stroke: "var(--critical)", label: "critical" },
  unknown: { stroke: "var(--text-muted)", label: "no data" },
} as const;

export function TopologyMap({
  services,
  touched,
  rootCause,
  onSelect,
}: {
  services: ServiceHealth[];
  touched: Record<string, number>;
  rootCause?: string;
  onSelect?: (service: string) => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);

  const known = services.every((s) => LAYOUT[s.id]);
  const pos = known ? LAYOUT : autoLayout(services);
  const visible = services.filter((s) => pos[s.id]);
  const ids = new Set(visible.map((s) => s.id));

  if (!visible.length) return <div className="flex h-40 items-center justify-center text-[13px] text-ink-3">Loading the service map…</div>;

  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label="Service dependency map with health status">
        <defs>
          <marker id="arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
            <path d="M0,0 L8,4 L0,8 z" fill="var(--border-strong)" />
          </marker>
          <marker id="arrow-hot" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
            <path d="M0,0 L8,4 L0,8 z" fill="var(--critical)" />
          </marker>
        </defs>
        {visible.flatMap((s) =>
          s.dependsOn
            .filter((d) => ids.has(d))
            .map((d) => {
              const [x1, y1] = pos[s.id];
              const [x2, y2] = pos[d];
              const hot = Boolean(rootCause && (d === rootCause || s.id === rootCause));
              return (
                <line
                  key={`${s.id}-${d}`}
                  x1={x1}
                  y1={y1 + NODE_H / 2}
                  x2={x2}
                  y2={y2 - NODE_H / 2 - 3}
                  stroke={hot ? "var(--critical)" : "var(--border-strong)"}
                  strokeOpacity={hot ? 0.9 : 1}
                  strokeWidth={hot ? 1.5 : 1}
                  markerEnd={hot ? "url(#arrow-hot)" : "url(#arrow)"}
                />
              );
            }),
        )}
        {visible.map((s) => {
          const [x, y] = pos[s.id];
          const st = STATUS[s.status];
          const isRoot = rootCause === s.id;
          const active = touched[s.id] && now - touched[s.id] < 3500;
          const stroke = isRoot ? "var(--critical)" : active ? "var(--live)" : s.status === "healthy" || s.status === "unknown" ? "var(--border-strong)" : st.stroke;
          return (
            <g
              key={s.id}
              transform={`translate(${x - NODE_W / 2}, ${y - NODE_H / 2})`}
              className="cursor-pointer"
              onClick={() => onSelect?.(s.id)}
              role="button"
              aria-label={`${s.id}: ${st.label}${isRoot ? ", identified root cause" : ""}`}
            >
              <title>{[`${s.id} (${s.kind}): ${st.label}`, ...s.notes].join("\n")}</title>
              {active && <rect x={-3} y={-3} width={NODE_W + 6} height={NODE_H + 6} rx={8} fill="none" stroke="var(--live)" className="pulse-ring" />}
              <rect width={NODE_W} height={NODE_H} rx={5} fill={isRoot ? "#f8e6e0" : "var(--surface-1)"} stroke={stroke} strokeWidth={isRoot ? 1.75 : s.status === "healthy" && !active ? 1 : 1.5} />
              <circle cx={11} cy={NODE_H / 2} r={3.5} fill={st.stroke} />
              <text x={21} y={17} fontSize={11} fontWeight={500} fill="var(--text-primary)" className="font-mono">
                {s.id.length > 16 ? `${s.id.slice(0, 15)}…` : s.id}
              </text>
              <text x={21} y={31} fontSize={10} fill="var(--text-muted)">
                {st.label} · {s.kind}
              </text>
              {isRoot && (
                <g transform={`translate(${NODE_W / 2 - 38}, ${-16})`}>
                  <rect width={76} height={14} rx={2} fill="var(--critical)" />
                  <text x={38} y={10} fontSize={8.5} fontWeight={600} textAnchor="middle" fill="#fff" letterSpacing="0.08em" className="font-mono">
                    ROOT CAUSE
                  </text>
                </g>
              )}
            </g>
          );
        })}
      </svg>
      <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 px-1 font-mono text-[10.5px] text-ink-3">
        {(["healthy", "degraded", "critical"] as const).map((k) => (
          <span key={k} className="flex items-center gap-1.5">
            <span className="h-[7px] w-[7px] rounded-full" style={{ background: STATUS[k].stroke }} aria-hidden /> {STATUS[k].label} at alert time
          </span>
        ))}
        <span className="flex items-center gap-1.5">
          <span className="h-[9px] w-[9px] rounded-[2px] border border-live" aria-hidden /> being queried by an agent
        </span>
      </div>
    </div>
  );
}
