"use client";

import { FlaskConical, History, KeyRound, Play, Settings, Upload, X } from "lucide-react";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { initialRunState, reduceRun, replayAll } from "@/lib/client/run-state";
import { streamRun } from "@/lib/client/sse";
import type { RunEvent, RunMode } from "@/lib/orchestrator/events";
import { HowItWorks } from "./HowItWorks";
import { RunView } from "./RunView";
import { Badge, Card, ROLE_META, cx, fmtDuration } from "./ui";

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
}

type Action = { type: "event"; event: RunEvent } | { type: "reset" } | { type: "load"; events: RunEvent[] };

function reducer(state: { events: RunEvent[]; run: typeof initialRunState }, a: Action) {
  if (a.type === "reset") return { events: [], run: initialRunState };
  if (a.type === "load") return { events: a.events, run: replayAll(a.events) };
  return { events: [...state.events, a.event], run: reduceRun(state.run, a.event) };
}

export function WarRoomApp({ scenarios }: { scenarios: ScenarioSummary[] }) {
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
  const abortRef = useRef<AbortController | null>(null);
  const replayTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    // Browser-only preferences, read after hydration.
    void Promise.resolve().then(() => {
      setApiKey(sessionStorage.getItem("warroom.apiKey") ?? "");
      setMode(localStorage.getItem("warroom.mode") === "lean" ? "lean" : "standard");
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
      fetch(`/recordings/${rec}.json`)
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error("Recording not found"))))
        .then((j) => playRecording(j.events))
        .catch((e) => setError(e.message));
    }
    return stopReplay;
  }, [playRecording]);

  const start = async (body: Record<string, unknown>) => {
    stopReplay();
    setError(null);
    setReplay(false);
    dispatch({ type: "reset" });
    setView("run");
    window.scrollTo({ top: 0 });
    const ac = new AbortController();
    abortRef.current = ac;
    try {
      await streamRun({ ...body, mode, ...(apiKey ? { apiKey } : {}) }, (event) => dispatch({ type: "event", event }), ac.signal);
    } catch (e) {
      if (ac.signal.aborted) return;
      setError(e instanceof Error ? e.message : String(e));
      setView("home");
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

  const noLLM = health && !health.llm.gemini && !health.llm.fallback && !apiKey;

  return (
    <div className="flex min-h-screen flex-col">
      <nav className="sticky top-0 z-40 border-b border-line bg-bg/85 backdrop-blur">
        <div className="mx-auto flex max-w-[1500px] items-center gap-3 px-4 py-2.5 sm:px-6">
          <button onClick={reset} className="flex items-center gap-2" aria-label="WarRoom home">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-crit/15 text-crit">
              <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden>
                <circle cx="12" cy="12" r="8" />
                <circle cx="12" cy="12" r="3" />
                <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
              </svg>
            </span>
            <span className="font-semibold tracking-tight text-ink">WarRoom</span>
          </button>
          <span className="hidden text-xs text-ink-3 sm:inline">autonomous multi-agent incident investigation</span>
          <div className="ml-auto flex items-center gap-2">
            <Badge tone={mode === "lean" ? "warn" : "neutral"}>{mode} mode</Badge>
            {apiKey ? <Badge tone="good">your Gemini key</Badge> : health?.llm.gemini ? <Badge>shared demo key</Badge> : null}
            <button onClick={() => setSettingsOpen(true)} className="inline-flex items-center gap-1.5 rounded-md border border-line px-2.5 py-1.5 text-xs text-ink-2 hover:bg-surface-3 hover:text-ink">
              <Settings className="h-3.5 w-3.5" /> Settings
            </button>
          </div>
        </div>
      </nav>

      {view === "run" ? (
        <RunView key={run.runId ?? "live"} state={run} events={events} replay={replay} initialRef={deepRef} onStop={() => abortRef.current?.abort()} onReset={reset} />
      ) : (
        <main className="mx-auto w-full max-w-[1200px] space-y-10 px-4 py-10 sm:px-6">
          <section className="space-y-4">
            <Badge tone="crit">on-call, automated</Badge>
            <h1 className="max-w-3xl text-4xl font-semibold leading-tight tracking-tight text-ink sm:text-5xl">
              An incident response team of AI agents that <span className="text-crit">debugs production</span> — and proves it.
            </h1>
            <p className="max-w-3xl text-[15px] leading-relaxed text-ink-2">
              A commander triages the page, four specialists dig through logs, metrics, traces and the change log with real tools, a skeptic tries to falsify the leading theory, and a scribe writes the postmortem.
              Every claim cites evidence that is machine-checked against the telemetry — fabricated citations and cause-after-effect conclusions are flagged automatically.
            </p>
            <div className="flex flex-wrap gap-2 pt-1">
              {(Object.keys(ROLE_META) as Array<keyof typeof ROLE_META>).map((r) => {
                const m = ROLE_META[r];
                const Icon = m.icon;
                return (
                  <span key={r} className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface-1 px-2.5 py-1 text-xs text-ink-2" title={m.blurb}>
                    <Icon className="h-3.5 w-3.5" style={{ color: m.color }} aria-hidden /> {m.label}
                  </span>
                );
              })}
            </div>
          </section>

          {error && (
            <div className="flex items-start justify-between gap-3 rounded-lg border border-crit/50 bg-crit/10 px-4 py-3 text-sm text-[#ffb0b0]">
              <span>{error}</span>
              <button onClick={() => setError(null)} aria-label="Dismiss">
                <X className="h-4 w-4" />
              </button>
            </div>
          )}
          {noLLM && (
            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-warn/40 bg-warn/10 px-4 py-3 text-sm text-warn">
              <KeyRound className="h-4 w-4" /> This deployment has no shared LLM key. Add your own free Gemini key in Settings to run live — or watch a recorded investigation below.
              <button onClick={() => setSettingsOpen(true)} className="rounded-md border border-warn/50 px-2 py-1 text-xs hover:bg-warn/10">
                Open settings
              </button>
            </div>
          )}

          <section className="space-y-4">
            <div className="flex items-end justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold text-ink">Page the war room</h2>
                <p className="text-sm text-ink-2">Each scenario injects a realistic fault (with red herrings) into a simulated 15-component e-commerce platform. Every run uses a fresh random seed.</p>
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {scenarios.map((s) => (
                <article key={s.id} className="flex flex-col rounded-xl border border-line bg-surface-1 p-4 transition-colors hover:border-ink-3">
                  <div className="mb-2 flex flex-wrap items-center gap-1.5">
                    <Badge tone={s.difficulty === "hard" ? "crit" : s.difficulty === "medium" ? "warn" : "good"}>{s.difficulty}</Badge>
                    {s.tags.slice(0, 2).map((t) => (
                      <Badge key={t}>{t}</Badge>
                    ))}
                  </div>
                  <h3 className="font-semibold text-ink">{s.title}</h3>
                  <p className="mt-1 flex-1 text-[13px] leading-snug text-ink-2">{s.teaser}</p>
                  <button
                    onClick={() => start({ scenarioId: s.id })}
                    disabled={Boolean(noLLM)}
                    className="mt-3 inline-flex items-center justify-center gap-1.5 rounded-lg bg-crit px-3 py-2 text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Play className="h-4 w-4" /> Investigate
                  </button>
                </article>
              ))}
              <CustomIncident onStart={start} disabled={Boolean(noLLM)} />
            </div>
          </section>

          {(recordings.length > 0 || recent.length > 0) && (
            <section className="grid gap-4 lg:grid-cols-2">
              {recordings.length > 0 && (
                <Card title="Recorded investigations" icon={History}>
                  <ul className="divide-y divide-line">
                    {recordings.map((r) => (
                      <li key={r.file} className="flex items-center gap-3 px-4 py-2.5">
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm text-ink">{r.title}</div>
                          <div className="truncate text-[11.5px] text-ink-3">
                            {r.rootCause ?? ""} {r.durationMs ? `· ${fmtDuration(r.durationMs)}` : ""} {r.model ? `· ${r.model}` : ""}
                          </div>
                        </div>
                        <button
                          onClick={() =>
                            fetch(`/recordings/${r.file}.json`)
                              .then((x) => x.json())
                              .then((j) => playRecording(j.events))
                          }
                          className="inline-flex items-center gap-1 rounded-md border border-line px-2 py-1 text-xs text-ink-2 hover:bg-surface-3 hover:text-ink"
                        >
                          <Play className="h-3 w-3" /> Replay
                        </button>
                      </li>
                    ))}
                  </ul>
                </Card>
              )}
              {recent.length > 0 && (
                <Card title="Recent runs on this server" icon={History}>
                  <ul className="divide-y divide-line">
                    {recent.slice(0, 8).map((r) => (
                      <li key={r.id} className="flex items-center gap-3 px-4 py-2.5">
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm text-ink">{r.title}</div>
                          <div className="truncate text-[11.5px] text-ink-3">
                            {r.status} {r.rootCause ? `· ${r.rootCause}` : ""} {r.durationMs ? `· ${fmtDuration(r.durationMs)}` : ""}
                          </div>
                        </div>
                        <a href={`/?run=${r.id}`} className="inline-flex items-center gap-1 rounded-md border border-line px-2 py-1 text-xs text-ink-2 hover:bg-surface-3 hover:text-ink">
                          Open
                        </a>
                      </li>
                    ))}
                  </ul>
                </Card>
              )}
            </section>
          )}

          <HowItWorks />
        </main>
      )}

      <footer className="mt-auto border-t border-line px-6 py-4 text-center text-[11px] text-ink-3">
        WarRoom · built for the Zyrelyx Global AI Hackathon 2026 · simulated telemetry, real agents · reports are drafts for human review
      </footer>

      {settingsOpen && (
        <SettingsDialog
          apiKey={apiKey}
          mode={mode}
          health={health}
          onClose={() => setSettingsOpen(false)}
          onSave={(k, m) => {
            setApiKey(k);
            setMode(m);
            if (k) sessionStorage.setItem("warroom.apiKey", k);
            else sessionStorage.removeItem("warroom.apiKey");
            localStorage.setItem("warroom.mode", m);
            setSettingsOpen(false);
          }}
        />
      )}
    </div>
  );
}

function CustomIncident({ onStart, disabled }: { onStart: (b: Record<string, unknown>) => void; disabled: boolean }) {
  const [tab, setTab] = useState<"logs" | "json">("logs");
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  if (!open)
    return (
      <article className="flex flex-col rounded-xl border border-dashed border-line bg-surface-1/50 p-4">
        <div className="mb-2">
          <Badge tone="accent">your data</Badge>
        </div>
        <h3 className="font-semibold text-ink">Bring your own incident</h3>
        <p className="mt-1 flex-1 text-[13px] leading-snug text-ink-2">Paste raw logs, or upload a JSON telemetry bundle (logs, metrics, traces, changes) exported from your stack.</p>
        <button onClick={() => setOpen(true)} className="mt-3 inline-flex items-center justify-center gap-1.5 rounded-lg border border-line px-3 py-2 text-sm text-ink hover:bg-surface-3">
          <Upload className="h-4 w-4" /> Add telemetry
        </button>
      </article>
    );

  const submit = () => {
    setErr(null);
    if (tab === "logs") {
      if (title.trim().length < 3) return setErr("Describe the alert (e.g. “Checkout 5xx above 5%”).");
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
    <article className="flex flex-col gap-2 rounded-xl border border-accent/50 bg-surface-1 p-4 sm:col-span-2 lg:col-span-3">
      <div className="flex items-center gap-2">
        <h3 className="font-semibold text-ink">Bring your own incident</h3>
        <div className="ml-auto flex rounded-lg border border-line p-0.5 text-xs">
          {(["logs", "json"] as const).map((t) => (
            <button key={t} onClick={() => setTab(t)} className={cx("rounded-md px-2.5 py-1", tab === t ? "bg-surface-3 text-ink" : "text-ink-2")}>
              {t === "logs" ? "Paste logs" : "JSON bundle"}
            </button>
          ))}
        </div>
        <button onClick={() => setOpen(false)} aria-label="Close" className="text-ink-3 hover:text-ink">
          <X className="h-4 w-4" />
        </button>
      </div>
      {tab === "logs" && (
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Alert title, e.g. “Checkout 5xx above 5%”" className="rounded-lg border border-line bg-bg px-3 py-2 text-sm text-ink outline-none focus:border-accent" />
      )}
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={8}
        spellCheck={false}
        placeholder={
          tab === "logs"
            ? "2026-12-05T14:02:11Z ERROR [payments-svc] TimeoutError: pool exhausted\n{\"ts\":\"2026-12-05T14:02:12Z\",\"level\":\"error\",\"service\":\"orders-svc\",\"message\":\"upstream 504\"}"
            : '{ "alert": { "title": "…", "service": "…" }, "logs": [...], "metrics": {...}, "changes": [...] }'
        }
        className="scroll-thin rounded-lg border border-line bg-bg px-3 py-2 font-mono text-xs text-ink outline-none focus:border-accent"
      />
      <div className="flex flex-wrap items-center gap-3">
        {tab === "json" && (
          <>
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-line px-2.5 py-1.5 text-xs text-ink-2 hover:bg-surface-3">
              <Upload className="h-3.5 w-3.5" /> Load file
              <input type="file" accept="application/json,.json" className="hidden" onChange={async (e) => e.target.files?.[0] && setText(await e.target.files[0].text())} />
            </label>
            <a href="/api/sample-bundle" className="inline-flex items-center gap-1.5 text-xs text-accent hover:underline">
              <FlaskConical className="h-3.5 w-3.5" /> Download a sample bundle
            </a>
          </>
        )}
        {err && <span className="text-xs text-[#ff9a9a]">{err}</span>}
        <button onClick={submit} disabled={disabled} className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-crit px-3 py-2 text-sm font-medium text-white hover:opacity-90 disabled:opacity-40">
          <Play className="h-4 w-4" /> Investigate
        </button>
      </div>
    </article>
  );
}

function SettingsDialog({ apiKey, mode, health, onClose, onSave }: { apiKey: string; mode: RunMode; health: Health | null; onClose: () => void; onSave: (k: string, m: RunMode) => void }) {
  const [k, setK] = useState(apiKey);
  const [m, setM] = useState<RunMode>(mode);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div className="fade-in w-full max-w-lg rounded-xl border border-line bg-surface-1 p-5" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Settings">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="font-semibold text-ink">Settings</h2>
          <button onClick={onClose} aria-label="Close">
            <X className="h-4 w-4 text-ink-2" />
          </button>
        </div>
        <label className="block text-sm text-ink">Your Gemini API key (optional)</label>
        <p className="mb-2 text-xs text-ink-2">
          Free at{" "}
          <a className="text-accent hover:underline" href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">
            aistudio.google.com/apikey
          </a>
          . Kept in this browser tab only (sessionStorage), sent with each run, never stored or logged by the server.
        </p>
        <input type="password" value={k} onChange={(e) => setK(e.target.value.trim())} placeholder="AIza…" className="w-full rounded-lg border border-line bg-bg px-3 py-2 font-mono text-sm text-ink outline-none focus:border-accent" />
        <div className="mt-5 text-sm text-ink">Investigation depth</div>
        <div className="mt-2 grid grid-cols-2 gap-2">
          {(["standard", "lean"] as const).map((x) => (
            <button key={x} onClick={() => setM(x)} className={cx("rounded-lg border p-3 text-left", m === x ? "border-accent bg-accent/10" : "border-line")}>
              <div className="text-sm font-medium text-ink">{x === "standard" ? "Standard" : "Lean"}</div>
              <div className="text-xs text-ink-2">{x === "standard" ? "4 specialists, up to 2 skeptic rounds (~15–30 LLM calls)" : "≤3 specialists, 1 round — kinder to free-tier quotas"}</div>
            </button>
          ))}
        </div>
        {health && (
          <div className="mt-5 rounded-lg border border-line bg-bg p-3 text-[11.5px] text-ink-2">
            <div>Server key: {health.llm.gemini ? "configured" : "none"} · fallback: {health.llm.fallback ?? "none"} · storage: {health.storage}</div>
            <div className="mt-1 font-mono">smart: {health.llm.smart.join(" → ")}</div>
            <div className="font-mono">fast: {health.llm.fast.join(" → ")}</div>
          </div>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <button onClick={onClose} className="rounded-lg border border-line px-3 py-1.5 text-sm text-ink-2">
            Cancel
          </button>
          <button onClick={() => onSave(k, m)} className="rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-bg">
            Save
          </button>
        </div>
      </div>
    </div>
  );
}
