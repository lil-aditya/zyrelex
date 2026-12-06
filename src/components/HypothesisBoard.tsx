"use client";

import type { HypothesisBoard as Board, SkepticVerdict } from "@/lib/agents/schemas";
import { Meter, RefChip, RoleMark, Tag, cx, label } from "./ui";

const VERDICT_TONE = { confirmed: "good", refuted: "crit" } as const;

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
  if (!board) return <p className="px-4 py-8 text-[13px] text-ink-3">Hypotheses appear once the commander has triaged the alert.</p>;
  return (
    <div className="p-4">
      <p className="text-[13px] leading-relaxed text-ink-2">{board.assessment}</p>
      <ol className="mt-4 space-y-2.5">
        {board.hypotheses.map((h) => {
          const verdict = [...verdicts].reverse().find((v) => v.hypothesisId === h.id)?.verdict;
          const lead = h.id === board.leading_id && source === "synthesis";
          const refuted = h.status === "refuted";
          return (
            <li key={h.id} className={cx("fade-in rounded-[5px] border p-3.5", lead ? "border-ink shadow-[inset_0_0_0_0.5px_var(--text-primary)]" : "border-line", refuted && "opacity-60")}>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="mr-0.5 font-mono text-[11px] text-ink-3">{h.id}</span>
                {lead && <Tag tone="ink">Leading</Tag>}
                {refuted && <Tag tone="crit">Refuted</Tag>}
                {verdict && <Tag tone={VERDICT_TONE[verdict.verdict as keyof typeof VERDICT_TONE] ?? "warn"}>skeptic: {verdict.verdict}</Tag>}
              </div>
              <p className={cx("mt-2 text-[13.5px] leading-snug", refuted ? "text-ink-2 line-through decoration-ink-3/60" : "text-ink")}>{h.statement}</p>
              <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[11px] text-ink-3">
                <span className="text-ink-2">{h.root_cause_service}</span>
                <span>·</span>
                <span>{h.category.replace(/_/g, " ")}</span>
                {h.causal_change && (
                  <>
                    <span>·</span>
                    <RefChip refId={h.causal_change} onOpen={onRef} />
                  </>
                )}
              </div>
              {source === "synthesis" && (
                <div className="mt-3">
                  <Meter value={h.confidence} tone={lead && !refuted ? "ink" : "muted"} />
                </div>
              )}
              {(h.supporting_evidence.length > 0 || h.contradicting_evidence.length > 0) && (
                <div className="mt-3 space-y-1.5">
                  {h.supporting_evidence.length > 0 && <EvidenceRow name="for" refs={h.supporting_evidence} onRef={onRef} />}
                  {h.contradicting_evidence.length > 0 && <EvidenceRow name="against" refs={h.contradicting_evidence} onRef={onRef} />}
                </div>
              )}
            </li>
          );
        })}
      </ol>
      {verdicts.length > 0 && (
        <div className="mt-6 border-t border-line pt-4">
          <h3 className={label}>Skeptic review</h3>
          <div className="mt-3 space-y-5">
            {verdicts.map((v, i) => (
              <div key={i} className="fade-in">
                <div className="flex flex-wrap items-center gap-2">
                  <RoleMark role="skeptic" />
                  <span className="text-[12.5px] font-medium text-ink">
                    Round {v.round} · {v.hypothesisId}
                  </span>
                  <Tag tone={VERDICT_TONE[v.verdict.verdict as keyof typeof VERDICT_TONE] ?? "warn"}>{v.verdict.verdict}</Tag>
                </div>
                <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-2">{v.verdict.reasoning}</p>
                <ul className="mt-2 space-y-1.5">
                  {v.verdict.checks.map((c, j) => (
                    <li key={j} className="grid grid-cols-[14px_minmax(0,1fr)] gap-1.5 text-[12px] leading-snug">
                      <span className={cx("font-mono", c.outcome === "passed" ? "text-good" : c.outcome === "failed" ? "text-crit" : "text-warn")} aria-label={c.outcome}>
                        {c.outcome === "passed" ? "✓" : c.outcome === "failed" ? "✕" : "?"}
                      </span>
                      <span>
                        <span className="text-ink">{c.question}</span> <span className="text-ink-3">{c.result}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function EvidenceRow({ name, refs, onRef }: { name: string; refs: string[]; onRef: (r: string) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-1">
      <span className="w-[52px] font-mono text-[10.5px] text-ink-3">{name}</span>
      {refs.slice(0, 6).map((r) => (
        <RefChip key={r} refId={r} onOpen={onRef} />
      ))}
    </div>
  );
}
