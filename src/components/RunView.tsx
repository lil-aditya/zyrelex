"use client";

import { ArrowLeft, Download, Square } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { RunState } from "@/lib/client/run-state";
import type { Phase, RunEvent } from "@/lib/orchestrator/events";
import type { EvidenceItem } from "@/lib/telemetry/store";
import { AgentCard } from "./AgentPanel";
import { AskPanel } from "./AskPanel";
import { EscalationBanner } from "./EscalationBanner";
import { EvidenceDrawer } from "./EvidenceDrawer";
import { GuardrailBanner } from "./GuardrailBanner";
import { HypothesisBoardView } from "./HypothesisBoard";
import { MemoryPanel } from "./MemoryPanel";
import { PreventionPanel } from "./PreventionPanel";
import { RemediationPanel, type AppliedFix } from "./RemediationPanel";
import { ReportView } from "./ReportView";
import { TopologyMap } from "./TopologyMap";
import { Panel, Status, btn, cx, fmtDuration, fmtNum, fmtTime, label } from "./ui";

const PHASES: Array<{ id: Phase; label: string }> = [
  { id: "triage", label: "Triage" },
  { id: "investigate", label: "Investigate" },
  { id: "synthesize", label: "Synthesize" },
  { id: "challenge", label: "Challenge" },
  { id: "report", label: "Report & fix" },
];

export function RunView({
  state,
  events,
  replay,
  initialRef,
  onStop,
  onReset,
  slices = 0,
  onWatchRecording,
}: {
  state: RunState;
  events: RunEvent[];
  replay?: boolean;
  initialRef?: string | null;
  onStop?: () => void;
  onReset: () => void;
  /** Server requests this live run has spanned beyond the first (checkpoint resumes). */
  slices?: number;
  /** A failed live run can fall back to the recorded run of the same scenario. */
  onWatchRecording?: () => void;
}) {
  const [openRef, setOpenRef] = useState<string | null>(initialRef ?? null);
  const [fetched, setFetched] = useState<Record<string, EvidenceItem | null>>({});
  const [applied, setApplied] = useState<AppliedFix | null>(null);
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
  const toolCalls = agents.reduce((n, a) => n + a.steps.filter((s) => s.kind === "tool").length, 0);
  const rootCause = state.report?.report.root_cause.service;
  const phaseIdx = state.phase ? PHASES.findIndex((p) => p.id === state.phase) : -1;
  const done = state.status !== "running" && state.status !== "idle";
  const sourceLabel = !src ? "Connecting" : src.kind === "scenario" ? `Simulated scenario · seed ${src.seed}` : "Your telemetry";

  const downloadEvents = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify({ events }, null, 2)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `warroom-run-${state.runId ?? "export"}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="mx-auto w-full max-w-[1440px] px-5 pb-20 pt-5 sm:px-8">
      <div className="flex flex-wrap items-center gap-2">
        <button onClick={onReset} className={cx(btn("ghost", "sm"), "-ml-2.5")}>
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden /> All incidents
        </button>
        <div className="ml-auto flex items-center gap-2">
          {state.status === "running" && !replay && onStop && (
            <button onClick={onStop} className={btn("danger", "sm")}>
              <Square className="h-3 w-3" aria-hidden /> Stop
            </button>
          )}
          {done && events.length > 0 && (
            <button onClick={downloadEvents} className={btn("secondary", "sm")} title="Download the full event log (replayable)">
              <Download className="h-3.5 w-3.5" aria-hidden /> Event log
            </button>
          )}
        </div>
      </div>

      {/* Incident header */}
      <header className="mt-4 grid gap-6 border-b border-line pb-6 lg:grid-cols-12 lg:items-end">
        <div className="min-w-0 lg:col-span-7">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <Status status={state.status === "idle" ? "running" : state.status} />
            <span className={label}>{sourceLabel}</span>
          </div>
          <h1 className="mt-3 font-serif text-[30px] font-[420] leading-[1.1] tracking-[-0.015em] text-ink sm:text-[36px]">{src?.title ?? "Starting the investigation…"}</h1>
        </div>
        <dl className="grid grid-cols-2 gap-x-8 gap-y-4 sm:grid-cols-4 lg:col-span-5">
          <Stat name="Elapsed" value={fmtDuration(Math.max(0, elapsed))} />
          <Stat name="Model calls" value={state.stats.llmCalls} />
          <Stat name="Tool calls" value={state.stats.cacheHits ? `${toolCalls} · ${state.stats.cacheHits} cached` : toolCalls} />
          <Stat name="Tokens in / out" value={`${fmtNum(state.stats.inputTokens)} / ${fmtNum(state.stats.outputTokens)}`} />
        </dl>
      </header>

      {(replay || slices > 0 || state.stats.retries > 0 || state.stats.failovers > 0 || state.notices.length > 0) && (
        <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-[12px]">
          {replay && <span className="text-ink-2">Recorded run, played back from its saved event log. No model calls are made.</span>}
          {slices > 0 && (
            <span className="text-ink-2" title="Each server request runs one time slice, then hands the browser a signed checkpoint to resume from.">
              Resumed from a signed checkpoint {slices}×: the run spans {slices + 1} server requests
            </span>
          )}
          {state.stats.retries > 0 && <span className="font-mono text-warn">{state.stats.retries} {state.stats.retries === 1 ? "retry" : "retries"}</span>}
          {state.stats.failovers > 0 && <span className="font-mono text-warn">{state.stats.failovers} {state.stats.failovers === 1 ? "failover" : "failovers"}</span>}
          {state.notices.slice(-2).map((n, i) => (
            <span key={i} className="truncate font-mono text-[11px] text-ink-3" title={n.text}>
              {n.text}
            </span>
          ))}
        </div>
      )}

      {/* Alert */}
      {state.alert && (
        <div className="fade-in mt-6 rounded-md border border-line bg-surface-1 px-5 py-4">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <span className="inline-flex items-center gap-1.5 rounded-[3px] bg-crit px-1.5 py-[3px] font-mono text-[10.5px] font-medium uppercase leading-none tracking-[0.06em] text-white">
              <span className={cx("h-1.5 w-1.5 rounded-full bg-white", state.status === "running" && "blink")} aria-hidden />
              Firing
            </span>
            <span className="font-mono text-[11px] font-medium text-crit">{state.alert.severity}</span>
            <span className="font-mono text-[11px] text-ink-3">
              {state.alert.id} · {state.alert.service}
              {state.alert.metric ? `/${state.alert.metric}` : ""} · {fmtTime(state.alert.firedAt)} UTC
            </span>
          </div>
          <div className="mt-2 text-[16px] font-semibold text-ink">{state.alert.title}</div>
          <p className="mt-1 max-w-[100ch] text-[13.5px] leading-relaxed text-ink-2">{state.alert.description}</p>
        </div>
      )}

      <MemoryPanel memory={state.memory} />
      <GuardrailBanner hits={state.injections ?? []} onRef={onRef} />
      <EscalationBanner escalation={state.escalation} />

      {/* Phases */}
      <ol className="mt-6 grid grid-cols-5 gap-3" aria-label="Investigation phases">
        {PHASES.map((p, i) => {
          const seen = state.phasesSeen.includes(p.id);
          const active = state.phase === p.id && state.status === "running";
          const complete = seen && !active && (i < phaseIdx || done);
          return (
            <li key={p.id} aria-current={active ? "step" : undefined} className="min-w-0">
              <div className={cx("h-[3px] overflow-hidden rounded-full", complete ? "bg-ink" : active ? "bg-live/20" : "bg-line")}>
                {active && <div className="indeterminate h-full w-1/3 rounded-full bg-live" />}
              </div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className={cx("font-mono text-[10.5px] tabular-nums", active ? "text-live" : "text-ink-3")}>{String(i + 1).padStart(2, "0")}</span>
                <span className={cx("truncate text-[12.5px] font-medium", complete || active ? "text-ink" : "text-ink-3")}>{p.label}</span>
                {active && state.round > 1 && <span className="font-mono text-[10.5px] text-live">r{state.round}</span>}
              </div>
              {active && state.phaseLabel && <p className="mt-0.5 hidden truncate text-[12px] text-ink-2 sm:block">{state.phaseLabel}</p>}
            </li>
          );
        })}
      </ol>

      {state.error && (
        <div className="mt-5 rounded-md border border-crit/30 bg-crit/[0.05] px-4 py-3 text-[13px] text-crit" role="alert">
          {state.error}
          {onWatchRecording && state.status === "failed" && (
            <div className="mt-2.5 flex flex-wrap items-center gap-3 text-ink-2">
              <span>The live model quota may be busy. A recorded run of this scenario plays back without any model calls.</span>
              <button type="button" onClick={onWatchRecording} className={btn("secondary", "sm")}>
                Watch the recorded run
              </button>
            </div>
          )}
        </div>
      )}

      <Panel
        title="Service map"
        meta={applied ? `After applying “${applied.result.label}” in the twin (end of window). Click a service to open its key metric.` : "Health at alert time. Click a service to open its key metric."}
        className="mt-6"
      >
        <div className="mx-auto max-w-[1180px] px-3 pb-3 pt-4">
          <TopologyMap
            services={
              applied
                ? state.services.map((s) => {
                    const a = applied.after.find((x) => x.id === s.id);
                    return a ? { ...s, status: a.status, notes: a.abnormal } : s;
                  })
                : state.services
            }
            touched={state.touched}
            rootCause={rootCause}
            onSelect={(svc) => {
              const s = state.services.find((x) => x.id === svc);
              const metric = s?.metrics.includes("error_rate") ? "error_rate" : s?.metrics[0];
              if (metric) onRef(`M:${svc}/${metric}`);
            }}
          />
        </div>
      </Panel>

      <div className="mt-6 grid gap-6 xl:grid-cols-12">
        <div className="xl:col-span-4">
          <Panel
            title="Hypotheses"
            meta={state.boardSource === "synthesis" ? "ranked against the evidence" : state.board ? "initial, untested" : undefined}
            className="scroll-thin xl:sticky xl:top-20 xl:max-h-[calc(100vh-6rem)] xl:overflow-y-auto"
          >
            <HypothesisBoardView board={state.board} source={state.boardSource} verdicts={state.verdicts} onRef={onRef} />
          </Panel>
        </div>
        <div className="xl:col-span-8">
          <div className="mb-3 flex items-baseline justify-between">
            <h2 className="text-[13px] font-semibold text-ink">Agents</h2>
            <span className="text-[12px] text-ink-3">{agents.length ? `${agents.length} dispatched` : ""}</span>
          </div>
          <div className="grid items-start gap-4 md:grid-cols-2">
            {agents.map((a) => (
              <AgentCard key={a.id} agent={a} onRef={onRef} />
            ))}
            {agents.length === 0 && <p className="rounded-md border border-dashed border-line-strong px-4 py-8 text-center text-[13px] text-ink-3">Waiting for the commander to pick up the page…</p>}
          </div>
        </div>
      </div>

      <RemediationPanel
        view={state.remediation}
        onRef={onRef}
        {...(src?.kind === "scenario" ? { scenario: { scenarioId: src.scenarioId, seed: src.seed } } : {})}
        onApplied={setApplied}
      />

      {state.remediation && state.report && (
        <PreventionPanel
          {...(state.remediation.prevention ? { view: state.remediation.prevention } : {})}
          {...(src?.kind === "scenario" ? { scenario: { scenarioId: src.scenarioId, seed: src.seed } } : {})}
          diagnosedService={state.report.report.root_cause.service}
          {...(state.alert ? { alertId: state.alert.id } : {})}
        />
      )}

      <ReportView state={state} onRef={onRef} />

      {state.report && src?.kind === "scenario" && done && <AskPanel scenario={{ scenarioId: src.scenarioId, seed: src.seed }} context={askContext(state)} onRef={onRef} />}

      {state.models && (
        <p className="mt-6 font-mono text-[11px] leading-relaxed text-ink-3">
          specialists: {state.models.fast.slice(0, 2).join(" → ")} · commander, skeptic, scribe: {state.models.smart.slice(0, 2).join(" → ")}
          {Object.keys(state.stats.models).length > 0 &&
            ` · calls by model: ${Object.entries(state.stats.models)
              .map(([k, n]) => `${k} ×${n}`)
              .join(", ")}`}
        </p>
      )}

      <EvidenceDrawer refId={openRef} loading={needsFetch} item={openRef ? evidence[openRef] ?? fetched[openRef] ?? undefined : undefined} alertAt={state.alert?.firedAt} onClose={() => setOpenRef(null)} />
    </div>
  );
}

function Stat({ name, value }: { name: string; value: string | number }) {
  return (
    <div className="min-w-0">
      <dt className={label}>{name}</dt>
      <dd className="mt-1 truncate font-mono text-[16px] tabular-nums text-ink">{value}</dd>
    </div>
  );
}

/** What the follow-up agent is told about the finished investigation. */
function askContext(state: RunState): string {
  const r = state.report?.report;
  if (!r) return "";
  const rem = state.remediation;
  const rec = rem?.results[rem.recommended];
  return [
    `Title: ${r.title}`,
    `Root cause: ${r.root_cause.service} (${r.root_cause.category})${r.root_cause.causal_change ? `, trigger ${r.root_cause.causal_change}` : ", no triggering change"}`,
    `Summary: ${r.summary}`,
    `Causal chain: ${r.root_cause.mechanism.join(" -> ")}`,
    r.ruled_out.length ? `Ruled out: ${r.ruled_out.map((x) => `${x.hypothesis} (${x.reason})`).join("; ")}` : "",
    rem ? `Fixes tested in the twin: ${rem.results.map((x) => `${x.label} -> ${x.outcome}`).join("; ")}. Recommended: ${rec?.label ?? "none"}` : "",
  ]
    .filter(Boolean)
    .join("\n")
    .slice(0, 5800);
}
