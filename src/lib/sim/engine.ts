import { Rng, hashString } from "./rng";
import { BASELINES, DB_POOL_MAX, METRIC_META, SERVICES } from "./topology";
import { baselineEmitters } from "./baseline-logs";
import { TRACE_TEMPLATES, type SpanTemplate } from "./trace-templates";
import type {
  Alert,
  ChangeEvent,
  ChangeKind,
  GroundTruth,
  LogEntry,
  LogLevel,
  MetricSeries,
  RemediationAction,
  Severity,
  Span,
  TelemetryBundle,
  Trace,
} from "./types";

export const WINDOW_MINUTES = 90;
export const STEP_MS = 60_000;
export const BASELINE_MINUTES = 20;
/** Twin dry-runs apply the action this many minutes after the alert fires. */
export const TWIN_DELAY_MINUTES = 5;
const MAX_LOGS_PER_EMITTER_MINUTE = 25;

export type LogFactory = (rng: Rng, minute: number) => string;

export interface Emitter {
  level: LogLevel;
  rate: number;
  make: LogFactory;
  /** Attach the id of an errored trace touching this service in the same minute. */
  errorLinked?: boolean;
}

export interface SpanFault {
  rate: number;
  message: string;
  /** Fail before calling downstream dependencies (e.g. connection refused). */
  failFast?: boolean;
}

export interface SvcState {
  values: Record<string, number>;
  emitters: Emitter[];
  fault: SpanFault | null;
  /** Multiplier on the span self-time of this service. */
  latencyMul: number;
}

export const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
export const ramp = (elapsed: number, over: number) => (over <= 0 ? 1 : clamp01(elapsed / over));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Gentle upward load trend plus a slow wobble — makes "normal" non-flat. */
export function loadFactor(minute: number): number {
  return 1 + 0.12 * (minute / WINDOW_MINUTES) + 0.04 * Math.sin(minute / 9);
}

export class World {
  readonly minutes: number;
  private readonly states: Record<string, SvcState>[];

  constructor(minutes: number) {
    this.minutes = minutes;
    this.states = [];
    for (let m = 0; m < minutes; m++) {
      const row: Record<string, SvcState> = {};
      const load = loadFactor(m);
      for (const svc of SERVICES) {
        const values: Record<string, number> = {};
        for (const [metric, base] of Object.entries(BASELINES[svc.id])) {
          const scaled = METRIC_META[metric]?.loadScaled ?? 0;
          values[metric] = base * (1 + (load - 1) * scaled);
        }
        row[svc.id] = { values, emitters: [...baselineEmitters(svc.id)], fault: null, latencyMul: 1 };
      }
      this.states.push(row);
    }
  }

  at(minute: number, service: string): SvcState {
    const row = this.states[Math.max(0, Math.min(this.minutes - 1, Math.floor(minute)))];
    const state = row[service];
    if (!state) throw new Error(`Unknown service in world: ${service}`);
    return state;
  }

  /** Run `fn` for each whole minute in [from, to). `elapsed` = minute - from. */
  during(
    service: string,
    from: number,
    to: number | null,
    fn: (state: SvcState, elapsed: number, minute: number) => void,
  ): void {
    const end = Math.min(this.minutes, to ?? this.minutes);
    for (let m = Math.max(0, Math.floor(from)); m < end; m++) fn(this.at(m, service), m - from, m);
  }

  /** Add a log emitter to a service for minutes in [from, to). */
  emit(
    service: string,
    from: number,
    to: number | null,
    level: LogLevel,
    rate: number | ((elapsed: number, minute: number) => number),
    make: LogFactory,
  ): void {
    this.during(service, from, to, (s, elapsed, minute) => {
      const r = typeof rate === "function" ? rate(elapsed, minute) : rate;
      if (r > 0) s.emitters.push({ level, rate: r, make, errorLinked: level === "ERROR" || level === "FATAL" });
    });
  }
}

export interface ChangeInput {
  minute: number;
  kind: ChangeKind;
  service: string;
  author: string;
  summary: string;
  details?: Record<string, string>;
  diff?: string;
  /** Suppress the automatic service log lines for this change. */
  silent?: boolean;
}

export interface SpanExtra {
  service: string;
  operation: string;
  durationMs: number;
  error?: string;
}

export interface ScenarioContext {
  rng: Rng;
  world: World;
  /** Minute (0-based within the window) at which the fault begins. */
  t0: number;
  ts(minute: number): number;
  change(input: ChangeInput): ChangeEvent;
  log(minute: number, service: string, level: LogLevel, message: string, pod?: string): void;
  pod(service: string, minute: number, index?: number): string;
  person(): string;
}

/**
 * How the simulated world responds to a remediation action. This is the
 * scenario's causal model, used by the digital twin: an action with no
 * matching remedy changes nothing, exactly as reverting an innocent change
 * would in a real system.
 */
export interface Remedy {
  action: RemediationAction;
  /** Fraction of the fault removed once the recovery completes (default 1). */
  strength?: number;
  /** Minutes from the action until the effect is complete (pods rolling, caches warming). */
  recoveryMinutes: number;
  /** What the action physically does in this world (shown in the twin result). */
  note: string;
  /** Custom post-action dynamics instead of the default blend toward the healthy world. */
  apply?: (world: World, healthy: World, fromMinute: number) => void;
  /** Services the action cannot heal (e.g. a third-party provider that stays down after failover). */
  keep?: string[];
}

export interface ScenarioPlan {
  alert: { minute: number; title: string; severity: Severity; service: string; metric?: string; description: string };
  truth: Omit<GroundTruth, "incidentStart">;
  /** Extra child spans to append under (service, operation) at a minute. */
  extraSpans?: (minute: number, service: string, operation: string, rng: Rng) => SpanExtra[];
  /** Actions that change the outcome in this world; anything else has no effect. */
  remedies?: Remedy[];
}

export interface ScenarioDef {
  id: string;
  title: string;
  teaser: string;
  difficulty: "easy" | "medium" | "hard";
  tags: string[];
  /** Services that must not receive random benign changes (keeps the puzzle fair). */
  quietServices?: string[];
  setup(ctx: ScenarioContext): ScenarioPlan;
}

const PEOPLE = ["maya.k", "j.okafor", "priya.s", "lucas.m", "chen.w", "sofia.r", "ana.p", "deniz.y", "tom.b"];

interface PendingLog {
  ts: number;
  service: string;
  level: LogLevel;
  message: string;
  pod?: string;
  errorLinked?: boolean;
}

export interface SimulateOptions {
  /** Apply a remediation action TWIN_DELAY_MINUTES after the alert (digital-twin dry run). */
  intervention?: { action: RemediationAction; delayMinutes?: number };
  /** Skip traces and logs: the twin only measures metrics. */
  metricsOnly?: boolean;
}

export interface SimulationResult {
  bundle: TelemetryBundle;
  truth: GroundTruth;
  /** Present when an intervention was simulated. */
  twin?: { action: RemediationAction; fixMinute: number; appliedAt: number; matched: { note: string; strength: number } | null };
}

export const sameAction = (a: RemediationAction, b: RemediationAction) =>
  a.type === b.type && a.target.trim().toLowerCase() === b.target.trim().toLowerCase();

/** Default recovery: every service drifts back toward the healthy world over `over` minutes. */
export function blendRecovery(world: World, healthy: World, from: number, over: number, strength = 1, keep: string[] = []): void {
  for (let m = Math.max(0, Math.floor(from)); m < world.minutes; m++) {
    const r = strength * ramp(m - from, over);
    if (r <= 0) continue;
    for (const svc of SERVICES) {
      if (keep.includes(svc.id)) continue;
      const s = world.at(m, svc.id);
      const h = healthy.at(m, svc.id);
      for (const k of Object.keys(s.values)) if (h.values[k] !== undefined) s.values[k] = lerp(s.values[k], h.values[k], r);
      s.latencyMul = lerp(s.latencyMul, h.latencyMul, r);
      if (s.fault) s.fault = r >= 0.98 ? null : { ...s.fault, rate: s.fault.rate * (1 - r) };
      const base = h.emitters.length;
      s.emitters = [...s.emitters.slice(0, base), ...s.emitters.slice(base).map((e) => ({ ...e, rate: e.rate * (1 - r) })).filter((e) => e.rate > 0.02)];
    }
  }
}

export function simulate(def: ScenarioDef, seed: number, opts: SimulateOptions = {}): SimulationResult {
  const root = new Rng(hashString(`${def.id}:${seed}`));
  const day = seed % 7;
  const start = Date.UTC(2026, 10, 23 + day, 12 + (seed % 5), 0, 0);
  const ts = (minute: number) => Math.round(start + minute * STEP_MS);
  const world = new World(WINDOW_MINUTES);
  const t0 = root.fork("t0").int(56, 63);

  const changes: ChangeEvent[] = [];
  const pendingLogs: PendingLog[] = [];
  const usedIds = new Set<string>();
  const idRng = root.fork("change-ids");
  const peopleRng = root.fork("people");

  // Pods are renamed on every deploy (new ReplicaSet hash).
  const podCache = new Map<string, string[]>();
  const podsAt = (service: string, minute: number): string[] => {
    const generation = changes.filter((c) => c.kind === "deploy" && c.service === service && c.ts <= ts(minute)).length;
    const key = `${service}:${generation}`;
    let pods = podCache.get(key);
    if (!pods) {
      const r = root.fork(`pods:${key}`);
      const rs = r.hex(5);
      pods = [0, 1, 2].map(() => `${service}-${rs}-${r.hex(5)}`);
      podCache.set(key, pods);
    }
    return pods;
  };

  const ctx: ScenarioContext = {
    rng: root.fork("scenario"),
    world,
    t0,
    ts,
    person: () => peopleRng.pick(PEOPLE),
    pod: (service, minute, index = 0) => podsAt(service, minute)[index % 3],
    log: (minute, service, level, message, pod) => pendingLogs.push({ ts: ts(minute), service, level, message, pod }),
    change: (input) => {
      let id: string;
      do id = `C-${idRng.int(1000, 9999)}`;
      while (usedIds.has(id));
      usedIds.add(id);
      const change: ChangeEvent = {
        id,
        ts: ts(input.minute),
        kind: input.kind,
        service: input.service,
        author: input.author,
        summary: input.summary,
        details: input.details ?? {},
        ...(input.diff ? { diff: input.diff } : {}),
      };
      changes.push(change);
      if (!input.silent) autoChangeLogs(change, input.minute);
      return change;
    },
  };

  function autoChangeLogs(c: ChangeEvent, minute: number) {
    const d = c.details;
    switch (c.kind) {
      case "deploy": {
        ctx.log(minute, c.service, "INFO", `Rolling update started ${d.from_version ?? "?"} -> ${d.to_version ?? "?"} (strategy=RollingUpdate maxSurge=1)`);
        for (let i = 0; i < 3; i++) {
          const m = minute + 0.6 + i * 0.7;
          ctx.log(m, c.service, "INFO", `Pod ready, serving version ${d.to_version ?? "?"}`, podsAt(c.service, m + 0.01)[i]);
        }
        ctx.log(minute + 2.7, c.service, "INFO", `Rollout complete: 3/3 pods on ${d.to_version ?? "?"}`);
        break;
      }
      case "config":
        ctx.log(minute + 0.2, c.service, "INFO", `Configuration reloaded: ${d.key ?? "config"} = ${d.new ?? "?"}`);
        break;
      case "feature_flag":
        ctx.log(minute + 0.1, c.service, "INFO", `Feature flag "${d.flag ?? "?"}" updated: ${d.old ?? "?"} -> ${d.new ?? "?"}`);
        break;
      case "infra":
        ctx.log(minute + 0.1, c.service, "INFO", `Maintenance: ${c.summary}`);
        break;
      case "secret_rotation":
        break;
    }
  }

  const plan = def.setup(ctx);
  addBenignChanges(root.fork("benign"), ctx, def.quietServices ?? [], t0);

  let twin: SimulationResult["twin"];
  if (opts.intervention) {
    const { action } = opts.intervention;
    const fixMinute = plan.alert.minute + (opts.intervention.delayMinutes ?? TWIN_DELAY_MINUTES);
    const remedy = plan.remedies?.find((r) => sameAction(r.action, action)) ?? null;
    if (remedy) {
      const healthy = new World(WINDOW_MINUTES);
      if (remedy.apply) remedy.apply(world, healthy, fixMinute);
      else blendRecovery(world, healthy, fixMinute, remedy.recoveryMinutes, remedy.strength ?? 1, remedy.keep);
    }
    twin = { action, fixMinute, appliedAt: ts(fixMinute), matched: remedy ? { note: remedy.note, strength: remedy.strength ?? 1 } : null };
  }

  const metrics = buildMetrics(world, root.fork("metrics"));
  const traces = opts.metricsOnly ? [] : buildTraces(world, root.fork("traces"), ts, plan);
  const logs = opts.metricsOnly ? [] : buildLogs(world, root.fork("logs"), ts, pendingLogs, traces, podsAt);
  changes.sort((a, b) => a.ts - b.ts);

  const alert: Alert = {
    id: `ALRT-${root.fork("alert").int(20000, 99999)}`,
    title: plan.alert.title,
    severity: plan.alert.severity,
    service: plan.alert.service,
    ...(plan.alert.metric ? { metric: plan.alert.metric } : {}),
    firedAt: ts(plan.alert.minute),
    description: plan.alert.description,
  };

  return {
    bundle: {
      meta: {
        source: "simulator",
        scenarioId: def.id,
        seed,
        title: def.title,
        start,
        end: ts(WINDOW_MINUTES),
        stepMs: STEP_MS,
      },
      services: SERVICES,
      alert,
      logs,
      metrics,
      traces,
      changes,
    },
    truth: { ...plan.truth, incidentStart: ts(t0) },
    ...(twin ? { twin } : {}),
  };
}

// ---------------------------------------------------------------------------
// Benign background changes (noise every real change log has)
// ---------------------------------------------------------------------------

const BENIGN: Array<Omit<ChangeInput, "minute" | "author">> = [
  {
    kind: "deploy",
    service: "notification-svc",
    summary: "Update order confirmation e-mail template copy",
    details: { from_version: "v4.3.1", to_version: "v4.3.2", commit: "e1c09aa" },
    diff: "--- a/templates/order_confirmation.mjml\n+++ b/templates/order_confirmation.mjml\n-  <mj-text>Thanks for your order!</mj-text>\n+  <mj-text>Thanks for shopping with us!</mj-text>",
  },
  {
    kind: "config",
    service: "catalog-svc",
    summary: "Increase search page size",
    details: { key: "search.page_size", old: "20", new: "24" },
  },
  { kind: "infra", service: "kafka", summary: "Rolling JVM security patch on broker-2 (no partition moves)", details: { ticket: "OPS-2291" } },
  {
    kind: "feature_flag",
    service: "auth-svc",
    summary: "Expand remember-me v2 rollout",
    details: { flag: "auth.remember_me_v2", old: "10%", new: "25%" },
  },
  {
    kind: "config",
    service: "web-gateway",
    summary: "Add X-Request-Source response header",
    details: { key: "headers.response.x_request_source", old: "unset", new: "enabled" },
  },
  {
    kind: "deploy",
    service: "catalog-svc",
    summary: "Fix typo in 'limited edition' product badge",
    details: { from_version: "v3.7.9", to_version: "v3.8.0", commit: "4be71d2" },
    diff: "--- a/src/badges.ts\n+++ b/src/badges.ts\n-  limited: 'Limted edition',\n+  limited: 'Limited edition',",
  },
  { kind: "infra", service: "redis-cache", summary: "Enable slowlog for commands slower than 10ms", details: { key: "slowlog-log-slower-than", new: "10000" } },
];

function addBenignChanges(rng: Rng, ctx: ScenarioContext, quiet: string[], t0: number) {
  const pool = rng.shuffle(BENIGN.filter((b) => !quiet.includes(b.service)));
  const count = rng.int(3, 4);
  for (const b of pool.slice(0, count)) {
    const early = rng.chance(0.75);
    const minute = early ? rng.int(4, Math.max(5, t0 - 20)) : rng.int(t0 + 14, WINDOW_MINUTES - 4);
    ctx.change({ ...b, minute: minute + rng.float(0, 0.9), author: ctx.person() });
  }
}

// ---------------------------------------------------------------------------
// Metrics
// ---------------------------------------------------------------------------

/**
 * Metrics for a window with no incident: same platform, load curve and noise
 * model as every scenario, a different random draw per `label`. Used to
 * backtest detection rules for false pages.
 */
export function healthyMetrics(label: string): MetricSeries[] {
  return buildMetrics(new World(WINDOW_MINUTES), new Rng(hashString(`healthy:${label}`)).fork("metrics"));
}

function buildMetrics(world: World, rng: Rng): MetricSeries[] {
  const out: MetricSeries[] = [];
  for (const svc of SERVICES) {
    for (const metric of svc.metrics) {
      const meta = METRIC_META[metric];
      const r = rng.fork(`${svc.id}/${metric}`);
      const points: number[] = [];
      for (let m = 0; m < world.minutes; m++) {
        let v = world.at(m, svc.id).values[metric] ?? 0;
        if (meta.noise > 0) v = meta.absNoise ? v + r.normal(0, meta.noise) : v * (1 + r.normal(0, meta.noise));
        if (meta.ratio) v = Math.max(0, Math.min(1, v));
        v = Math.max(0, v);
        if (metric === "db_pool_in_use") v = Math.min(DB_POOL_MAX, v);
        if (meta.integer) v = Math.round(v);
        const f = 10 ** meta.decimals;
        points.push(Math.round(v * f) / f);
      }
      out.push({ service: svc.id, metric, unit: meta.unit, points });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Traces
// ---------------------------------------------------------------------------

const KIND_BY_ID = new Map(SERVICES.map((s) => [s.id, s.kind]));

function buildTraces(world: World, rng: Rng, ts: (m: number) => number, plan: ScenarioPlan): Trace[] {
  const traces: Trace[] = [];
  for (let m = 0; m < world.minutes; m++) {
    for (const tpl of TRACE_TEMPLATES) {
      const n = tpl.perMinute;
      for (let i = 0; i < n; i++) {
        const r = rng.fork(`${m}:${tpl.root.operation}:${i}`);
        const id = `T-${r.hex(8)}`;
        const spans: Span[] = [];
        const at = m + r.float(0, 0.98);
        const res = buildSpan(tpl.root, null, 0, at, world, r, spans, plan);
        traces.push({
          id,
          ts: ts(at),
          endpoint: tpl.root.operation,
          durationMs: Math.round(res.end),
          status: res.error ? "error" : "ok",
          spans,
        });
      }
    }
  }
  return traces.sort((a, b) => a.ts - b.ts);
}

interface BuildResult {
  end: number;
  error?: string;
}

function sampleSelf(tpl: SpanTemplate, minute: number, world: World, r: Rng): number {
  const kind = KIND_BY_ID.get(tpl.service);
  const s = world.at(minute, tpl.service);
  if (kind === "database") {
    const q = s.values.query_latency_ms ?? 3;
    return r.latency(q, q * 4);
  }
  if (kind === "external") {
    const p = s.values.probe_latency_ms ?? 200;
    return r.latency(p, p * 3);
  }
  const [p50, p99] = tpl.selfMs ?? [0.5, 2];
  return r.latency(p50, p99) * s.latencyMul;
}

function buildSpan(
  tpl: SpanTemplate,
  parentId: string | null,
  startMs: number,
  minute: number,
  world: World,
  r: Rng,
  spans: Span[],
  plan: ScenarioPlan,
): BuildResult {
  const state = world.at(minute, tpl.service);
  const spanId = r.hex(8);
  const span: Span = {
    spanId,
    parentId,
    service: tpl.service,
    operation: tpl.operation,
    startMs: Math.round(startMs * 10) / 10,
    durationMs: 0,
    status: "ok",
  };
  spans.push(span);

  const self = sampleSelf(tpl, minute, world, r);
  let cursor = startMs + self * 0.3;
  let error: string | undefined;

  const faultHit = state.fault && r.chance(state.fault.rate) ? state.fault : null;
  if (faultHit?.failFast) {
    error = faultHit.message;
  } else {
    for (const child of tpl.children ?? []) {
      const childKind = KIND_BY_ID.get(child.service);
      // Connection-pool wait before DB calls.
      if (childKind === "database" && state.values.db_pool_wait_ms !== undefined) {
        const w = state.values.db_pool_wait_ms;
        if (w > 3) {
          const wait = Math.min(30_000, r.latency(w, w * 2.5));
          const timedOut = wait >= 30_000;
          spans.push({
            spanId: r.hex(8),
            parentId: spanId,
            service: tpl.service,
            operation: `db.pool.acquire ${child.service}`,
            startMs: Math.round(cursor * 10) / 10,
            durationMs: Math.round(wait),
            status: timedOut ? "error" : "ok",
            ...(timedOut ? { error: `timeout acquiring connection for ${child.service} after 30000ms` } : {}),
          });
          cursor += wait;
          if (timedOut) {
            error = `timeout acquiring connection for ${child.service} after 30000ms`;
            break;
          }
        }
      }

      const res = buildSpan(child, spanId, cursor, minute, world, r, spans, plan);
      cursor = res.end;
      if (res.error) {
        error = `${child.service} ${child.operation} failed: ${res.error}`;
        break;
      }

      // Cache miss -> fallback to the backing store.
      if (child.cacheOwner && child.missFallback) {
        const owner = world.at(minute, child.cacheOwner);
        const hit = owner.values.cache_hit_rate ?? world.at(minute, "redis-cache").values.hit_rate ?? 0.95;
        if (!r.chance(hit)) {
          const fb = buildSpan(child.missFallback, spanId, cursor, minute, world, r, spans, plan);
          cursor = fb.end;
          if (fb.error) {
            error = `${child.missFallback.service} failed: ${fb.error}`;
            break;
          }
        }
      }
    }

    if (!error && plan.extraSpans) {
      for (const extra of plan.extraSpans(minute, tpl.service, tpl.operation, r)) {
        spans.push({
          spanId: r.hex(8),
          parentId: spanId,
          service: extra.service,
          operation: extra.operation,
          startMs: Math.round(cursor * 10) / 10,
          durationMs: Math.round(extra.durationMs * 10) / 10,
          status: extra.error ? "error" : "ok",
          ...(extra.error ? { error: extra.error } : {}),
        });
        cursor += extra.durationMs;
        if (extra.error) {
          error = extra.error;
          break;
        }
      }
    }
    if (!error && faultHit) error = faultHit.message;
  }

  let end = cursor + self * 0.7;
  if (tpl.timeoutMs && end - startMs > tpl.timeoutMs) {
    end = startMs + tpl.timeoutMs;
    error = `deadline exceeded after ${tpl.timeoutMs}ms`;
  }
  span.durationMs = Math.round((end - startMs) * 10) / 10;
  if (error) {
    span.status = "error";
    span.error = error;
  }
  return { end, error };
}

// ---------------------------------------------------------------------------
// Logs
// ---------------------------------------------------------------------------

function buildLogs(
  world: World,
  rng: Rng,
  ts: (m: number) => number,
  pending: PendingLog[],
  traces: Trace[],
  podsAt: (service: string, minute: number) => string[],
): LogEntry[] {
  // minute -> service -> errored trace ids touching that service
  const errorTraces = new Map<string, string[]>();
  for (const t of traces) {
    if (t.status !== "error") continue;
    const minute = Math.floor((t.ts - ts(0)) / STEP_MS);
    for (const s of t.spans) {
      if (s.status !== "error") continue;
      const key = `${minute}:${s.service}`;
      const list = errorTraces.get(key) ?? [];
      if (!list.includes(t.id)) list.push(t.id);
      errorTraces.set(key, list);
    }
  }

  const raw: PendingLog[] = [...pending];
  for (let m = 0; m < world.minutes; m++) {
    for (const svc of SERVICES) {
      const state = world.at(m, svc.id);
      state.emitters.forEach((em, idx) => {
        const r = rng.fork(`${m}:${svc.id}:${idx}:${em.level}`);
        const n = Math.min(MAX_LOGS_PER_EMITTER_MINUTE, r.count(em.rate));
        for (let i = 0; i < n; i++) {
          const at = m + r.float(0, 0.999);
          raw.push({
            ts: ts(at),
            service: svc.id,
            level: em.level,
            message: em.make(r, m),
            errorLinked: em.errorLinked,
          });
        }
      });
    }
  }

  raw.sort((a, b) => a.ts - b.ts || a.service.localeCompare(b.service));
  const linkCounters = new Map<string, number>();
  const podRng = rng.fork("pods");
  return raw.map((l, i) => {
    const minute = Math.floor((l.ts - ts(0)) / STEP_MS);
    const kind = KIND_BY_ID.get(l.service);
    let pod = l.pod;
    if (!pod && (kind === "service" || kind === "gateway")) pod = podRng.pick(podsAt(l.service, minute));
    let traceId: string | undefined;
    if (l.errorLinked) {
      const key = `${minute}:${l.service}`;
      const list = errorTraces.get(key);
      if (list?.length) {
        const c = linkCounters.get(key) ?? 0;
        traceId = list[c % list.length];
        linkCounters.set(key, c + 1);
      }
    }
    return {
      id: `L-${1000 + i}`,
      ts: l.ts,
      service: l.service,
      level: l.level,
      message: l.message,
      ...(pod ? { pod } : {}),
      ...(traceId ? { traceId } : {}),
    };
  });
}
