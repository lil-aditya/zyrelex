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
const NODE_W = 128;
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
  healthy: { stroke: "var(--good)", label: "healthy", glyph: "●" },
  degraded: { stroke: "var(--warning)", label: "degraded", glyph: "▲" },
  critical: { stroke: "var(--critical)", label: "critical", glyph: "◆" },
  unknown: { stroke: "var(--text-muted)", label: "no data", glyph: "○" },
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

  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label="Service dependency map with health status">
        <defs>
          <marker id="arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M0,0 L8,4 L0,8 z" fill="var(--border)" />
          </marker>
        </defs>
        {visible.flatMap((s) =>
          s.dependsOn
            .filter((d) => ids.has(d))
            .map((d) => {
              const [x1, y1] = pos[s.id];
              const [x2, y2] = pos[d];
              const hot = rootCause && (d === rootCause || s.id === rootCause);
              return (
                <line
                  key={`${s.id}-${d}`}
                  x1={x1}
                  y1={y1 + NODE_H / 2}
                  x2={x2}
                  y2={y2 - NODE_H / 2 - 3}
                  stroke={hot ? "var(--critical)" : "var(--border)"}
                  strokeOpacity={hot ? 0.8 : 1}
                  strokeWidth={hot ? 2 : 1.25}
                  markerEnd="url(#arrow)"
                />
              );
            }),
        )}
        {visible.map((s) => {
          const [x, y] = pos[s.id];
          const st = STATUS[s.status];
          const isRoot = rootCause === s.id;
          const active = touched[s.id] && now - touched[s.id] < 3500;
          return (
            <g
              key={s.id}
              transform={`translate(${x - NODE_W / 2}, ${y - NODE_H / 2})`}
              className="cursor-pointer"
              onClick={() => onSelect?.(s.id)}
              role="button"
              aria-label={`${s.id}: ${st.label}${isRoot ? ", identified root cause" : ""}`}
            >
              <title>{`${s.id} (${s.kind}) — ${st.label}${s.notes.length ? `\n${s.notes.join("\n")}` : ""}`}</title>
              {active && <rect x={-3} y={-3} width={NODE_W + 6} height={NODE_H + 6} rx={11} fill="none" stroke="var(--accent)" className="pulse-ring" />}
              {isRoot && <rect x={-5} y={-5} width={NODE_W + 10} height={NODE_H + 10} rx={12} fill="none" stroke="var(--critical)" strokeWidth={2.5} />}
              <rect width={NODE_W} height={NODE_H} rx={8} fill={isRoot ? "#2a1414" : "var(--surface-2)"} stroke={active ? "var(--accent)" : st.stroke} strokeOpacity={s.status === "healthy" && !active ? 0.45 : 1} strokeWidth={1.5} />
              <text x={10} y={17} fontSize={12} fontWeight={600} fill="var(--text-primary)" fontFamily="var(--font-geist-mono)">
                {s.id.length > 17 ? `${s.id.slice(0, 16)}…` : s.id}
              </text>
              <text x={10} y={31} fontSize={10} fill="var(--text-secondary)">
                <tspan fill={st.stroke}>{st.glyph}</tspan> {st.label} · {s.kind}
              </text>
              {isRoot && (
                <g transform={`translate(${NODE_W / 2 - 38}, ${-17})`}>
                  <rect width={76} height={15} rx={4} fill="var(--critical)" />
                  <text x={38} y={11} fontSize={9.5} fontWeight={700} textAnchor="middle" fill="#fff">
                    ROOT CAUSE
                  </text>
                </g>
              )}
            </g>
          );
        })}
      </svg>
      <div className="mt-1 flex flex-wrap gap-3 px-1 text-[11px] text-ink-3">
        {(["healthy", "degraded", "critical"] as const).map((k) => (
          <span key={k} className="flex items-center gap-1">
            <span style={{ color: STATUS[k].stroke }}>{STATUS[k].glyph}</span> {STATUS[k].label} at alert time
          </span>
        ))}
        <span className="flex items-center gap-1">
          <span className="inline-block h-2.5 w-2.5 rounded-sm border border-accent" /> being queried by an agent
        </span>
      </div>
    </div>
  );
}
