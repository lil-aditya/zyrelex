"use client";

import { ChevronRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { AgentState, Step } from "@/lib/client/run-state";
import { ROLE_META, RefChip, RoleMark, Status, cx, fmtDuration } from "./ui";

function argText(args: Record<string, unknown>) {
  return Object.entries(args)
    .map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`)
    .join(", ");
}

function ToolStep({ step, onRef }: { step: Extract<Step, { kind: "tool" }>; onRef: (r: string) => void }) {
  const [open, setOpen] = useState(false);
  const r = step.result;
  return (
    <li className="fade-in">
      <button type="button" onClick={() => setOpen((o) => !o)} className="flex w-full items-start gap-2.5 rounded-[4px] px-2 py-1.5 text-left hover:bg-surface-2/70" aria-expanded={open}>
        <span
          className={cx("mt-[6px] h-[5px] w-[5px] shrink-0 rounded-[1px]", !r ? "blink bg-live" : r.ok ? "bg-ink-3" : "bg-crit")}
          aria-label={!r ? "running" : r.ok ? "ok" : "error"}
        />
        <div className="min-w-0 flex-1">
          <div className="truncate font-mono text-[11.5px]">
            <span className="text-ink">{step.tool}</span>
            <span className="text-ink-3">({argText(step.args)})</span>
            {r?.cached && <span className="ml-1.5 text-live">cached</span>}
          </div>
          {r && <div className={cx("mt-0.5 text-[12px] leading-snug", r.ok ? "text-ink-2" : "text-crit")}>{r.summary}</div>}
        </div>
        {r && <ChevronRight className={cx("mt-[2px] h-3.5 w-3.5 shrink-0 text-ink-3 transition-transform", open && "rotate-90")} aria-hidden />}
      </button>
      {open && r && (
        <div className="pb-2 pl-[26px] pr-2 pt-1">
          {r.refs.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-1">
              {r.refs.slice(0, 12).map((ref) => (
                <RefChip key={ref} refId={ref} onOpen={onRef} />
              ))}
            </div>
          )}
          <pre className="scroll-thin max-h-72 overflow-auto rounded-[4px] border border-line bg-surface-2/70 p-2.5 font-mono text-[10.5px] leading-relaxed text-ink-2">{JSON.stringify(r.output, null, 2)}</pre>
        </div>
      )}
    </li>
  );
}

export function AgentCard({ agent, onRef }: { agent: AgentState; onRef: (r: string) => void }) {
  const meta = ROLE_META[agent.role];
  const listRef = useRef<HTMLOListElement>(null);
  useEffect(() => {
    if (agent.status === "running") listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
  }, [agent.steps.length, agent.status]);
  const tools = agent.steps.filter((s) => s.kind === "tool").length;
  const name = agent.id.includes("synthesis") ? "Commander · synthesis" : agent.id.includes("followup") ? "Commander · follow-up" : meta.label;

  return (
    <article className={cx("fade-in flex min-h-0 flex-col rounded-md border bg-surface-1 transition-colors", agent.status === "running" ? "border-live/40" : agent.status === "failed" ? "border-crit/40" : "border-line")}>
      <header className="border-b border-line px-4 py-3">
        <div className="flex items-center gap-2">
          <RoleMark role={agent.role} />
          <h3 className="truncate text-[13px] font-semibold text-ink">{name}</h3>
          {agent.round > 1 && <span className="font-mono text-[10.5px] text-ink-3">round {agent.round}</span>}
          <span className="ml-auto shrink-0">
            <Status status={agent.status} />
          </span>
        </div>
        <p className="mt-1.5 line-clamp-2 text-[12.5px] leading-snug text-ink-2" title={agent.objective}>
          {agent.objective}
        </p>
        <p className="mt-1.5 font-mono text-[10.5px] text-ink-3">
          {tools} tool call{tools === 1 ? "" : "s"}
          {agent.finishedAt ? ` · ${fmtDuration(agent.finishedAt - agent.startedAt)}` : ""}
        </p>
      </header>
      {agent.steps.length > 0 && (
        <ol ref={listRef} className="scroll-thin max-h-72 space-y-0.5 overflow-y-auto px-2 py-2">
          {agent.steps.map((s, i) =>
            s.kind === "thought" ? (
              <li key={i} className="fade-in mx-2 my-1.5 border-l border-line-strong pl-3 text-[12.5px] leading-snug text-ink-2">
                {s.text}
              </li>
            ) : (
              <ToolStep key={s.callId + i} step={s} onRef={onRef} />
            ),
          )}
        </ol>
      )}
      {(agent.summary || agent.error) && agent.status !== "running" && (
        <footer className="mt-auto border-t border-line px-4 py-3 text-[12.5px] leading-snug">
          {agent.error ? <span className="text-crit">{agent.error}</span> : <span className="text-ink">{agent.summary}</span>}
          {agent.status === "done" && agent.role !== "commander" && agent.role !== "scribe" && <FindingsList output={agent.output} onRef={onRef} />}
        </footer>
      )}
      {agent.status === "running" && agent.steps.length === 0 && (
        <div className="flex items-center gap-2 px-4 py-3 text-[12px] text-ink-3">
          <span className="blink h-[5px] w-[5px] rounded-[1px] bg-live" aria-hidden /> thinking
        </div>
      )}
    </article>
  );
}

function FindingsList({ output, onRef }: { output: unknown; onRef: (r: string) => void }) {
  const o = output as { findings?: Array<{ claim: string; evidence: string[]; significance: string }>; checks?: Array<{ question: string; result: string; evidence: string[]; outcome: string }> } | undefined;
  const items = o?.findings?.map((f) => ({ text: f.claim, refs: f.evidence, tag: f.significance })) ?? o?.checks?.map((c) => ({ text: `${c.question} → ${c.result}`, refs: c.evidence, tag: c.outcome })) ?? [];
  if (!items.length) return null;
  return (
    <ul className="mt-3 space-y-2.5">
      {items.map((f, i) => (
        <li key={i} className="grid grid-cols-[52px_minmax(0,1fr)] gap-2">
          <span
            className={cx(
              "mt-[2px] font-mono text-[10px] uppercase tracking-[0.04em]",
              f.tag === "high" || f.tag === "failed" ? "text-crit" : f.tag === "passed" ? "text-good" : "text-ink-3",
            )}
          >
            {f.tag}
          </span>
          <div className="min-w-0">
            <div className="text-ink-2">{f.text}</div>
            {f.refs.length > 0 && (
              <div className="mt-1.5 flex flex-wrap gap-1">
                {f.refs.map((r) => (
                  <RefChip key={r} refId={r} onOpen={onRef} />
                ))}
              </div>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}
