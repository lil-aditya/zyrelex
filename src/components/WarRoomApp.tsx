"use client";

import { ArrowRight, ArrowUpRight, Play, Upload, X } from "lucide-react";
import { useCallback, useEffect, useReducer, useRef, useState, type ReactNode } from "react";
import { initialRunState, reduceRun, replayAll } from "@/lib/client/run-state";
import { streamRun } from "@/lib/client/sse";
import type { VariantSummary } from "@/lib/eval/summaries";
import type { RunEvent, RunMode } from "@/lib/orchestrator/events";
import { AblationSection } from "./AblationSection";
import { HowItWorks } from "./HowItWorks";
import { RunView } from "./RunView";
import { Logo, REPO_URL, ROLES, ROLE_META, RoleMark, btn, cx, fmtDuration, label, shortModel } from "./ui";

interface ScenarioSummary {
  id: string;
  title: string;
  teaser: string;
  difficulty: "easy" | "medium" | "hard";
  tags: string[];
}
interface Health {
  llm: { gemini: boolean; smart: string[]; fast: string[]; fallback: string | null };
  storage: string;
}
interface RunMeta {
  id: string;
  createdAt: number;
  title: string;
  status: string;
  rootCause?: string;
  durationMs?: number;
  seed?: number;
}
interface Recording {
  file: string;
  title: string;
  rootCause?: string;
  durationMs?: number;
  model?: string;
  fix?: string;
}
export interface EvalSummary {
  runs: number;
  correct: number;
  scenarios: number;
  seeds: number;
  citationPrecision: string;
  evidenceRecall: string;
  medianDurationS: number;
  meanLlmCalls: string;
  smart: string;
  fast: string;
  fixResolves?: string;
  /** Models that actually served the calls (after failover), most calls first, when the eval recorded them. */
  servedBy?: Array<{ model: string; calls: number }>;
  /** Alert rules written from these runs' diagnoses, backtested on held-out data. */
  prevention?: { runs: number; earlyWarnings: number; minLead: number; maxLead: number; falsePages: number; hours: number };
}

type Action = { type: "event"; event: RunEvent } | { type: "reset" } | { type: "load"; events: RunEvent[] } | { type: "lost"; error: string };

function reducer(state: { events: RunEvent[]; run: typeof initialRunState }, a: Action) {
  if (a.type === "reset") return { events: [], run: initialRunState };
  if (a.type === "load") return { events: a.events, run: replayAll(a.events) };
  // The stream died mid-run: keep what arrived, mark the run failed (client-side only).
  if (a.type === "lost") return { ...state, run: reduceRun(state.run, { type: "run.failed", error: a.error, stats: state.run.stats, seq: -1, at: state.run.lastAt ?? 0 }) };
  return { events: [...state.events, a.event], run: reduceRun(state.run, a.event) };
}

export function WarRoomApp({ scenarios, evalSummary, ablation = [] }: { scenarios: ScenarioSummary[]; evalSummary: EvalSummary | null; ablation?: VariantSummary[] }) {
  const [{ events, run }, dispatch] = useReducer(reducer, { events: [], run: initialRunState });
  const [view, setView] = useState<"home" | "run">("home");
  const [replay, setReplay] = useState(false);
  const [deepRef, setDeepRef] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [recent, setRecent] = useState<RunMeta[]>([]);
  const [recordings, setRecordings] = useState<Recording[]>([]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [mode, setMode] = useState<RunMode>("standard");
  const [memoryOn, setMemoryOn] = useState(true);
  const [strategy, setStrategy] = useState<"adaptive" | "team">("adaptive");
  const [slices, setSlices] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  const replayTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    // Browser-only preferences, read after hydration.
    void Promise.resolve().then(() => {
      setApiKey(sessionStorage.getItem("warroom.apiKey") ?? "");
      setMode(localStorage.getItem("warroom.mode") === "lean" ? "lean" : "standard");
      setMemoryOn(localStorage.getItem("warroom.memory") !== "off");
      setStrategy(localStorage.getItem("warroom.strategy") === "team" ? "team" : "adaptive");
    });
    fetch("/api/health").then((r) => r.json()).then(setHealth).catch(() => undefined);
    fetch("/api/runs").then((r) => r.json()).then((j) => setRecent(j.runs ?? [])).catch(() => undefined);
    fetch("/recordings/index.json").then((r) => (r.ok ? r.json() : [])).then(setRecordings).catch(() => undefined);
  }, []);

  const stopReplay = () => {
    if (replayTimer.current) clearTimeout(replayTimer.current);
    replayTimer.current = null;
  };

  const playRecording = useCallback((evts: RunEvent[], speed = 6) => {
    stopReplay();
    dispatch({ type: "reset" });
    setReplay(true);
    setView("run");
    window.scrollTo({ top: 0, behavior: "instant" });
    let i = 0;
    const step = () => {
      if (i >= evts.length) return;
      dispatch({ type: "event", event: evts[i] });
      const gap = i + 1 < evts.length ? Math.min(1200, Math.max(15, (evts[i + 1].at - evts[i].at) / speed)) : 0;
      i++;
      replayTimer.current = setTimeout(step, gap);
    };
    step();
  }, []);

  const openRecording = useCallback(
    (file: string) =>
      fetch(`/recordings/${file}.json`)
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error("Recording not found"))))
        .then((j) => playRecording(j.events))
        .catch((e) => setError(e.message)),
    [playRecording],
  );

  // Deep links: ?run=<id> (stored run) or ?recording=<file> (bundled recording).
  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    const id = sp.get("run");
    const rec = sp.get("recording");
    if (id) {
      fetch(`/api/runs/${encodeURIComponent(id)}`)
        .then(async (r) => {
          const j = await r.json();
          if (!r.ok) throw new Error(j.error ?? "Run not found");
          dispatch({ type: "load", events: j.events });
          setDeepRef(sp.get("ref"));
          setReplay(true);
          setView("run");
        })
        .catch((e) => setError(e.message));
    } else if (rec && /^[\w.-]+$/.test(rec)) {
      void openRecording(rec);
    }
    return stopReplay;
  }, [openRecording]);

  const start = async (body: Record<string, unknown>) => {
    stopReplay();
    setError(null);
    setReplay(false);
    dispatch({ type: "reset" });
    setView("run");
    window.scrollTo({ top: 0, behavior: "instant" });
    const ac = new AbortController();
    abortRef.current = ac;
    let received = false;
    setSlices(0);
    try {
      await streamRun(
        { ...body, mode, memory: memoryOn, strategy, ...(apiKey ? { apiKey } : {}) },
        (event) => {
          received = true;
          dispatch({ type: "event", event });
        },
        ac.signal,
        setSlices,
      );
    } catch (e) {
      if (ac.signal.aborted) return;
      const msg = e instanceof Error ? e.message : String(e);
      if (received) {
        dispatch({ type: "lost", error: msg });
      } else {
        setError(msg);
        setView("home");
      }
    } finally {
      abortRef.current = null;
      fetch("/api/runs").then((r) => r.json()).then((j) => setRecent(j.runs ?? [])).catch(() => undefined);
    }
  };

  const reset = () => {
    abortRef.current?.abort();
    stopReplay();
    dispatch({ type: "reset" });
    setReplay(false);
    setView("home");
    if (window.location.search) window.history.replaceState(null, "", "/");
  };

  const noLLM = Boolean(health && !health.llm.gemini && !health.llm.fallback && !apiKey);
  const failedScenario = run.status === "failed" && !replay && run.source?.kind === "scenario" ? run.source.scenarioId : null;
  const fallback = failedScenario ? recordings.find((r) => r.file.startsWith(`${failedScenario}-`)) : undefined;
  const wide = view === "run";

  return (
    <div className="flex min-h-screen flex-col">
      <header className="sticky top-0 z-40 border-b border-line bg-bg/90 backdrop-blur-sm">
        <div className={cx("mx-auto flex h-14 items-center gap-8 px-5 sm:px-8", wide ? "max-w-[1440px]" : "max-w-[1240px]")}>
          <button onClick={reset} className="flex items-center gap-2.5" aria-label="WarRoom home">
            <Logo />
            <span className="text-[15px] font-semibold tracking-[-0.01em] text-ink">WarRoom</span>
          </button>
          {view === "home" && (
            <nav className="hidden items-center gap-6 text-[13px] text-ink-2 md:flex" aria-label="Sections">
              <a href="#incidents" className="hover:text-ink">
                Incidents
              </a>
              <a href="#replays" className="hover:text-ink">
                Replays
              </a>
              <a href="#evidence" className="hover:text-ink">
                Evidence
              </a>
              <a href="#method" className="hover:text-ink">
                Method
              </a>
              <a href={REPO_URL} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 hover:text-ink">
                Source <ArrowUpRight className="h-3 w-3" aria-hidden />
              </a>
            </nav>
          )}
          <div className="ml-auto flex items-center gap-4">
            <ModelStatus health={health} apiKey={apiKey} />
            <button onClick={() => setSettingsOpen(true)} className={btn("secondary", "sm")}>
              Settings
              <span className="font-mono text-[10.5px] text-ink-3">{mode}</span>
            </button>
          </div>
        </div>
      </header>

      {view === "run" ? (
        <RunView
          key={run.runId ?? "live"}
          state={run}
          events={events}
          replay={replay}
          slices={replay ? 0 : slices}
          initialRef={deepRef}
          onStop={() => abortRef.current?.abort()}
          onReset={reset}
          {...(fallback ? { onWatchRecording: () => void openRecording(fallback.file) } : {})}
        />
      ) : (
        <main className="mx-auto w-full max-w-[1240px] px-5 pb-24 sm:px-8">
          {/* Hero */}
          <section className="grid gap-12 pb-16 pt-14 lg:grid-cols-12 lg:gap-12 lg:pb-20 lg:pt-20">
            <div className="lg:col-span-7">
              <p className={label}>Incident investigation · {scenarios.length} live scenarios</p>
              <h1 className="mt-5 font-serif text-[46px] font-[420] leading-[1.02] tracking-[-0.022em] text-ink sm:text-[64px]">
                The on-call team
                <br />
                that shows its work.
              </h1>
              <p className="mt-7 max-w-[35rem] text-[16.5px] leading-[1.65] text-ink-2">
                When an alert fires, a first-responder agent investigates. Ordinary code checks its report: every citation, whether the cause came before the effect, whether undoing it
                fixes it. If anything fails, a team of seven more agents takes over, with specialists, a skeptic and a second round. Candidate fixes are tested in a digital twin of the
                incident, and if the fix that works points somewhere else, the twin overrules the diagnosis. Then code writes the alert that would have caught it earlier and
                backtests it. A human signs off.
              </p>
              <div className="mt-9 flex flex-wrap items-center gap-3">
                <a href="#incidents" className={btn("primary")}>
                  Start an investigation <ArrowRight className="h-4 w-4" aria-hidden />
                </a>
                {recordings[0] && (
                  <button onClick={() => void openRecording(recordings[0].file)} className={btn("secondary")}>
                    <Play className="h-3.5 w-3.5" aria-hidden /> Watch a recorded run
                  </button>
                )}
              </div>
              <p className="mt-4 text-[12.5px] text-ink-3">No sign-in. A live run takes one to four minutes on Gemini&rsquo;s free tier.</p>
            </div>
            <Roster health={health} className="lg:col-span-5 lg:mt-2" />
          </section>

          {evalSummary && <EvalStrip s={evalSummary} />}

          {/* Incidents */}
          <section id="incidents" className="scroll-mt-20 pt-24">
            <SectionHead
              title="Open an incident"
              text="Each scenario injects a realistic fault, with red herrings, into a simulated 15-component store: gateway, catalog, orders, payments, inventory and their databases. Every run draws a fresh seed, so the telemetry is never quite the same twice."
            />
            {error && (
              <div className="mt-6 flex items-start justify-between gap-3 rounded-md border border-crit/30 bg-crit/[0.05] px-4 py-3 text-[13px] text-crit" role="alert">
                <span>{error}</span>
                <button onClick={() => setError(null)} aria-label="Dismiss" className="text-crit/70 hover:text-crit">
                  <X className="h-4 w-4" />
                </button>
              </div>
            )}
            {noLLM && (
              <div className="mt-6 flex flex-wrap items-center gap-3 rounded-md border border-warn/30 bg-warn/[0.06] px-4 py-3 text-[13px] text-warn">
                This deployment has no shared model key. Add your own free Gemini key to run live, or watch a recorded run below.
                <button onClick={() => setSettingsOpen(true)} className={cx(btn("secondary", "sm"), "ml-auto")}>
                  Add a key
                </button>
              </div>
            )}
            <IncidentList scenarios={scenarios} disabled={noLLM} onStart={start} />
          </section>

          {/* Replays */}
          {(recordings.length > 0 || recent.length > 0) && (
            <section id="replays" className="scroll-mt-20 pt-24">
              <SectionHead
                title="Recorded runs"
                text="Real investigations from the eval run, played back from their saved event logs and sped up. Nothing is sent to a model during playback, so these work even when the live quota is busy."
              />
              {recordings.length > 0 && (
                <Table head={["Incident", "Seed", "Root cause found", "Fix tested in twin", "Time", ""]}>
                  {recordings.map((r) => (
                    <tr key={r.file} className="group transition-colors hover:bg-surface-2/60">
                      <td className="px-4 py-3 text-ink">{r.title}</td>
                      <td className="px-4 py-3 font-mono text-[12px] text-ink-2">{r.file.match(/-(\d+)$/)?.[1] ?? ""}</td>
                      <td className="px-4 py-3 text-ink-2">{r.rootCause ?? ""}</td>
                      <td className="px-4 py-3 text-[12.5px] text-ink-2">{r.fix ?? <span className="font-mono text-[12px] text-ink-3">{shortModel(r.model)}</span>}</td>
                      <td className="whitespace-nowrap px-4 py-3 font-mono text-[12px] tabular-nums text-ink-2">{r.durationMs ? fmtDuration(r.durationMs) : ""}</td>
                      <td className="px-4 py-2.5 text-right">
                        <button onClick={() => void openRecording(r.file)} className={cx(btn("secondary", "sm"), "group-hover:border-ink group-hover:bg-ink group-hover:text-surface-1")}>
                          <Play className="h-3 w-3" aria-hidden /> Replay
                        </button>
                      </td>
                    </tr>
                  ))}
                </Table>
              )}
              {recent.length > 0 && (
                <>
                  <h3 className={cx(label, "mt-10")}>Recent runs on this server</h3>
                  <Table head={["Incident", "Status", "Root cause found", "Time", ""]} className="mt-3">
                    {recent.slice(0, 8).map((r) => (
                      <tr key={r.id} className="transition-colors hover:bg-surface-2/60">
                        <td className="px-4 py-3 text-ink">{r.title}</td>
                        <td className="px-4 py-3 font-mono text-[12px] text-ink-2">{r.status}</td>
                        <td className="px-4 py-3 text-ink-2">{r.rootCause ?? ""}</td>
                        <td className="whitespace-nowrap px-4 py-3 font-mono text-[12px] tabular-nums text-ink-2">{r.durationMs ? fmtDuration(r.durationMs) : ""}</td>
                        <td className="px-4 py-2.5 text-right">
                          <a href={`/?run=${r.id}`} className={btn("secondary", "sm")}>
                            Open
                          </a>
                        </td>
                      </tr>
                    ))}
                  </Table>
                </>
              )}
            </section>
          )}

          <AblationSection variants={ablation} />

          <HowItWorks />
        </main>
      )}

      <footer className="mt-auto border-t border-line">
        <div className={cx("mx-auto flex flex-wrap items-center gap-x-8 gap-y-3 px-5 py-6 text-[12.5px] text-ink-3 sm:px-8", wide ? "max-w-[1440px]" : "max-w-[1240px]")}>
          <span className="flex items-center gap-2 text-ink-2">
            <Logo className="h-3.5 w-3.5 rounded-[3px]" /> WarRoom
          </span>
          <span>Built for the Zyrelyx Global AI Hackathon 2026. Simulated telemetry, real agents. Reports are drafts for a human to review.</span>
          <span className="flex gap-5 sm:ml-auto">
            <a href={REPO_URL} target="_blank" rel="noreferrer" className="hover:text-ink">
              Source
            </a>
            <a href={`${REPO_URL}/blob/main/eval/RESULTS.md`} target="_blank" rel="noreferrer" className="hover:text-ink">
              Eval results
            </a>
            <a href="/api/sample-bundle" className="hover:text-ink">
              Sample bundle
            </a>
          </span>
        </div>
      </footer>

      {settingsOpen && (
        <SettingsDialog
          apiKey={apiKey}
          mode={mode}
          memoryOn={memoryOn}
          strategy={strategy}
          health={health}
          onClose={() => setSettingsOpen(false)}
          onSave={(k, m, mem, strat) => {
            setApiKey(k);
            setMode(m);
            setMemoryOn(mem);
            setStrategy(strat);
            localStorage.setItem("warroom.strategy", strat);
            if (k) sessionStorage.setItem("warroom.apiKey", k);
            else sessionStorage.removeItem("warroom.apiKey");
            localStorage.setItem("warroom.mode", m);
            localStorage.setItem("warroom.memory", mem ? "on" : "off");
            setSettingsOpen(false);
          }}
        />
      )}
    </div>
  );
}

function ModelStatus({ health, apiKey }: { health: Health | null; apiKey: string }) {
  if (!health && !apiKey) return <span className="hidden font-mono text-[11px] text-ink-3 sm:inline">checking models…</span>;
  const ok = Boolean(apiKey || health?.llm.gemini || health?.llm.fallback);
  return (
    <span className="hidden items-center gap-2 font-mono text-[11px] text-ink-2 sm:inline-flex" title={ok ? "Model reachable for live runs" : "No shared key on this deployment"}>
      <span className={cx("h-1.5 w-1.5 rounded-full", ok ? "bg-good" : "bg-warn")} aria-hidden />
      {ok ? `${health?.llm.smart[0] ?? "gemini"}${apiKey ? " · your key" : ""}` : "no shared key"}
    </span>
  );
}

function Roster({ health, className }: { health: Health | null; className?: string }) {
  const model = (tier: "smart" | "fast") => shortModel(health?.llm[tier][0]) || tier;
  return (
    <aside className={cx("self-start rounded-md border border-line bg-surface-1", className)} aria-label="Agents">
      <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
        <span className={label}>On-call roster</span>
        <span className="font-mono text-[11px] text-ink-3">{ROLES.length} agents</span>
      </div>
      <ul className="divide-y divide-line">
        {ROLES.map((r) => {
          const m = ROLE_META[r];
          return (
            <li key={r} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-3 px-4 py-2.5">
              <RoleMark role={r} className="mt-[6px]" />
              <div className="min-w-0">
                <div className="text-[13.5px] font-medium text-ink">{m.label}</div>
                <div className="text-[12.5px] leading-snug text-ink-2">{m.blurb}</div>
              </div>
              <span className="mt-[3px] font-mono text-[10.5px] text-ink-3">{model(m.tier)}</span>
            </li>
          );
        })}
      </ul>
      <div className="space-y-2 border-t border-line bg-surface-2/50 px-4 py-3">
        {[
          ["Verifier", "Plain code, no model: resolves every citation and checks that the trigger precedes the first anomaly."],
          ["Digital twin", "Re-simulates the incident with each proposed fix applied and measures whether the alert metric recovers. If the fix that works acts elsewhere, it overrules the diagnosis. It also backtests the alert written for next time."],
          ["Incident memory", "Recalls past incidents with a matching telemetry fingerprint, as hypotheses to test."],
        ].map(([t, d]) => (
          <div key={t} className="flex items-start gap-3">
            <span className="mt-[6px] inline-block h-2 w-2 shrink-0 rounded-[2px] border border-ink" aria-hidden />
            <div className="text-[12.5px] leading-snug text-ink-2">
              <span className="font-medium text-ink">{t}.</span> {d}
            </div>
          </div>
        ))}
      </div>
    </aside>
  );
}

/** Which models the benchmark ran on: what actually answered, not just what was configured. */
function servedText(s: EvalSummary) {
  if (!s.servedBy?.length) return `${shortModel(s.smart)} with ${shortModel(s.fast)}`;
  const total = s.servedBy.reduce((a, b) => a + b.calls, 0);
  const [top] = s.servedBy;
  const failover = top.model !== s.smart && top.model !== s.fast;
  if (s.servedBy.length === 1) return `every model call served by ${shortModel(top.model)}${failover ? ` (failover from ${shortModel(s.smart)})` : ""}`;
  return `${top.calls} of ${total} model calls served by ${shortModel(top.model)}${failover ? ` (failover from ${shortModel(s.smart)})` : ""}, the rest by ${s.servedBy.slice(1).map((x) => shortModel(x.model)).join(" and ")}`;
}

function EvalStrip({ s }: { s: EvalSummary }) {
  const cells = [
    { value: `${s.correct}/${s.runs}`, text: "root causes correct: service, category and the triggering change" },
    { value: s.citationPrecision, text: "citation precision: share of cited evidence that actually exists" },
    s.fixResolves
      ? { value: s.fixResolves, text: "of recommended fixes resolve the incident when tested in the digital twin" }
      : { value: s.evidenceRecall, text: "key-evidence recall against each scenario's ground truth" },
    { value: `${s.medianDurationS}s`, text: `median time to a verified report, ${s.meanLlmCalls} model calls on average` },
  ];
  return (
    <section aria-label="Benchmark results" className="border-y border-line">
      <div className="grid grid-cols-2 gap-px bg-line lg:grid-cols-4">
        {cells.map((c) => (
          <div key={c.text} className="bg-bg px-1 py-7 sm:px-6 lg:first:pl-0">
            <div className="font-serif text-[42px] font-[420] leading-none tracking-[-0.02em] text-ink tabular-nums">{c.value}</div>
            <p className="mt-3 max-w-[24ch] text-[13px] leading-snug text-ink-2">{c.text}</p>
          </div>
        ))}
      </div>
      <p className="border-t border-line py-3 text-[12px] leading-relaxed text-ink-3">
        From <code>npm run eval</code>: {s.runs} runs ({s.scenarios} scenarios × {s.seeds} unseen seeds), {servedText(s)}, graded against ground truth with no LLM judge. A small sample, not
        a general benchmark.{" "}
        <a href={`${REPO_URL}/blob/main/eval/RESULTS.md`} target="_blank" rel="noreferrer" className="text-ink-2 underline decoration-line-strong underline-offset-2 hover:text-ink">
          Per-run results
        </a>
      </p>
      {s.prevention && (
        <p className="border-t border-line py-3 text-[12px] leading-relaxed text-ink-3">
          Alert rules written by code from these diagnoses and the ablation&rsquo;s ({s.prevention.runs} runs): {s.prevention.earlyWarnings} would have paged {s.prevention.minLead}–{s.prevention.maxLead} min
          before the real alert (every slow-burn incident), with {s.prevention.falsePages} false pages in {s.prevention.hours.toLocaleString("en-US")} h of held-out normal traffic.{" "}
          <a href={`${REPO_URL}/blob/main/eval/prevention/RESULTS.md`} target="_blank" rel="noreferrer" className="text-ink-2 underline decoration-line-strong underline-offset-2 hover:text-ink">
            Prevention backtest
          </a>
        </p>
      )}
    </section>
  );
}

function SectionHead({ title, text }: { title: string; text: string }) {
  return (
    <div className="grid gap-4 lg:grid-cols-12">
      <h2 className="font-serif text-[32px] font-[420] leading-[1.1] tracking-[-0.015em] text-ink lg:col-span-5">{title}</h2>
      <p className="max-w-[58ch] text-[14.5px] leading-relaxed text-ink-2 lg:col-span-7 lg:pt-1.5">{text}</p>
    </div>
  );
}

function Table({ head, children, className }: { head: string[]; children: ReactNode; className?: string }) {
  return (
    <div className={cx("scroll-thin mt-8 overflow-x-auto rounded-md border border-line bg-surface-1", className)}>
      <table className="w-full min-w-[640px] text-left text-[13px]">
        <thead>
          <tr className="border-b border-line">
            {head.map((h, i) => (
              <th key={i} scope="col" className={cx(label, "px-4 py-2.5 font-normal")}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">{children}</tbody>
      </table>
    </div>
  );
}

function Difficulty({ level }: { level: ScenarioSummary["difficulty"] }) {
  const n = level === "easy" ? 1 : level === "medium" ? 2 : 3;
  return (
    <div className="flex items-center gap-2.5" title={`Difficulty: ${level}`}>
      <span className="flex items-end gap-[3px]" aria-hidden>
        {[0, 1, 2].map((i) => (
          <span key={i} className={cx("w-[4px] rounded-[1px]", i < n ? "bg-ink" : "bg-line-strong")} style={{ height: 6 + i * 3 }} />
        ))}
      </span>
      <span className="font-mono text-[11px] uppercase tracking-[0.06em] text-ink-2">{level}</span>
    </div>
  );
}

const ROW = "grid gap-3 px-5 py-5 md:grid-cols-[112px_minmax(0,1fr)_auto] md:items-center md:gap-8";

function IncidentList({ scenarios, disabled, onStart }: { scenarios: ScenarioSummary[]; disabled: boolean; onStart: (b: Record<string, unknown>) => void }) {
  const [byo, setByo] = useState(false);
  return (
    <ul className="mt-8 divide-y divide-line rounded-md border border-line bg-surface-1">
      {scenarios.map((s) => (
        <li key={s.id} className={cx(ROW, "group transition-colors hover:bg-surface-2/50")}>
          <Difficulty level={s.difficulty} />
          <div className="min-w-0">
            <h3 className="text-[15.5px] font-medium text-ink">{s.title}</h3>
            <p className="mt-1 max-w-[68ch] text-[13.5px] leading-relaxed text-ink-2">{s.teaser}</p>
            <p className="mt-2 font-mono text-[11px] text-ink-3">{s.tags.join("  ·  ")}</p>
          </div>
          <button
            onClick={() => onStart({ scenarioId: s.id })}
            disabled={disabled}
            className={cx(btn("secondary"), "justify-self-start group-hover:border-ink group-hover:bg-ink group-hover:text-surface-1 md:justify-self-end")}
          >
            Investigate <ArrowRight className="h-3.5 w-3.5" aria-hidden />
          </button>
        </li>
      ))}
      <li className={ROW}>
        <span className="font-mono text-[11px] uppercase tracking-[0.06em] text-ink-2">Your data</span>
        <div className="min-w-0">
          <h3 className="text-[15.5px] font-medium text-ink">Bring your own incident</h3>
          <p className="mt-1 max-w-[68ch] text-[13.5px] leading-relaxed text-ink-2">Paste raw log lines, or upload a JSON bundle of logs, metrics, traces and changes exported from your own stack.</p>
        </div>
        <button onClick={() => setByo((o) => !o)} aria-expanded={byo} className={cx(btn("secondary"), "justify-self-start md:justify-self-end")}>
          {byo ? (
            "Close"
          ) : (
            <>
              <Upload className="h-3.5 w-3.5" aria-hidden /> Add telemetry
            </>
          )}
        </button>
      </li>
      {byo && (
        <li className="bg-surface-2/40 px-5 py-5">
          <CustomIncident onStart={onStart} disabled={disabled} />
        </li>
      )}
    </ul>
  );
}

const FIELD = "w-full rounded-[5px] border border-line-strong bg-surface-1 px-3 py-2 text-[13px] text-ink outline-none placeholder:text-ink-3 focus:border-ink";

function CustomIncident({ onStart, disabled }: { onStart: (b: Record<string, unknown>) => void; disabled: boolean }) {
  const [tab, setTab] = useState<"logs" | "json">("logs");
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [err, setErr] = useState<string | null>(null);

  const submit = () => {
    setErr(null);
    if (tab === "logs") {
      if (title.trim().length < 3) return setErr("Describe the alert, e.g. “Checkout 5xx above 5%”.");
      if (!text.trim()) return setErr("Paste some log lines.");
      onStart({ rawLogs: { text, alertTitle: title.trim() } });
    } else {
      try {
        onStart({ upload: JSON.parse(text) });
      } catch {
        setErr("That isn't valid JSON.");
      }
    }
  };

  return (
    <div className="space-y-3 md:pl-[144px]">
      <div className="inline-flex rounded-[5px] border border-line-strong bg-surface-1 p-0.5 text-[12px]" role="tablist">
        {(["logs", "json"] as const).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={cx("rounded-[3px] px-3 py-1", tab === t ? "bg-ink text-surface-1" : "text-ink-2 hover:text-ink")}>
            {t === "logs" ? "Paste logs" : "JSON bundle"}
          </button>
        ))}
      </div>
      {tab === "logs" && <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Alert title, e.g. “Checkout 5xx above 5%”" aria-label="Alert title" className={FIELD} />}
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={8}
        spellCheck={false}
        aria-label={tab === "logs" ? "Log lines" : "Telemetry bundle JSON"}
        placeholder={
          tab === "logs"
            ? "2026-12-05T14:02:11Z ERROR [payments-svc] TimeoutError: pool exhausted\n{\"ts\":\"2026-12-05T14:02:12Z\",\"level\":\"error\",\"service\":\"orders-svc\",\"message\":\"upstream 504\"}"
            : '{ "alert": { "title": "…", "service": "…" }, "logs": [...], "metrics": {...}, "changes": [...] }'
        }
        className={cx(FIELD, "scroll-thin font-mono text-[12px] leading-relaxed")}
      />
      <div className="flex flex-wrap items-center gap-3">
        {tab === "json" && (
          <>
            <label className={cx(btn("secondary", "sm"), "cursor-pointer")}>
              <Upload className="h-3.5 w-3.5" aria-hidden /> Load file
              <input type="file" accept="application/json,.json" className="hidden" onChange={async (e) => e.target.files?.[0] && setText(await e.target.files[0].text())} />
            </label>
            <a href="/api/sample-bundle" className="text-[12px] text-ink-2 underline decoration-line-strong underline-offset-2 hover:text-ink">
              Download a sample bundle
            </a>
          </>
        )}
        {err && <span className="text-[12px] text-crit">{err}</span>}
        <button onClick={submit} disabled={disabled} className={cx(btn("primary"), "ml-auto")}>
          Investigate <ArrowRight className="h-3.5 w-3.5" aria-hidden />
        </button>
      </div>
    </div>
  );
}

function SettingsDialog({
  apiKey,
  mode,
  memoryOn,
  strategy,
  health,
  onClose,
  onSave,
}: {
  apiKey: string;
  mode: RunMode;
  memoryOn: boolean;
  strategy: "adaptive" | "team";
  health: Health | null;
  onClose: () => void;
  onSave: (k: string, m: RunMode, memory: boolean, strategy: "adaptive" | "team") => void;
}) {
  const [k, setK] = useState(apiKey);
  const [m, setM] = useState<RunMode>(mode);
  const [mem, setMem] = useState(memoryOn);
  const [strat, setStrat] = useState(strategy);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/25 p-4" onClick={onClose}>
      <div className="fade-in w-full max-w-[520px] rounded-md border border-line bg-surface-1 shadow-[0_24px_60px_-20px_rgba(26,25,22,0.35)]" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Settings">
        <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
          <h2 className="text-[14px] font-semibold text-ink">Settings</h2>
          <button onClick={onClose} aria-label="Close" className={btn("ghost", "sm")}>
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="space-y-6 px-5 py-5">
          <div>
            <label htmlFor="apikey" className="text-[13px] font-medium text-ink">
              Your Gemini API key <span className="font-normal text-ink-3">(optional)</span>
            </label>
            <p className="mt-1 text-[12.5px] leading-relaxed text-ink-2">
              Free at{" "}
              <a className="text-ink underline decoration-line-strong underline-offset-2" href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">
                aistudio.google.com/apikey
              </a>
              . Kept in this tab only (sessionStorage) and sent with each run. The server never stores or logs it.
            </p>
            <input id="apikey" type="password" value={k} onChange={(e) => setK(e.target.value.trim())} placeholder="AIza…" className={cx(FIELD, "mt-2.5 font-mono")} autoComplete="off" />
          </div>
          <fieldset>
            <legend className="text-[13px] font-medium text-ink">Strategy</legend>
            <div className="mt-2.5 grid grid-cols-2 gap-2">
              {(["adaptive", "team"] as const).map((x) => (
                <button key={x} onClick={() => setStrat(x)} aria-pressed={strat === x} className={cx("rounded-[5px] border p-3 text-left transition-colors", strat === x ? "border-ink bg-surface-1 shadow-[inset_0_0_0_1px_var(--text-primary)]" : "border-line-strong hover:bg-surface-2")}>
                  <div className="text-[13px] font-medium text-ink">{x === "adaptive" ? "Adaptive (recommended)" : "Full team always"}</div>
                  <div className="mt-0.5 text-[12px] leading-snug text-ink-2">{x === "adaptive" ? "One investigator first; the team joins only if code finds a problem" : "Commander, four specialists and the skeptic on every incident"}</div>
                </button>
              ))}
            </div>
          </fieldset>
          <fieldset>
            <legend className="text-[13px] font-medium text-ink">Investigation depth</legend>
            <div className="mt-2.5 grid grid-cols-2 gap-2">
              {(["standard", "lean"] as const).map((x) => (
                <button key={x} onClick={() => setM(x)} aria-pressed={m === x} className={cx("rounded-[5px] border p-3 text-left transition-colors", m === x ? "border-ink bg-surface-1 shadow-[inset_0_0_0_1px_var(--text-primary)]" : "border-line-strong hover:bg-surface-2")}>
                  <div className="text-[13px] font-medium text-ink">{x === "standard" ? "Standard" : "Lean"}</div>
                  <div className="mt-0.5 text-[12px] leading-snug text-ink-2">{x === "standard" ? "Four specialists, up to two skeptic rounds" : "Up to three specialists, one round. Easier on free-tier quota"}</div>
                </button>
              ))}
            </div>
          </fieldset>
          <label className="flex cursor-pointer items-start gap-3">
            <input type="checkbox" checked={mem} onChange={(e) => setMem(e.target.checked)} className="mt-[3px] h-4 w-4 accent-[var(--text-primary)]" />
            <span>
              <span className="block text-[13px] font-medium text-ink">Use incident memory</span>
              <span className="block text-[12.5px] leading-snug text-ink-2">Give the agents similar past incidents as hypotheses to test. Turn off to see a cold investigation.</span>
            </span>
          </label>
          {health && (
            <dl className="grid grid-cols-[88px_minmax(0,1fr)] gap-y-1.5 rounded-[5px] border border-line bg-surface-2/60 px-3.5 py-3 font-mono text-[11px] text-ink-2">
              <dt className="text-ink-3">server key</dt>
              <dd>{health.llm.gemini ? "configured" : "none"}</dd>
              <dt className="text-ink-3">reasoning</dt>
              <dd className="truncate">{health.llm.smart.join(" → ")}</dd>
              <dt className="text-ink-3">specialists</dt>
              <dd className="truncate">{health.llm.fast.join(" → ")}</dd>
              <dt className="text-ink-3">storage</dt>
              <dd>{health.storage}</dd>
            </dl>
          )}
        </div>
        <div className="flex justify-end gap-2 border-t border-line px-5 py-3.5">
          <button onClick={onClose} className={btn("ghost")}>
            Cancel
          </button>
          <button onClick={() => onSave(k, m, mem, strat)} className={btn("primary")}>
            Save
          </button>
        </div>
      </div>
    </div>
  );
}
