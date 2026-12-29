"use client";

import { useState } from "react";
import type { RunState } from "@/lib/client/run-state";
import { Tag, btn, cx, label } from "./ui";

const fmtDay = (ts: number) => new Date(ts).toISOString().slice(0, 10);

export function MemoryPanel({ memory }: { memory?: RunState["memory"] }) {
  if (!memory) return null;
  const { matches, searched, storedAs } = memory;
  return (
    <section className="fade-in mt-4 rounded-md border border-line bg-surface-1" aria-label="Incident memory">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-5 py-2.5">
        <span className={label}>Incident memory</span>
        <span className="text-[12px] text-ink-3">
          {matches.length ? `${matches.length} similar of ${searched} past incidents` : `no close match among ${searched} past incidents`}
        </span>
        {storedAs && <Review caseId={storedAs} />}
      </header>
      {matches.length === 0 ? (
        <p className="px-5 py-3 text-[13px] text-ink-2">Nothing on record looks like this. Once the report is verified, this incident is remembered for next time.</p>
      ) : (
        <ul className="divide-y divide-line">
          {matches.map((m) => (
            <li key={m.id} className="grid gap-3 px-5 py-3 md:grid-cols-[150px_minmax(0,1fr)]">
              <div>
                <div className="font-mono text-[11.5px] text-ink">{m.id}</div>
                <div className="mt-1 flex items-center gap-2">
                  <div className="h-[3px] w-16 overflow-hidden rounded-full bg-surface-3">
                    <div className={cx("h-full rounded-full", m.strength === "strong" ? "bg-ink" : "bg-ink-3")} style={{ width: `${Math.round(m.score * 100)}%` }} />
                  </div>
                  <span className="font-mono text-[10.5px] tabular-nums text-ink-3">{Math.round(m.score * 100)}%</span>
                </div>
                <div className="mt-1 font-mono text-[10.5px] text-ink-3">{fmtDay(m.incidentAt)}</div>
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[13.5px] font-medium text-ink">{m.title}</span>
                  <Tag tone={m.strength === "strong" ? "ink" : "neutral"}>{m.strength} match</Tag>
                  {m.confirmed && <Tag tone="good">confirmed by on-call</Tag>}
                </div>
                <p className="mt-1 text-[12.5px] leading-snug text-ink-2">
                  Root cause then: <span className="font-mono text-ink">{m.diagnosis.service}</span> · {m.diagnosis.category.replace(/_/g, " ")}
                  {m.diagnosis.triggerKind ? ` · triggered by a ${m.diagnosis.triggerKind.replace("_", " ")}` : ""}
                  {m.remediation ? (
                    <>
                      {" "}
                      · {m.remediation.outcome === "resolved" ? "fixed by" : "tried"} <span className="text-ink">{m.remediation.label}</span> ({m.remediation.outcome.replace("_", " ")})
                    </>
                  ) : null}
                </p>
                {(m.shared.anomalies.length > 0 || m.shared.signatures.length > 0) && (
                  <p className="mt-1.5 truncate font-mono text-[10.5px] text-ink-3" title={[...m.shared.anomalies, ...m.shared.signatures].join("\n")}>
                    shared: {[...m.shared.anomalies.slice(0, 3), ...m.shared.signatures.slice(0, 1).map((s) => `"${s.split("|")[1]?.slice(0, 48)}"`)].join(" · ")}
                  </p>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {matches.length > 0 && (
        <p className="border-t border-line px-5 py-2 text-[11.5px] text-ink-3">Precedents are given to the agents as hypotheses to test, never as evidence. Every claim in this report still has to resolve against this incident&rsquo;s telemetry.</p>
      )}
    </section>
  );
}

/** On-call verdict on this run's diagnosis, which shapes what future runs recall. */
function Review({ caseId }: { caseId: string }) {
  const [verdict, setVerdict] = useState<"confirmed" | "rejected" | null>(null);
  const [busy, setBusy] = useState(false);
  const send = async (v: "confirmed" | "rejected") => {
    setBusy(true);
    try {
      const res = await fetch("/api/memory/review", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ caseId, verdict: v }) });
      if (res.ok) setVerdict(v);
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="ml-auto flex flex-wrap items-center gap-2">
      <span className="font-mono text-[11px] text-good">saved as {caseId}</span>
      {verdict ? (
        <span className="text-[12px] text-ink-2">{verdict === "confirmed" ? "Confirmed: future runs see it as a verified precedent" : "Rejected: it will never be recalled"}</span>
      ) : (
        <>
          <span className="text-[12px] text-ink-3">Was this diagnosis right?</span>
          <button disabled={busy} onClick={() => void send("confirmed")} className={btn("secondary", "sm")}>
            Confirm
          </button>
          <button disabled={busy} onClick={() => void send("rejected")} className={btn("ghost", "sm")}>
            Reject
          </button>
        </>
      )}
    </span>
  );
}
