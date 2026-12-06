# WarRoom — an AI incident-response team that debugs production and proves it

**WarRoom** is an autonomous multi-agent system that investigates production incidents the way a good on-call team does. A **Commander** triages the page. Four **specialists** (logs, metrics, traces, changes) dig through telemetry with real tools. A **Skeptic** tries to falsify the leading theory. A **Scribe** writes the postmortem. Every claim cites evidence (`L-1832`, `M:payments-db/queries_per_s`, `T-9f3a1c0b`, `C-4471`), and deterministic guardrails check that evidence against the telemetry: fabricated citations and cause-after-effect conclusions are flagged, not trusted.

- **Live demo:** https://zyrelex.vercel.app (no sign-in; if the shared daily quota is used up, paste your own free Gemini key in **Settings**, or open **Recorded investigations** to replay real runs)
- **Video walkthrough:** _add your YouTube/Vimeo link here_
- Built for the Zyrelyx Global AI Hackathon (Dec 1–7, 2026)

---

## Why this exists

When a page fires, the first 30 minutes go to the same loop: open five dashboards, grep logs, scroll the deploy log, argue about whether the deploy 4 minutes ago did it. LLM "copilots" that summarise logs make this worse when they confidently blame the most recent change. WarRoom is built around the discipline that actually finds root causes:

- **Symptom ≠ cause.** Follow the dependency graph to where signals shifted *first*.
- **Cause precedes effect.** A change can only be the trigger if it happened before the first anomaly, and its diff or config must explain the mechanism.
- **Try to prove yourself wrong.** A dedicated Skeptic agent challenges the leading hypothesis. Objections trigger a follow-up investigation round.
- **Show your work.** Every finding links to raw evidence you can click and inspect.

## What you can do in the demo

1. **Page the war room** on one of 5 fault scenarios injected into a simulated 15-component e-commerce platform. Each run uses a fresh random seed. Every scenario contains deliberate red herrings: an innocent deploy minutes before an external outage, a memory leak introduced 35 minutes before the symptoms, benign warnings that also exist in the baseline.
2. Watch the agents work live (SSE stream): tool calls with arguments and outputs, the hypothesis board updating with calibrated confidence, the skeptic's checks, and services lighting up on the dependency map as they are queried.
3. Read the **incident report**: root cause, causal chain, timeline, ruled-out hypotheses, remediation, and three machine verification checks. Click any evidence chip to see the raw log line, the metric chart with its detected onset, a trace waterfall, or the change diff.
4. **Bring your own incident.** Paste raw logs (JSON lines or `timestamp LEVEL [service] message`), or upload a JSON telemetry bundle (logs, metrics, traces, changes). A sample bundle can be downloaded from the UI (`/api/sample-bundle`).
5. Download the postmortem as Markdown, or the full event log as JSON. Runs can be replayed later (`/?run=<id>`).

## Architecture

```mermaid
flowchart LR
  subgraph Client[Next.js client]
    UI[War-room UI<br/>topology · agents · hypotheses · report]
    R[(event reducer<br/>live = replay)]
  end
  subgraph Server[Next.js route handlers - Vercel functions]
    API[/POST /api/runs<br/>SSE stream/]
    ORCH[Orchestrator<br/>state machine + budgets]
    subgraph Agents
      CMD[Commander]
      LOGS[Logs]
      MET[Metrics]
      TRC[Traces]
      CHG[Changes]
      SKP[Skeptic]
      SCR[Scribe]
    end
    TOOLS[7 typed tools<br/>search_logs · query_metric · scan_anomalies<br/>search_traces · get_trace · list_changes · get_change]
    STORE[(Telemetry store<br/>indexed logs/metrics/traces/changes)]
    VERIFY[Deterministic guardrails<br/>citations · groundedness · causality]
    LLM[Resilient LLM client<br/>rate limit · retry · failover · circuit breaker]
  end
  SIM[Seeded fault simulator<br/>+ ground truth] --> STORE
  UP[Uploaded bundle / pasted logs] --> STORE
  UI -->|scenario / upload| API --> ORCH
  ORCH --> CMD & LOGS & MET & TRC & CHG & SKP & SCR
  LOGS & MET & TRC & CHG & SKP --> TOOLS --> STORE
  Agents --> LLM --> GEM[Gemini 3.5 Flash / Flash-Lite<br/>+ optional OpenAI-compatible fallback]
  ORCH --> VERIFY --> STORE
  ORCH -->|typed RunEvents| API -->|SSE| R --> UI
  API --> RS[(Run store<br/>memory or Upstash Redis)]
```

### The investigation state machine (`src/lib/orchestrator/run.ts`)

```
triage ─▶ investigate (specialists in parallel) ─▶ synthesize ─▶ challenge (skeptic)
              ▲                                                      │ weakened / refuted
              └──────────── follow-up plan (round 2) ◀───────────────┘
─▶ report (scribe) ─▶ deterministic verification ─▶ stored run
```

| Agent | Model role | Tools | Output (zod-validated) |
| --- | --- | --- | --- |
| Commander | smart | — (reasons over findings) | `TriagePlan`, `HypothesisBoard`, `FollowUpPlan` |
| Logs Analyst | fast | `search_logs` | `FindingsReport` |
| Metrics Analyst | fast | `scan_anomalies`, `query_metric` | `FindingsReport` |
| Traces Analyst | fast | `search_traces`, `get_trace` | `FindingsReport` |
| Change Analyst | fast | `list_changes`, `get_change`, `scan_anomalies` | `FindingsReport` |
| Skeptic | smart | all 7 tools | `SkepticVerdict` |
| Scribe | smart | — | `IncidentReport` |

**Key design decisions**

- **Structured output through forced function calls.** Each agent finishes by calling `submit_*`. Arguments are validated with zod, and schema errors go back to the model for up to two repair attempts. The same pattern works on Gemini (`mode: ANY` + `allowedFunctionNames`) and on OpenAI-compatible APIs (`tool_choice`).
- **ReAct loop with budgets** (`src/lib/agents/runtime.ts`). Specialists get a step budget. On the last step, or when the run budget says to wrap up, only the submit function is offered. Parallel tool calls inside one turn are supported.
- **Token-efficient tools.** Tools return aggregates rather than raw dumps: log signature groups plus a 5-minute histogram, downsampled series with robust-statistics onset detection, a hot-span breakdown, the error origin (deepest failing span), and N+1 detection (repeated child spans collapsed as `×N`).
- **Model routing by role.** Many cheap specialist calls go to Flash-Lite, while reasoning-heavy commander, skeptic and scribe calls go to Flash. Free-tier quotas are per model, so this also roughly doubles throughput.
- **One event protocol** (`src/lib/orchestrator/events.ts`). The orchestrator emits typed events, the API streams them as SSE, and the UI folds them with a pure reducer. Stored runs and recordings replay through the same reducer.

### Reliability & failure handling

| Failure | Handling |
| --- | --- |
| Gemini 429 (per-minute) | Honour `RetryInfo.retryDelay` / `Retry-After`, pause that model's token bucket, then retry with exponential backoff and jitter |
| Daily quota exhausted / bad key / model retired | Classify (`quota_exhausted`, `auth`, `not_found`), open a process-wide circuit breaker for that target, fail over to the next model or provider in the chain |
| 503 overloaded / timeouts / malformed function call | Retry (bounded), then fail over |
| Model answers in prose instead of calling the tool | Nudge, up to 2 times, then fail the agent |
| Invalid structured output | zod error fed back for repair (max 2) |
| A specialist fails | Reported in the UI; synthesis continues with the remaining findings |
| Commander triage fails | Default plan (all specialists) |
| Scribe fails or budget runs out | Deterministic report assembled from the hypothesis board, flagged as *degraded* |
| Platform timeout | Run deadline (`RUN_MAX_SECONDS`) below Vercel's 300 s; agents wrap up early as the deadline nears |
| Client disconnects | Request abort propagates to every in-flight LLM call |
| Public demo abuse | Per-IP rate limit plus a daily cap on the shared key (Redis-backed when configured); visitors can bring their own key, which is never stored |
| Gemini 3 thought signatures | Raw model parts are replayed verbatim on the next turn |

### Deterministic guardrails (`src/lib/orchestrator/verify.ts`)

No LLM is involved in judging the LLMs:

1. **Citation resolution.** Every ref in findings and in the report is resolved against the telemetry store. Unresolvable refs are struck through in the UI, and specialists' unverifiable refs are flagged to the Commander before synthesis.
2. **Groundedness.** The share of timeline and evidence claims backed by at least one valid ref.
3. **Causality check.** The claimed triggering change must precede the first sustained anomaly (robust z-score, 3-point persistence) of the alerting metric or the cited metrics.

## The simulator (`src/lib/sim`)

A seeded, deterministic model of a small e-commerce platform: 7 services, 4 Postgres databases, Redis, Kafka and 2 external SaaS dependencies. Logs, metrics, traces and changes are all derived from one per-minute "world state", so the signals stay mutually consistent: a saturated pool appears in `db_pool_wait_ms`, in timeout log lines, and in `db.pool.acquire` spans. Error log lines carry the IDs of errored traces from the same minute. Pods are renamed on each deploy.

| Scenario | Root cause (hidden from agents) | Red herrings |
| --- | --- | --- |
| Checkout timeouts during lunch peak | `payments-svc` deploy adds an un-indexed per-item query inside a transaction (N+1), so the connection pool is exhausted | catalog CDN deploy, checkout feature flag |
| Product pages crawling | Feature flag puts a timestamp into a cache key, so the hit rate drops to 0%, catalog-db saturates and Redis evicts keys | auth library deploy 3 min earlier with new warnings, Redis upgrade |
| Checkouts failing, payments fast but wrong | Secret rotation revokes the provider API key, which `payments-svc` caches at start-up, so the provider returns 401s | orders deploy, DB vacuum blip, "provider" errors that look like an outage |
| Intermittent 503s on order APIs | Memory leak deployed **35 min** before symptoms leads to OOMKilled pods and 503 bursts | gateway rate-limit change 3 min before, autoscaler event |
| Checkout errors right after a payments deploy | **External** payment provider outage (probes fail) | a payments deploy 4 min earlier that only changed log format |

Each scenario carries machine-checkable ground truth (root-cause service, acceptable categories, triggering change, key evidence), which the eval harness uses.

## Evaluation

```bash
npm run eval -- --seeds 2 --mode standard     # needs GEMINI_API_KEY
```

The harness runs every scenario × seed through the full agent team and grades each report deterministically (`src/lib/eval/grade.ts`): correct root-cause service, acceptable category, correct triggering change (or correctly *none*), key-evidence recall, and citation precision. Results are written to `eval/RESULTS.md` and `eval/results.json`. Only numbers produced by this script are reported.

**Latest results** (2026-12-06, `standard` mode, Gemini 3.5 Flash + 3.5 Flash-Lite, 5 scenarios × 2 unseen seeds; full table in [`eval/RESULTS.md`](eval/RESULTS.md)):

| Metric | Result |
| --- | --- |
| Correct root cause (service + category + exact triggering change, or correctly none) | **10 / 10** |
| Citations that resolve in the telemetry | **100%** |
| Causality check (trigger precedes first anomaly) | ok in 8 / 8 runs that claimed a trigger |
| Key-evidence recall | 0.83 |
| Median wall-clock per investigation | 90 s (max 164 s) |
| Mean LLM calls per investigation | 21.1 |

This includes both red-herring traps: the innocent payments deploy 4 minutes before an external provider outage, and a memory leak deployed ~35 minutes before its symptoms. Caveat: 10 runs over 5 scenarios written by the author is a small sample, not a general benchmark of incident-response ability. The ten runs are bundled as replays (**Recorded investigations** on the landing page, `public/recordings/`).

## Running locally

Requirements: Node 22+.

```bash
npm install
cp .env.example .env.local        # add GEMINI_API_KEY (free: https://aistudio.google.com/apikey)
npm run check:llm                 # verifies the key, lists available Flash models, makes a test call
npm run dev                       # http://localhost:3000
```

Without a server key the UI still works: paste your own Gemini key in **Settings**. It's kept in `sessionStorage` and sent only with your runs.

```bash
npm test            # 28 unit/integration tests (simulator, tools, guardrails, grading, LLM adapters, orchestrator)
npm run typecheck
npm run lint
npm run record -- --scenarios checkout-timeouts --seed 7   # save a real run to public/recordings for replay
```

> On Windows, run vitest from a path with an upper-case drive letter (`E:\…`). A lower-case `e:\` cwd loads vitest twice.

## Deploying (Vercel, free tier)

1. Push this repo to GitHub and import it in Vercel (framework: Next.js, no build settings needed).
2. Add environment variables: `GEMINI_API_KEY` (required for the shared demo key). Optionally add **Upstash for Redis** from the Vercel Marketplace, which sets `KV_REST_API_URL` / `KV_REST_API_TOKEN` automatically, so run links and rate limits work across serverless instances.
3. Deploy. `/api/runs` declares `maxDuration = 300` and runs stay under `RUN_MAX_SECONDS` (default 270).
4. Check `/api/health` in an incognito window.

All configuration is documented in [`.env.example`](.env.example).

## Upload format (bring your own telemetry)

```jsonc
{
  "alert": { "title": "Checkout 5xx above 5%", "service": "web-gateway", "severity": "SEV2", "metric": "error_rate", "fired_at": "2026-12-05T14:05:00Z" },
  "services": [{ "id": "web-gateway", "kind": "gateway", "depends_on": ["orders-svc"] }],
  "logs": [{ "ts": "2026-12-05T14:02:11Z", "service": "payments-svc", "level": "ERROR", "message": "…", "trace_id": "9f3a1c0b" }],
  "metrics": { "start": "2026-12-05T13:00:00Z", "step_seconds": 60, "series": [{ "service": "payments-db", "metric": "queries_per_s", "unit": "qps", "points": [410, 415] }] },
  "traces": [{ "id": "9f3a1c0b", "ts": "…", "endpoint": "POST /api/checkout", "duration_ms": 30012, "status": "error", "spans": [] }],
  "changes": [{ "ts": "2026-12-05T13:58:00Z", "kind": "deploy", "service": "payments-svc", "summary": "…", "diff": "…" }]
}
```

Only `alert` and at least one signal are required. The schema is in `src/lib/telemetry/ingest.ts`.

## Project structure

```
src/
  app/                    Next.js App Router: page + route handlers (runs SSE, evidence, health, scenarios, sample bundle)
  components/             War-room UI (topology map, agent cards, hypothesis board, report, evidence drawer, charts)
  lib/
    agents/               prompts, zod output schemas, ReAct runtime with budgets
    orchestrator/         state machine, event protocol, verification guardrails, markdown renderer
    llm/                  provider-neutral types, Gemini + OpenAI-compatible adapters, rate limiter, resilient client
    tools/                7 typed investigation tools + health snapshot
    telemetry/            indexed store, robust anomaly detection, upload / raw-log ingestion
    sim/                  seeded platform simulator, trace templates, fault scenarios with ground truth
    eval/                 deterministic grader
    server/               run store (memory / Upstash Redis) + rate limiting
scripts/                  eval, record, LLM connectivity check
tests/                    vitest suites (+ scripted LLM test double and a mock OpenAI-compatible server)
```

## Limitations & honest notes

- The demo platform is simulated. Its telemetry is realistic, but it was designed by the author. Real-world use goes through the upload or paste path. Native connectors (Datadog, Prometheus, Loki, Tempo, GitHub deploys) are the obvious next step and would plug into the same `TelemetryBundle` interface.
- Reports are drafts for human review. Confidence values are model-estimated and not calibrated against a large benchmark.
- Free-tier Gemini quotas are small, so a full standard run takes about 15–30 LLM calls. Use **lean** mode or your own key if the shared quota runs out.
- Without Redis, run history is per serverless instance.

## Third-party components & disclosure

All application code, prompts, agent logic and scenarios were written during the Dec 1–7, 2026 sprint.

| Component | Use | License |
| --- | --- | --- |
| [Next.js](https://nextjs.org) 16, React 19 | app framework | MIT |
| [Tailwind CSS](https://tailwindcss.com) 4 | styling | MIT |
| [zod](https://zod.dev) 4 | schemas / validation / JSON Schema for tools | MIT |
| [lucide-react](https://lucide.dev) | icons | ISC |
| [Geist](https://vercel.com/font) font | typography | OFL |
| [Vitest](https://vitest.dev), [tsx](https://tsx.is), ESLint, TypeScript | dev tooling | MIT / Apache-2.0 |
| Google Gemini API (Gemini 3.5 Flash / Flash-Lite) | foundation models | Google API terms |
| Upstash Redis REST API (optional) | run persistence | service terms |

The project scaffold came from `create-next-app`. The chart colours follow a validated dark-surface palette.

## License

MIT. See [LICENSE](LICENSE).
