"use client";

import { Bot, Download, Network, RotateCcw, Siren, Square, TriangleAlert, Zap } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { RunState } from "@/lib/client/run-state";
import type { Phase, RunEvent } from "@/lib/orchestrator/events";
import type { EvidenceItem } from "@/lib/telemetry/store";
import { AgentCard } from "./AgentPanel";
import { EvidenceDrawer } from "./EvidenceDrawer";
import { HypothesisBoardView } from "./HypothesisBoard";
import { ReportView } from "./ReportView";
import { TopologyMap } from "./TopologyMap";
import { Badge, Card, StatusPill, cx, fmtDuration, fmtNum, fmtTime } from "./ui";

const PHASES: Array<{ id: Phase; label: string }> = [
  { id: "triage", label: "Triage" },
  { id: "investigate", label: "Investigate" },
  { id: "synthesize", label: "Synthesize" },
  { id: "challenge", label: "Challenge" },
  { id: "report", label: "Report" },
];

export function RunView({
  state,
  events,
  replay,
  initialRef,
  onStop,
  onReset,
}: {
  state: RunState;
  events: RunEvent[];
  replay?: boolean;
  initialRef?: string | null;
  onStop?: () => void;
  onReset: () => void;
}) {
  const [openRef, setOpenRef] = useState<string | null>(initialRef ?? null);
  const [fetched, setFetched] = useState<Record<string, EvidenceItem | null>>({});
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (state.status !== "running") return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [state.status]);

  const evidence = useMemo(() => state.report?.evidence ?? {}, [state.report]);
  const onRef = useCallback((ref: string) => setOpenRef(ref), []);
  const src = state.source;
  const needsFetch = Boolean(openRef && !evidence[openRef] && !(openRef in fetched) && src?.kind === "scenario");
  useEffect(() => {
    if (!needsFetch || !openRef || src?.kind !== "scenario") return;
    const ref = openRef;
    fetch(`/api/evidence?scenario=${encodeURIComponent(src.scenarioId)}&seed=${src.seed}&ref=${encodeURIComponent(ref)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((item: EvidenceItem | null) => setFetched((f) => ({ ...f, [ref]: item })))
      .catch(() => setFetched((f) => ({ ...f, [ref]: null })));
  }, [needsFetch, openRef, src]);

  const elapsed = state.durationMs ?? (state.startedAt ? (state.status === "running" && !replay ? now : state.lastAt ?? now) - state.startedAt : 0);
  const agents = state.agentOrder.map((id) => state.agents[id]).filter(Boolean);
  const rootCause = state.report?.report.root_cause.service;
  const phaseIdx = state.phase ? PHASES.findIndex((p) => p.id === state.phase) : -1;
  const done = state.status !== "running";

  const downloadEvents = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify({ events }, null, 2)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `warroom-run-${state.runId ?? "export"}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="mx-auto w-full max-w-[1500px] space-y-4 px-4 py-4 sm:px-6">
      {/* Header */}
      <div className="flex flex-wrap items-center gap-3">
        <button onClick={onReset} className="inline-flex items-center gap-1.5 rounded-md border border-line px-2.5 py-1.5 text-xs text-ink-2 hover:bg-surface-3 hover:text-ink">
          <RotateCcw className="h-3.5 w-3.5" /> New investigation
        </button>
        {replay && <Badge tone="accent">replay of a recorded run</Badge>}
        <StatusPill status={state.status === "idle" ? "running" : state.status} />
        {state.source && <span className="text-sm text-ink-2">{state.source.title}{state.source.kind === "scenario" ? ` · seed ${state.source.seed}` : ""}</span>}
        <div className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11.5px] text-ink-2">
          <span title="wall-clock time">⏱ {fmtDuration(Math.max(0, elapsed))}</span>
          <span title="LLM calls">
            <Bot className="mr-1 inline h-3.5 w-3.5" />
            {state.stats.llmCalls} calls
          </span>
          <span title="tool calls">🔧 {agents.reduce((n, a) => n + a.steps.filter((s) => s.kind === "tool").length, 0)} tools</span>
          <span title="input / output tokens">
            {fmtNum(state.stats.inputTokens)} in · {fmtNum(state.stats.outputTokens)} out
          </span>
          {state.stats.retries > 0 && <span className="text-warn">↻ {state.stats.retries} retries</span>}
          {state.stats.failovers > 0 && <span className="text-warn">⇄ {state.stats.failovers} failovers</span>}
          {state.status === "running" && !replay && onStop && (
            <button onClick={onStop} className="inline-flex items-center gap-1 rounded-md border border-crit/50 px-2 py-1 text-[11px] text-[#ff9a9a] hover:bg-crit/10">
              <Square className="h-3 w-3" /> Stop
            </button>
          )}
          {done && events.length > 0 && (
            <button onClick={downloadEvents} className="inline-flex items-center gap-1 rounded-md border border-line px-2 py-1 text-[11px] hover:bg-surface-3" title="Download the full event log (replayable)">
              <Download className="h-3 w-3" /> events.json
            </button>
          )}
        </div>
      </div>

      {/* Alert */}
      {state.alert && (
        <div className="flex flex-wrap items-start gap-3 rounded-xl border border-crit/40 bg-gradient-to-r from-crit/15 via-crit/5 to-transparent px-4 py-3">
          <Siren className="mt-0.5 h-5 w-5 shrink-0 text-crit" aria-hidden />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="crit">{state.alert.severity}</Badge>
              <span className="font-semibold text-ink">{state.alert.title}</span>
              <span className="font-mono text-[11px] text-ink-3">
                {state.alert.id} · {state.alert.service}
                {state.alert.metric ? `/${state.alert.metric}` : ""} · fired {fmtTime(state.alert.firedAt)} UTC
              </span>
            </div>
            <p className="mt-0.5 text-[13px] text-ink-2">{state.alert.description}</p>
          </div>
        </div>
      )}

      {/* Phase stepper */}
      <ol className="grid grid-cols-5 gap-1.5" aria-label="Investigation phases">
        {PHASES.map((p, i) => {
          const seen = state.phasesSeen.includes(p.id);
          const active = state.phase === p.id && state.status === "running";
          const complete = seen && (i < phaseIdx || done);
          return (
            <li key={p.id} className={cx("rounded-lg border px-3 py-2 text-xs transition-colors", active ? "border-accent bg-accent/10 text-ink" : complete ? "border-line bg-surface-2 text-ink-2" : "border-line/60 text-ink-3")}>
              <div className="flex items-center gap-1.5 font-medium">
                <span className={cx("flex h-4 w-4 items-center justify-center rounded-full text-[10px]", active ? "bg-accent text-bg" : complete ? "bg-good/80 text-bg" : "bg-surface-3")}>{complete ? "✓" : i + 1}</span>
                {p.label}
                {active && state.round > 1 && <span className="text-[10px] text-ink-3">r{state.round}</span>}
              </div>
              {active && state.phaseLabel && <div className="mt-0.5 truncate text-[11px] text-ink-2">{state.phaseLabel}</div>}
            </li>
          );
        })}
      </ol>

      {state.error && (
        <div className="flex items-start gap-2 rounded-lg border border-crit/50 bg-crit/10 px-3 py-2 text-sm text-[#ffb0b0]">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" /> {state.error}
        </div>
      )}
      {state.notices.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {state.notices.slice(-4).map((n, i) => (
            <Badge key={i} tone="warn">
              <Zap className="h-3 w-3" /> {n.text}
            </Badge>
          ))}
        </div>
      )}

      {/* Main grid */}
      <Card title="Service map" icon={Network} right={<span className="text-[11px] text-ink-3">click a node to inspect its key metric</span>}>
        <div className="mx-auto max-w-[1180px] p-3">
          <TopologyMap
            services={state.services}
            touched={state.touched}
            rootCause={rootCause}
            onSelect={(svc) => {
              const s = state.services.find((x) => x.id === svc);
              const metric = s?.metrics.includes("error_rate") ? "error_rate" : s?.metrics[0];
              if (metric) onRef(`M:${svc}/${metric}`);
            }}
          />
        </div>
      </Card>

      <div className="grid gap-4 xl:grid-cols-12">
        <div className="space-y-4 xl:col-span-4">
          <Card title="Hypothesis board" icon={Bot}>
            <HypothesisBoardView board={state.board} source={state.boardSource} verdicts={state.verdicts} onRef={onRef} />
          </Card>
        </div>
        <div className="xl:col-span-8">
          <div className="grid gap-3 md:grid-cols-2">
            {agents.map((a) => (
              <AgentCard key={a.id} agent={a} onRef={onRef} />
            ))}
            {agents.length === 0 && <p className="text-sm text-ink-3">Waiting for the first agent…</p>}
          </div>
        </div>
      </div>

      <ReportView state={state} onRef={onRef} />

      {state.models && (
        <p className="text-[11px] text-ink-3">
          Models — specialists: {state.models.fast.slice(0, 2).join(" → ")}; commander/skeptic/scribe: {state.models.smart.slice(0, 2).join(" → ")}
          {Object.keys(state.stats.models).length > 0 && ` · used: ${Object.entries(state.stats.models).map(([k, n]) => `${k} ×${n}`).join(", ")}`}
        </p>
      )}

      <EvidenceDrawer refId={openRef} loading={needsFetch} item={openRef ? evidence[openRef] ?? fetched[openRef] ?? undefined : undefined} alertAt={state.alert?.firedAt} onClose={() => setOpenRef(null)} />
    </div>
  );
}
