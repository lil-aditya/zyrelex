"use client";

import { X } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import type { EvidenceItem } from "@/lib/telemetry/store";
import { scanText } from "@/lib/guardrails/injection";
import { MetricChart } from "./MetricChart";
import { btn, cx, fmtTime, label } from "./ui";

const KIND_LABEL = { metric: "Metric", log: "Log line", change: "Change", trace: "Trace" } as const;

export function EvidenceDrawer({ item, refId, alertAt, loading, onClose }: { item?: EvidenceItem; refId: string | null; alertAt?: number; loading?: boolean; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  if (!refId) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-ink/20" onClick={onClose}>
      <aside
        className="drawer-in scroll-thin h-full w-full max-w-[680px] overflow-y-auto border-l border-line bg-surface-1 shadow-[-24px_0_60px_-30px_rgba(26,25,22,0.35)]"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={`Evidence ${refId}`}
      >
        <header className="sticky top-0 z-10 flex items-start justify-between gap-3 border-b border-line bg-surface-1 px-6 py-4">
          <div className="min-w-0">
            <div className={label}>{item ? KIND_LABEL[item.kind] : "Evidence"}</div>
            <h3 className="mt-1 truncate font-mono text-[17px] text-ink">{refId}</h3>
          </div>
          <button onClick={onClose} className={btn("ghost", "sm")} aria-label="Close evidence">
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="px-6 py-5">
          {!item && loading && <p className="animate-pulse text-[13px] text-ink-2">Loading evidence…</p>}
          {!item && !loading && <p className="text-[13px] text-ink-2">This evidence isn&rsquo;t available here. Uploaded telemetry is not stored on the server, or the reference does not exist.</p>}

          {item && (item.kind === "log" || item.kind === "change") && scanText(item.kind === "log" ? item.message : [item.summary, item.diff ?? "", ...Object.values(item.details)].join(" ")).length > 0 && (
            <p className="mb-5 rounded-[5px] border border-crit/30 bg-crit/[0.05] px-3.5 py-2.5 text-[12.5px] leading-relaxed text-crit">
              This text addresses AI agents or dictates a conclusion. WarRoom withheld it from the models as a possible prompt injection; it is shown here so a human can judge it.
            </p>
          )}

          {item?.kind === "metric" && (
            <div className="space-y-5">
              <Meta
                rows={[
                  ["service", item.service],
                  ["metric", item.metric],
                  ["onset", item.onset ? <span className="text-warn">sustained shift from {fmtTime(item.onset)} UTC</span> : "no sustained shift"],
                ]}
              />
              {item.description && <p className="text-[13px] leading-relaxed text-ink-2">{item.description}</p>}
              <MetricChart points={item.points} start={item.start} stepMs={item.stepMs} unit={item.unit} onset={item.onset} alertAt={alertAt} title={`${item.service} · ${item.metric}`} />
            </div>
          )}

          {item?.kind === "log" && (
            <div className="space-y-5">
              <Meta
                rows={[
                  ["service", item.service],
                  ["level", <span key="l" className={item.level === "ERROR" || item.level === "FATAL" ? "text-crit" : item.level === "WARN" ? "text-warn" : undefined}>{item.level}</span>],
                  ["time", `${fmtTime(item.ts, true)} UTC`],
                  ...(item.pod ? [["pod", item.pod] as [string, ReactNode]] : []),
                  ...(item.traceId ? [["trace", item.traceId] as [string, ReactNode]] : []),
                ]}
              />
              <pre className="scroll-thin overflow-x-auto whitespace-pre-wrap break-words rounded-[5px] border border-line bg-surface-2/70 p-3.5 font-mono text-[12px] leading-relaxed text-ink">{item.message}</pre>
            </div>
          )}

          {item?.kind === "change" && (
            <div className="space-y-5">
              <Meta
                rows={[
                  ["kind", item.changeKind.replace(/_/g, " ")],
                  ["service", item.service],
                  ["time", `${fmtTime(item.ts, true)} UTC`],
                  ["author", item.author],
                  ...Object.entries(item.details).map(([k, v]) => [k, v] as [string, ReactNode]),
                ]}
              />
              <p className="text-[14px] leading-relaxed text-ink">{item.summary}</p>
              {item.diff && (
                <pre className="scroll-thin overflow-x-auto rounded-[5px] border border-line bg-surface-2/50 py-2 font-mono text-[11.5px] leading-relaxed">
                  {item.diff.split("\n").map((l, i) => {
                    const add = l.startsWith("+") && !l.startsWith("+++");
                    const del = l.startsWith("-") && !l.startsWith("---");
                    return (
                      <div key={i} className={cx("px-3.5", add ? "bg-good/[0.09] text-good" : del ? "bg-crit/[0.07] text-crit" : l.startsWith("@@") ? "text-ink-3" : "text-ink-2")}>
                        {l || " "}
                      </div>
                    );
                  })}
                </pre>
              )}
            </div>
          )}

          {item?.kind === "trace" && <TraceWaterfall item={item} />}
        </div>
      </aside>
    </div>
  );
}

function Meta({ rows }: { rows: Array<[string, ReactNode]> }) {
  return (
    <dl className="grid grid-cols-[96px_minmax(0,1fr)] gap-y-1.5 font-mono text-[12px]">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-ink-3">{k}</dt>
          <dd className="break-words text-ink">{v}</dd>
        </div>
      ))}
    </dl>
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
    <div className="space-y-5">
      <Meta
        rows={[
          ["endpoint", item.endpoint],
          ["status", <span key="s" className={item.status === "error" ? "text-crit" : "text-good"}>{item.status}</span>],
          ["duration", `${Math.round(item.durationMs)} ms`],
          ["time", `${fmtTime(item.ts, true)} UTC`],
        ]}
      />
      <div>
        <div className="mb-2 flex justify-between font-mono text-[10.5px] text-ink-3">
          <span>0 ms</span>
          <span>{Math.round(total)} ms</span>
        </div>
        <div className="space-y-[3px]">
          {spans.map((s) => (
            <div key={s.spanId} className="grid grid-cols-[minmax(0,15rem)_1fr] items-center gap-3 text-[11px]">
              <div className="truncate font-mono text-ink" style={{ paddingLeft: d(s.spanId) * 10 }} title={`${s.service} ${s.operation}${s.error ? `: ${s.error}` : ""}`}>
                {s.service} <span className="text-ink-3">{s.operation}</span>
              </div>
              <div className="relative h-4 rounded-[2px] bg-surface-2">
                <div
                  className="absolute top-0 h-full rounded-[2px]"
                  style={{
                    left: `${(s.startMs / total) * 100}%`,
                    width: `${Math.max(0.4, (s.durationMs / total) * 100)}%`,
                    background: s.status === "error" ? "var(--critical)" : "var(--series-1)",
                  }}
                />
                <span className="absolute right-1.5 top-0 font-mono text-[10px] leading-4 text-ink-2">{Math.round(s.durationMs)}ms</span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
