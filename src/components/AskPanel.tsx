"use client";

import { ArrowRight } from "lucide-react";
import { useState } from "react";
import type { AskResult } from "@/lib/orchestrator/ask";
import { Panel, RefChip, Tag, btn, cx } from "./ui";

const SUGGESTIONS = ["Why isn't the most recent deploy the cause?", "What if we just restart the affected service?", "What signal would have warned us earliest?"];

interface Exchange {
  question: string;
  result?: AskResult;
  error?: string;
}

/** Follow-up questions about a finished investigation, answered with tools and checked citations. */
export function AskPanel({ scenario, context, onRef }: { scenario: { scenarioId: string; seed: number }; context: string; onRef: (r: string) => void }) {
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState<Exchange[]>([]);

  const ask = async (question: string) => {
    const text = question.trim();
    if (text.length < 3 || busy) return;
    setBusy(true);
    setQ("");
    setLog((l) => [...l, { question: text }]);
    try {
      const apiKey = sessionStorage.getItem("warroom.apiKey") || undefined;
      const res = await fetch("/api/ask", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...scenario, question: text, context, ...(apiKey ? { apiKey } : {}) }) });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error ?? `HTTP ${res.status}`);
      setLog((l) => l.map((x, i) => (i === l.length - 1 ? { ...x, result: j as AskResult } : x)));
    } catch (e) {
      setLog((l) => l.map((x, i) => (i === l.length - 1 ? { ...x, error: e instanceof Error ? e.message : String(e) } : x)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel title="Ask the war room" meta="Follow-up questions, answered with the same tools; citations are checked like the report's" className="mt-10">
      <div className="space-y-4 px-5 py-5 lg:px-6">
        {log.map((x, i) => (
          <div key={i} className="fade-in">
            <p className="text-[13.5px] font-medium text-ink">{x.question}</p>
            {!x.result && !x.error && <p className="mt-1.5 animate-pulse text-[13px] text-ink-3">Checking the telemetry…</p>}
            {x.error && <p className="mt-1.5 text-[13px] text-crit">{x.error}</p>}
            {x.result && (
              <div className="mt-1.5">
                <p className="max-w-[95ch] text-[13.5px] leading-relaxed text-ink-2">{x.result.answer}</p>
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  {x.result.verified.map((r) => (
                    <RefChip key={r} refId={r} onOpen={onRef} />
                  ))}
                  {x.result.unverified.map((r) => (
                    <RefChip key={r} refId={r} valid={false} />
                  ))}
                  {x.result.unverified.length > 0 && <Tag tone="crit">{x.result.unverified.length} citation(s) not found in the telemetry</Tag>}
                  <span className="font-mono text-[10.5px] text-ink-3">
                    {Math.round(x.result.confidence * 100)}% confident · {x.result.tools.length} tool call{x.result.tools.length === 1 ? "" : "s"}
                    {x.result.tools.length ? ` (${[...new Set(x.result.tools.map((t) => t.tool))].join(", ")})` : ""} · {x.result.llmCalls} model call{x.result.llmCalls === 1 ? "" : "s"}
                  </span>
                </div>
              </div>
            )}
          </div>
        ))}
        <div className="flex flex-wrap gap-2">
          {SUGGESTIONS.map((s) => (
            <button key={s} disabled={busy} onClick={() => void ask(s)} className={cx(btn("secondary", "sm"), "font-normal")}>
              {s}
            </button>
          ))}
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void ask(q);
          }}
          className="flex gap-2"
        >
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            maxLength={400}
            placeholder="Ask anything about this incident…"
            aria-label="Question for the war room"
            className="w-full rounded-[5px] border border-line-strong bg-surface-1 px-3 py-2 text-[13px] text-ink outline-none placeholder:text-ink-3 focus:border-ink"
          />
          <button type="submit" disabled={busy || q.trim().length < 3} className={btn("primary")}>
            Ask <ArrowRight className="h-3.5 w-3.5" aria-hidden />
          </button>
        </form>
      </div>
    </Panel>
  );
}
