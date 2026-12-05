"use client";

import { X } from "lucide-react";
import { useEffect } from "react";
import type { EvidenceItem } from "@/lib/telemetry/store";
import { MetricChart } from "./MetricChart";
import { Badge, fmtTime } from "./ui";

export function EvidenceDrawer({ item, refId, alertAt, loading, onClose }: { item?: EvidenceItem; refId: string | null; alertAt?: number; loading?: boolean; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  if (!refId) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-[2px]" onClick={onClose}>
      <aside
        className="fade-in scroll-thin h-full w-full max-w-2xl overflow-y-auto border-l border-line bg-surface-1 p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label={`Evidence ${refId}`}
      >
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <div className="text-xs uppercase tracking-wide text-ink-3">Evidence</div>
            <h3 className="font-mono text-lg text-ink">{refId}</h3>
          </div>
          <button onClick={onClose} className="rounded-md p-1.5 text-ink-2 hover:bg-surface-3 hover:text-ink" aria-label="Close evidence">
            <X className="h-5 w-5" />
          </button>
        </div>
        {!item && loading && <p className="animate-pulse text-sm text-ink-2">Loading evidence…</p>}
        {!item && !loading && <p className="text-sm text-ink-2">This evidence is not available here (uploaded telemetry is not stored server-side, or the ref does not exist).</p>}
        {item?.kind === "metric" && (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
              <Badge>{item.service}</Badge>
              <Badge>{item.metric}</Badge>
              {item.onset ? <Badge tone="warn">sustained shift from {fmtTime(item.onset)}</Badge> : <Badge>no sustained shift</Badge>}
            </div>
            {item.description && <p className="text-sm text-ink-2">{item.description}</p>}
            <MetricChart points={item.points} start={item.start} stepMs={item.stepMs} unit={item.unit} onset={item.onset} alertAt={alertAt} title={`${item.service} · ${item.metric}`} />
          </div>
        )}
        {item?.kind === "log" && (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
              <Badge>{item.service}</Badge>
              <Badge tone={item.level === "ERROR" || item.level === "FATAL" ? "crit" : item.level === "WARN" ? "warn" : "neutral"}>{item.level}</Badge>
              <Badge>{fmtTime(item.ts, true)} UTC</Badge>
              {item.pod && <Badge>{item.pod}</Badge>}
              {item.traceId && <Badge tone="accent">trace {item.traceId}</Badge>}
            </div>
            <pre className="whitespace-pre-wrap break-words rounded-lg border border-line bg-bg p-3 font-mono text-xs text-ink">{item.message}</pre>
          </div>
        )}
        {item?.kind === "change" && (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
              <Badge tone="warn">{item.changeKind.replace("_", " ")}</Badge>
              <Badge>{item.service}</Badge>
              <Badge>{fmtTime(item.ts, true)} UTC</Badge>
              <Badge>by {item.author}</Badge>
            </div>
            <p className="text-sm text-ink">{item.summary}</p>
            {Object.keys(item.details).length > 0 && (
              <table className="w-full text-xs">
                <tbody>
                  {Object.entries(item.details).map(([k, v]) => (
                    <tr key={k} className="border-b border-line/60">
                      <td className="py-1 pr-3 font-mono text-ink-3">{k}</td>
                      <td className="py-1 font-mono text-ink-2">{v}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {item.diff && (
              <pre className="scroll-thin overflow-x-auto rounded-lg border border-line bg-bg p-3 font-mono text-[11.5px] leading-relaxed">
                {item.diff.split("\n").map((l, i) => (
                  <div key={i} className={l.startsWith("+") && !l.startsWith("+++") ? "bg-good/10 text-[#7ee08a]" : l.startsWith("-") && !l.startsWith("---") ? "bg-crit/10 text-[#ff9a9a]" : "text-ink-2"}>
                    {l || " "}
                  </div>
                ))}
              </pre>
            )}
          </div>
        )}
        {item?.kind === "trace" && <TraceWaterfall item={item} />}
      </aside>
    </div>
  );
}

function TraceWaterfall({ item }: { item: Extract<EvidenceItem, { kind: "trace" }> }) {
  const total = Math.max(1, item.durationMs);
  const depth = new Map<string, number>();
  const byId = new Map(item.spans.map((s) => [s.spanId, s]));
  const d = (id: string | null): number => {
    if (!id) return -1;
    if (depth.has(id)) return depth.get(id)!;
    const v = d(byId.get(id)?.parentId ?? null) + 1;
    depth.set(id, v);
    return v;
  };
  const spans = [...item.spans].sort((a, b) => a.startMs - b.startMs);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <Badge>{item.endpoint}</Badge>
        <Badge tone={item.status === "error" ? "crit" : "good"}>{item.status}</Badge>
        <Badge>{Math.round(item.durationMs)} ms</Badge>
        <Badge>{fmtTime(item.ts, true)} UTC</Badge>
      </div>
      <div className="space-y-0.5">
        {spans.map((s) => (
          <div key={s.spanId} className="grid grid-cols-[minmax(0,15rem)_1fr] items-center gap-2 text-[11px]">
            <div className="truncate font-mono text-ink-2" style={{ paddingLeft: d(s.spanId) * 10 }} title={`${s.service} ${s.operation}${s.error ? ` — ${s.error}` : ""}`}>
              {s.service} <span className="text-ink-3">{s.operation}</span>
            </div>
            <div className="relative h-3.5 rounded bg-surface-2">
              <div
                className="absolute top-0 h-full rounded"
                style={{
                  left: `${(s.startMs / total) * 100}%`,
                  width: `${Math.max(0.4, (s.durationMs / total) * 100)}%`,
                  background: s.status === "error" ? "var(--critical)" : "var(--series-1)",
                }}
              />
              <span className="absolute right-1 top-0 font-mono text-[10px] leading-[14px] text-ink-3">{Math.round(s.durationMs)}ms</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
