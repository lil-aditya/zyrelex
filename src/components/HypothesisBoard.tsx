"use client";

import { Scale, ShieldAlert, ShieldCheck, ShieldQuestion } from "lucide-react";
import type { HypothesisBoard as Board, SkepticVerdict } from "@/lib/agents/schemas";
import { Badge, ConfidenceBar, RefChip, cx } from "./ui";

export function HypothesisBoardView({
  board,
  source,
  verdicts,
  onRef,
}: {
  board?: Board;
  source?: "triage" | "synthesis";
  verdicts: Array<{ round: number; hypothesisId: string; verdict: SkepticVerdict }>;
  onRef: (r: string) => void;
}) {
  if (!board) return <p className="px-4 py-6 text-sm text-ink-3">Hypotheses appear once the commander has triaged the alert.</p>;
  return (
    <div className="space-y-3 p-4">
      <p className="text-[12.5px] leading-relaxed text-ink-2">{board.assessment}</p>
      {source === "triage" && <Badge>initial hypotheses — not yet tested</Badge>}
      <ul className="space-y-2">
        {board.hypotheses.map((h) => {
          const verdict = [...verdicts].reverse().find((v) => v.hypothesisId === h.id)?.verdict;
          const lead = h.id === board.leading_id && source === "synthesis";
          return (
            <li key={h.id} className={cx("fade-in rounded-lg border p-3", lead ? "border-accent/60 bg-accent/5" : h.status === "refuted" ? "border-line/60 opacity-60" : "border-line")}>
              <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
                <span className="font-mono text-[11px] text-ink-3">{h.id}</span>
                {lead && <Badge tone="accent">leading</Badge>}
                {h.status === "refuted" && <Badge tone="crit">refuted</Badge>}
                <Badge>{h.root_cause_service}</Badge>
                <Badge>{h.category.replace(/_/g, " ")}</Badge>
                {h.causal_change && <RefChip refId={h.causal_change} onOpen={onRef} />}
                {verdict && (
                  <Badge tone={verdict.verdict === "confirmed" ? "good" : verdict.verdict === "refuted" ? "crit" : "warn"}>
                    {verdict.verdict === "confirmed" ? <ShieldCheck className="h-3 w-3" /> : verdict.verdict === "refuted" ? <ShieldAlert className="h-3 w-3" /> : <ShieldQuestion className="h-3 w-3" />}
                    skeptic: {verdict.verdict}
                  </Badge>
                )}
              </div>
              <p className={cx("text-[13px] leading-snug", h.status === "refuted" ? "text-ink-2 line-through decoration-ink-3/50" : "text-ink")}>{h.statement}</p>
              {source === "synthesis" && (
                <div className="mt-2">
                  <ConfidenceBar value={h.confidence} tone={h.status === "refuted" ? "muted" : lead ? "accent" : "muted"} />
                </div>
              )}
              {(h.supporting_evidence.length > 0 || h.contradicting_evidence.length > 0) && (
                <div className="mt-2 space-y-1 text-[11px]">
                  {h.supporting_evidence.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1">
                      <span className="text-ink-3">for:</span>
                      {h.supporting_evidence.slice(0, 6).map((r) => (
                        <RefChip key={r} refId={r} onOpen={onRef} />
                      ))}
                    </div>
                  )}
                  {h.contradicting_evidence.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1">
                      <span className="text-ink-3">against:</span>
                      {h.contradicting_evidence.slice(0, 6).map((r) => (
                        <RefChip key={r} refId={r} onOpen={onRef} />
                      ))}
                    </div>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {verdicts.length > 0 && (
        <div className="space-y-2">
          {verdicts.map((v, i) => (
            <div key={i} className="rounded-lg border border-[#e24d8b]/40 bg-[#e24d8b]/5 p-3">
              <div className="mb-1 flex items-center gap-2 text-[12px] font-semibold text-ink">
                <Scale className="h-3.5 w-3.5 text-[#e24d8b]" aria-hidden /> Skeptic review · round {v.round} · {v.hypothesisId}:{" "}
                <span className={v.verdict.verdict === "confirmed" ? "text-[#7ee08a]" : v.verdict.verdict === "refuted" ? "text-[#ff9a9a]" : "text-warn"}>{v.verdict.verdict}</span>
              </div>
              <p className="text-[12px] leading-snug text-ink-2">{v.verdict.reasoning}</p>
              <ul className="mt-2 space-y-1">
                {v.verdict.checks.map((c, j) => (
                  <li key={j} className="text-[11.5px] text-ink-2">
                    <span className={c.outcome === "passed" ? "text-[#7ee08a]" : c.outcome === "failed" ? "text-[#ff9a9a]" : "text-warn"}>{c.outcome === "passed" ? "✓" : c.outcome === "failed" ? "✗" : "?"}</span> {c.question}{" "}
                    <span className="text-ink-3">— {c.result}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
