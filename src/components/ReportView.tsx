"use client";

import { ArrowRight, Check, Copy, Download, FileText, ShieldCheck, TriangleAlert } from "lucide-react";
import { useState } from "react";
import type { RunState } from "@/lib/client/run-state";
import { Badge, Card, ConfidenceBar, RefChip } from "./ui";

export function ReportView({ state, onRef }: { state: RunState; onRef: (r: string) => void }) {
  const [copied, setCopied] = useState(false);
  if (!state.report) return null;
  const { report, verification: v, markdown, degraded } = state.report;
  const invalid = new Set(v.invalidRefs);

  const download = (name: string, content: string, type: string) => {
    const url = URL.createObjectURL(new Blob([content], { type }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Card
      title="Incident report"
      icon={FileText}
      className="fade-in"
      right={
        <div className="flex gap-2">
          <button
            type="button"
            onClick={async () => {
              await navigator.clipboard.writeText(markdown);
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            }}
            className="inline-flex items-center gap-1.5 rounded-md border border-line px-2 py-1 text-xs text-ink-2 hover:bg-surface-3 hover:text-ink"
          >
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />} {copied ? "Copied" : "Copy markdown"}
          </button>
          <button
            type="button"
            onClick={() => download(`postmortem-${state.runId ?? "run"}.md`, markdown, "text/markdown")}
            className="inline-flex items-center gap-1.5 rounded-md border border-line px-2 py-1 text-xs text-ink-2 hover:bg-surface-3 hover:text-ink"
          >
            <Download className="h-3.5 w-3.5" /> .md
          </button>
        </div>
      }
    >
      <div className="space-y-6 p-5">
        {degraded && (
          <div className="flex items-center gap-2 rounded-lg border border-warn/40 bg-warn/10 px-3 py-2 text-xs text-warn">
            <TriangleAlert className="h-4 w-4" /> The scribe agent was unavailable; this report was assembled deterministically from the hypothesis board.
          </div>
        )}
        <div>
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <Badge tone="crit">{report.severity}</Badge>
            <Badge tone="crit">root cause: {report.root_cause.service}</Badge>
            <Badge>{report.root_cause.category.replace(/_/g, " ")}</Badge>
            {report.root_cause.causal_change && <RefChip refId={report.root_cause.causal_change} onOpen={onRef} valid={!invalid.has(report.root_cause.causal_change)} />}
          </div>
          <h3 className="text-xl font-semibold leading-snug text-ink">{report.title}</h3>
          <p className="mt-2 max-w-4xl text-[14px] leading-relaxed text-ink-2">{report.summary}</p>
          <div className="mt-3 max-w-sm">
            <div className="mb-1 text-[11px] uppercase tracking-wide text-ink-3">Confidence</div>
            <ConfidenceBar value={report.confidence} />
          </div>
        </div>

        {/* Deterministic verification */}
        <div className="grid gap-3 sm:grid-cols-3">
          <Check3 ok={v.invalidRefs.length === 0} title="Citations resolve" value={`${v.validRefs}/${v.citedRefs}`} detail={v.invalidRefs.length ? `Unresolvable: ${v.invalidRefs.join(", ")}` : "Every cited ref exists in the telemetry store"} />
          <Check3 ok={v.groundedness >= 0.8} title="Groundedness" value={`${Math.round(v.groundedness * 100)}%`} detail="Timeline & evidence claims backed by ≥1 valid ref" />
          <Check3 ok={v.causality.status !== "violation"} title="Causality check" value={v.causality.status} detail={v.causality.detail} />
        </div>

        <section>
          <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-3">Causal chain</h4>
          <ol className="flex flex-wrap items-stretch gap-2">
            {report.root_cause.mechanism.map((m, i) => (
              <li key={i} className="flex items-center gap-2">
                <span className="max-w-xs rounded-lg border border-line bg-surface-2 px-3 py-2 text-[12.5px] leading-snug text-ink">
                  <span className="mr-1.5 font-mono text-ink-3">{i + 1}</span>
                  {m}
                </span>
                {i < report.root_cause.mechanism.length - 1 && <ArrowRight className="h-4 w-4 shrink-0 text-ink-3" aria-hidden />}
              </li>
            ))}
          </ol>
          <p className="mt-3 max-w-4xl text-[13px] leading-relaxed text-ink-2">{report.root_cause.description}</p>
        </section>

        <div className="grid gap-6 lg:grid-cols-2">
          <section>
            <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-3">Timeline (UTC)</h4>
            <ol className="relative space-y-3 border-l border-line pl-4">
              {report.timeline.map((t, i) => (
                <li key={i} className="relative">
                  <span className="absolute -left-[21px] top-1.5 h-2 w-2 rounded-full bg-accent" />
                  <div className="font-mono text-[11px] text-ink-3">{t.time}</div>
                  <div className="text-[13px] leading-snug text-ink">{t.event}</div>
                  {t.evidence.length > 0 && (
                    <div className="mt-1 flex flex-wrap gap-1">
                      {t.evidence.map((r) => (
                        <RefChip key={r} refId={r} onOpen={onRef} valid={!invalid.has(r)} />
                      ))}
                    </div>
                  )}
                </li>
              ))}
            </ol>
          </section>
          <section className="space-y-5">
            <div>
              <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-3">Impact</h4>
              <p className="text-[13px] leading-snug text-ink">{report.impact.user_impact}</p>
              <div className="mt-2 flex flex-wrap gap-1.5 text-[11px]">
                <Badge>started {report.impact.started_at}</Badge>
                <Badge>detected {report.impact.detected_at}</Badge>
                {report.impact.affected_services.map((s) => (
                  <Badge key={s}>{s}</Badge>
                ))}
              </div>
            </div>
            <div>
              <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-3">Remediation</h4>
              <div className="space-y-2 text-[13px]">
                <div>
                  <div className="mb-1 text-[11px] text-ink-3">Immediate</div>
                  <ul className="space-y-1">
                    {report.remediation.immediate.map((r, i) => (
                      <li key={i} className="flex gap-2 text-ink">
                        <span className="text-crit">▸</span>
                        {r}
                      </li>
                    ))}
                  </ul>
                </div>
                <div>
                  <div className="mb-1 text-[11px] text-ink-3">Follow-up</div>
                  <ul className="space-y-1">
                    {report.remediation.follow_up.map((r, i) => (
                      <li key={i} className="flex gap-2 text-ink-2">
                        <span className="text-ink-3">▸</span>
                        {r}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>
            {report.ruled_out.length > 0 && (
              <div>
                <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-3">Ruled out</h4>
                <ul className="space-y-1.5 text-[12.5px]">
                  {report.ruled_out.map((r, i) => (
                    <li key={i} className="text-ink-2">
                      <span className="text-ink line-through decoration-ink-3/60">{r.hypothesis}</span> — {r.reason}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        </div>

        <section>
          <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-3">Evidence</h4>
          <div className="overflow-hidden rounded-lg border border-line">
            <table className="w-full text-[12.5px]">
              <tbody>
                {report.evidence.map((e, i) => (
                  <tr key={i} className="border-b border-line/60 last:border-0">
                    <td className="w-48 px-3 py-2 align-top">
                      <RefChip refId={e.ref} onOpen={onRef} valid={!invalid.has(e.ref)} />
                    </td>
                    <td className="px-3 py-2 text-ink-2">{e.why_it_matters}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </Card>
  );
}

function Check3({ ok, title, value, detail }: { ok: boolean; title: string; value: string; detail: string }) {
  return (
    <div className={`rounded-lg border p-3 ${ok ? "border-good/40 bg-good/5" : "border-crit/40 bg-crit/5"}`}>
      <div className="flex items-center gap-1.5 text-[11px] uppercase tracking-wide text-ink-3">
        {ok ? <ShieldCheck className="h-3.5 w-3.5 text-good" aria-label="pass" /> : <TriangleAlert className="h-3.5 w-3.5 text-crit" aria-label="fail" />}
        {title}
      </div>
      <div className="mt-1 font-mono text-lg text-ink">{value}</div>
      <div className="mt-0.5 text-[11.5px] leading-snug text-ink-2">{detail}</div>
    </div>
  );
}
