"use client";

import { Check, Copy, Download } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { RunState } from "@/lib/client/run-state";
import { Meter, RefChip, RuleHeading, Tag, btn, label } from "./ui";

/** Literal class names, so Tailwind keeps them. */
const COLS: Record<number, string> = { 3: "lg:grid-cols-3", 4: "lg:grid-cols-4", 5: "lg:grid-cols-5" };

export function ReportView({ state, onRef }: { state: RunState; onRef: (r: string) => void }) {
  const [copied, setCopied] = useState(false);
  if (!state.report) return null;
  const { report, verification: v, markdown, degraded } = state.report;
  const coherence = state.remediation?.coherence;
  const invalid = new Set(v.invalidRefs);
  const rc = report.root_cause;

  const download = (name: string, content: string, type: string) => {
    const url = URL.createObjectURL(new Blob([content], { type }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section className="fade-in mt-10 rounded-md border border-line bg-surface-1" aria-label="Incident report">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line px-5 py-2.5 lg:px-10">
        <span className={label}>Postmortem draft</span>
        {state.runId && <span className="font-mono text-[11px] text-ink-3">{state.runId}</span>}
        <div className="ml-auto flex gap-2">
          <button
            type="button"
            onClick={async () => {
              await navigator.clipboard.writeText(markdown);
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            }}
            className={btn("secondary", "sm")}
          >
            {copied ? <Check className="h-3.5 w-3.5" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />} {copied ? "Copied" : "Copy markdown"}
          </button>
          <button type="button" onClick={() => download(`postmortem-${state.runId ?? "run"}.md`, markdown, "text/markdown")} className={btn("secondary", "sm")}>
            <Download className="h-3.5 w-3.5" aria-hidden /> .md
          </button>
        </div>
      </header>

      <div className="px-5 py-8 lg:px-10 lg:py-10">
        {degraded && (
          <p className="mb-6 rounded-[5px] border border-warn/30 bg-warn/[0.06] px-3.5 py-2.5 text-[12.5px] text-warn">
            The scribe agent was unavailable, so this report was assembled deterministically from the hypothesis board.
          </p>
        )}

        <div className="grid gap-10 lg:grid-cols-12">
          <div className="lg:col-span-8">
            <h2 className="font-serif text-[28px] font-[420] leading-[1.15] tracking-[-0.012em] text-ink sm:text-[32px]">{report.title}</h2>
            <p className="mt-4 max-w-[72ch] text-[15px] leading-[1.7] text-ink-2">{report.summary}</p>
          </div>
          <dl className="self-start border-t border-line text-[13px] lg:col-span-4">
            <Fact name="Root cause">
              <span className="font-mono text-[12.5px] font-medium text-crit">{rc.service}</span>
            </Fact>
            <Fact name="Category">{rc.category.replace(/_/g, " ")}</Fact>
            <Fact name="Trigger">{rc.causal_change ? <RefChip refId={rc.causal_change} onOpen={onRef} valid={!invalid.has(rc.causal_change)} /> : <span className="text-ink-2">none claimed</span>}</Fact>
            <Fact name="Severity">
              <span className="font-mono text-[12.5px]">{report.severity}</span>
            </Fact>
            <Fact name="Confidence">
              <div className="w-[170px]">
                <Meter value={report.confidence} />
              </div>
            </Fact>
          </dl>
        </div>

        <RuleHeading className="mt-12">Checked by code, not by a model</RuleHeading>
        <div className={`mt-4 grid gap-px overflow-hidden rounded-[5px] border border-line bg-line sm:grid-cols-2 ${COLS[3 + (v.counterfactual ? 1 : 0) + (coherence ? 1 : 0)]}`}>
          <Verdict
            state={v.invalidRefs.length === 0 ? "pass" : "fail"}
            title="Citations resolve"
            value={`${v.validRefs}/${v.citedRefs}`}
            detail={v.invalidRefs.length ? `Not found in the telemetry: ${v.invalidRefs.join(", ")}` : "Every cited reference exists in the telemetry."}
          />
          <Verdict state={v.groundedness >= 0.8 ? "pass" : "fail"} title="Groundedness" value={`${Math.round(v.groundedness * 100)}%`} detail="Timeline and evidence claims backed by at least one valid reference." />
          <Verdict
            state={v.causality.status === "violation" ? "fail" : v.causality.status === "ok" ? "pass" : "na"}
            title="Cause precedes effect"
            value={v.causality.status === "ok" ? "OK" : v.causality.status === "violation" ? "Violation" : "N/A"}
            detail={v.causality.detail}
          />
          {v.counterfactual && (
            <Verdict
              state={v.counterfactual.status === "consistent" ? "pass" : "fail"}
              title="Undoing it fixes it"
              value={v.counterfactual.status === "consistent" ? "Yes" : "No"}
              detail={v.counterfactual.detail}
            />
          )}
          {coherence && (
            <Verdict
              state={coherence.status === "coherent" ? "pass" : "fail"}
              title="The fix acts on it"
              value={coherence.status === "coherent" ? "Yes" : coherence.status === "incoherent" ? "No" : "No fix"}
              detail={coherence.detail}
            />
          )}
        </div>

        <RuleHeading className="mt-12">Causal chain</RuleHeading>
        <ol className="mt-4 grid gap-px overflow-hidden rounded-[5px] border border-line bg-line" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))" }}>
          {rc.mechanism.map((m, i) => (
            <li key={i} className="bg-surface-1 p-4">
              <span className="font-mono text-[11px] tabular-nums text-ink-3">
                {String(i + 1).padStart(2, "0")}
                {i < rc.mechanism.length - 1 ? "  →" : ""}
              </span>
              <p className="mt-2 text-[13px] leading-snug text-ink">{m}</p>
            </li>
          ))}
        </ol>
        <p className="mt-4 max-w-[90ch] text-[13.5px] leading-relaxed text-ink-2">{rc.description}</p>

        <div className="mt-12 grid gap-12 lg:grid-cols-2">
          <section>
            <RuleHeading>Timeline · UTC</RuleHeading>
            <ol className="mt-2 divide-y divide-line">
              {report.timeline.map((t, i) => (
                <li key={i} className="grid grid-cols-[64px_minmax(0,1fr)] gap-3 py-3">
                  <span className="pt-[1px] font-mono text-[12px] tabular-nums text-ink-3">{t.time}</span>
                  <div>
                    <div className="text-[13.5px] leading-snug text-ink">{t.event}</div>
                    {t.evidence.length > 0 && (
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        {t.evidence.map((r) => (
                          <RefChip key={r} refId={r} onOpen={onRef} valid={!invalid.has(r)} />
                        ))}
                      </div>
                    )}
                  </div>
                </li>
              ))}
            </ol>
          </section>

          <div className="space-y-10">
            <section>
              <RuleHeading>Impact</RuleHeading>
              <p className="mt-3 text-[13.5px] leading-relaxed text-ink">{report.impact.user_impact}</p>
              <dl className="mt-3 grid grid-cols-[88px_minmax(0,1fr)] gap-y-1.5 font-mono text-[12px]">
                <dt className="text-ink-3">started</dt>
                <dd className="text-ink-2">{report.impact.started_at}</dd>
                <dt className="text-ink-3">detected</dt>
                <dd className="text-ink-2">{report.impact.detected_at}</dd>
                <dt className="text-ink-3">affected</dt>
                <dd className="text-ink-2">{report.impact.affected_services.join(", ")}</dd>
              </dl>
            </section>
            <section>
              <RuleHeading>Remediation</RuleHeading>
              <h4 className="mt-3 text-[12.5px] font-semibold text-ink">Now</h4>
              <ul className="mt-1.5 space-y-1.5">
                {report.remediation.immediate.map((r, i) => (
                  <Item key={i}>{r}</Item>
                ))}
              </ul>
              <h4 className="mt-4 text-[12.5px] font-semibold text-ink">Follow-up</h4>
              <ul className="mt-1.5 space-y-1.5">
                {report.remediation.follow_up.map((r, i) => (
                  <Item key={i} muted>
                    {r}
                  </Item>
                ))}
              </ul>
            </section>
            {report.ruled_out.length > 0 && (
              <section>
                <RuleHeading>Ruled out</RuleHeading>
                <ul className="mt-3 space-y-2.5 text-[13px] leading-snug">
                  {report.ruled_out.map((r, i) => (
                    <li key={i}>
                      <span className="text-ink line-through decoration-ink-3/60">{r.hypothesis}</span>
                      <span className="text-ink-2">. {r.reason}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        </div>

        <RuleHeading className="mt-12">Evidence</RuleHeading>
        <table className="mt-2 w-full text-[13px]">
          <tbody className="divide-y divide-line">
            {report.evidence.map((e, i) => (
              <tr key={i}>
                <td className="w-44 py-2.5 pr-4 align-top">
                  <RefChip refId={e.ref} onOpen={onRef} valid={!invalid.has(e.ref)} />
                </td>
                <td className="py-2.5 leading-snug text-ink-2">{e.why_it_matters}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="flex min-h-10 items-center justify-between gap-4 border-b border-line py-2">
      <dt className="text-ink-3">{name}</dt>
      <dd className="flex min-w-0 justify-end text-right text-ink">{children}</dd>
    </div>
  );
}

function Verdict({ state, title, value, detail }: { state: "pass" | "fail" | "na"; title: string; value: string; detail: string }) {
  return (
    <div className="bg-surface-1 p-4">
      <div className="flex items-center justify-between gap-3">
        <span className="text-[12.5px] font-medium text-ink">{title}</span>
        <Tag tone={state === "pass" ? "good" : state === "fail" ? "crit" : "muted"}>{state === "pass" ? "pass" : state === "fail" ? "fail" : "n/a"}</Tag>
      </div>
      <div className="mt-2.5 font-mono text-[22px] tabular-nums text-ink">{value}</div>
      <p className="mt-1 text-[12px] leading-snug text-ink-2">{detail}</p>
    </div>
  );
}

function Item({ children, muted }: { children: ReactNode; muted?: boolean }) {
  return (
    <li className="grid grid-cols-[12px_minmax(0,1fr)] gap-2 text-[13px] leading-snug">
      <span className="mt-[7px] h-[5px] w-[5px] rounded-[1px] bg-ink-3" aria-hidden />
      <span className={muted ? "text-ink-2" : "text-ink"}>{children}</span>
    </li>
  );
}
