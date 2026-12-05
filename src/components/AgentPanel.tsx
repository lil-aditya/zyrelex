"use client";

import { ChevronRight, CircleX, LoaderCircle, Wrench } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { AgentState, Step } from "@/lib/client/run-state";
import { ROLE_META, RefChip, StatusPill, cx, fmtDuration } from "./ui";

function argText(args: Record<string, unknown>) {
  return Object.entries(args)
    .map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`)
    .join(", ");
}

function ToolStep({ step, onRef }: { step: Extract<Step, { kind: "tool" }>; onRef: (r: string) => void }) {
  const [open, setOpen] = useState(false);
  const r = step.result;
  return (
    <li className="fade-in rounded-md border border-line/70 bg-surface-2/60">
      <button type="button" onClick={() => setOpen((o) => !o)} className="flex w-full items-start gap-2 px-2 py-1.5 text-left" aria-expanded={open}>
        <ChevronRight className={cx("mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-3 transition-transform", open && "rotate-90")} aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 font-mono text-[11.5px]">
            {!r ? <LoaderCircle className="h-3 w-3 animate-spin text-accent" aria-label="running" /> : r.ok ? <Wrench className="h-3 w-3 text-ink-3" aria-hidden /> : <CircleX className="h-3 w-3 text-crit" aria-label="error" />}
            <span className="text-ink">{step.tool}</span>
            <span className="truncate text-ink-3">({argText(step.args)})</span>
          </div>
          {r && <div className={cx("mt-0.5 text-[11.5px] leading-snug", r.ok ? "text-ink-2" : "text-[#ff9a9a]")}>{r.summary}</div>}
        </div>
      </button>
      {open && r && (
        <div className="border-t border-line/70 px-2 py-2">
          {r.refs.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-1">
              {r.refs.slice(0, 12).map((ref) => (
                <RefChip key={ref} refId={ref} onOpen={onRef} />
              ))}
            </div>
          )}
          <pre className="scroll-thin max-h-72 overflow-auto rounded bg-bg p-2 font-mono text-[10.5px] leading-relaxed text-ink-2">{JSON.stringify(r.output, null, 2)}</pre>
        </div>
      )}
    </li>
  );
}

export function AgentCard({ agent, onRef }: { agent: AgentState; onRef: (r: string) => void }) {
  const meta = ROLE_META[agent.role];
  const Icon = meta.icon;
  const listRef = useRef<HTMLOListElement>(null);
  useEffect(() => {
    if (agent.status === "running") listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
  }, [agent.steps.length, agent.status]);
  const tools = agent.steps.filter((s) => s.kind === "tool").length;
  const label = agent.id.includes("synthesis") ? "Commander · synthesis" : agent.id.includes("followup") ? "Commander · follow-up" : meta.label;

  return (
    <article className={cx("fade-in flex min-h-0 flex-col rounded-xl border bg-surface-1", agent.status === "running" ? "border-accent/50" : agent.status === "failed" ? "border-crit/40" : "border-line")}>
      <header className="flex items-start gap-2.5 border-b border-line px-3 py-2.5">
        <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg" style={{ background: `${meta.color}22`, color: meta.color }}>
          <Icon className="h-4 w-4" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-ink">{label}</h3>
            {agent.round > 1 && <span className="rounded bg-surface-3 px-1 text-[10px] text-ink-2">round {agent.round}</span>}
            <StatusPill status={agent.status} />
            <span className="ml-auto text-[11px] text-ink-3">
              {tools} tool call{tools === 1 ? "" : "s"}
              {agent.finishedAt ? ` · ${fmtDuration(agent.finishedAt - agent.startedAt)}` : ""}
            </span>
          </div>
          <p className="mt-0.5 line-clamp-2 text-[12px] text-ink-2" title={agent.objective}>
            {agent.objective}
          </p>
        </div>
      </header>
      {agent.steps.length > 0 && (
        <ol ref={listRef} className="scroll-thin max-h-64 space-y-1.5 overflow-y-auto px-3 py-2">
          {agent.steps.map((s, i) =>
            s.kind === "thought" ? (
              <li key={i} className="fade-in border-l-2 pl-2 text-[12px] italic leading-snug text-ink-2" style={{ borderColor: `${meta.color}88` }}>
                {s.text}
              </li>
            ) : (
              <ToolStep key={s.callId + i} step={s} onRef={onRef} />
            ),
          )}
        </ol>
      )}
      {(agent.summary || agent.error) && agent.status !== "running" && (
        <footer className="border-t border-line px-3 py-2 text-[12px] leading-snug">
          {agent.error ? <span className="text-[#ff9a9a]">{agent.error}</span> : <span className="text-ink">{agent.summary}</span>}
          {agent.status === "done" && agent.role !== "commander" && agent.role !== "scribe" && <FindingsList output={agent.output} onRef={onRef} />}
        </footer>
      )}
      {agent.status === "running" && agent.steps.length === 0 && (
        <div className="flex items-center gap-2 px-3 py-3 text-[12px] text-ink-3">
          <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden /> thinking…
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
    <ul className="mt-2 space-y-1.5">
      {items.map((f, i) => (
        <li key={i} className="flex gap-2">
          <span
            className={cx(
              "mt-0.5 h-fit shrink-0 rounded px-1 text-[10px] uppercase",
              f.tag === "high" || f.tag === "failed" ? "bg-crit/15 text-[#ff9a9a]" : f.tag === "passed" ? "bg-good/15 text-[#7ee08a]" : "bg-surface-3 text-ink-2",
            )}
          >
            {f.tag}
          </span>
          <div className="min-w-0">
            <div className="text-ink-2">{f.text}</div>
            <div className="mt-1 flex flex-wrap gap-1">
              {f.refs.map((r) => (
                <RefChip key={r} refId={r} onOpen={onRef} />
              ))}
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}
