import { z } from "zod";
import { METRIC_META } from "../sim/topology";
import { LOG_LEVEL_RANK, type LogEntry, type LogLevel, type Span, type Trace } from "../sim/types";
import { baselineLength, detectShift, downsample, formatRelChange, quantile, round } from "../telemetry/analysis";
import type { TelemetryStore } from "../telemetry/store";
import { requireService, signature, timeWindow, truncate } from "./common";
import { defineTool, ToolInputError } from "./types";

const timeArg = (what: string) => z.string().optional().describe(`${what} as HH:MM (UTC) on the incident date. Defaults to the ${what === "Start" ? "beginning" : "end"} of the telemetry window.`);
const LEVELS = ["DEBUG", "INFO", "WARN", "ERROR", "FATAL"] as const;

// ---------------------------------------------------------------------------
// Logs
// ---------------------------------------------------------------------------

export const searchLogs = defineTool({
  name: "search_logs",
  description:
    "Search structured service logs. Returns match counts, a 5-minute histogram (when did it start?), the most frequent message signatures, and example lines with evidence refs (L-…). Use `contains` for case-insensitive text match; separate alternatives with |.",
  schema: z.object({
    service: z.string().optional().describe("Service id, e.g. payments-svc. Omit to search all services."),
    min_level: z.enum(LEVELS).optional().describe("Minimum severity. Default WARN."),
    contains: z.string().optional().describe("Case-insensitive substring filter; use a|b for OR."),
    start: timeArg("Start"),
    end: timeArg("End"),
    limit: z.coerce.number().optional().describe("Max example lines (default 8, max 20)."),
  }),
  run(args, store) {
    const { from, to } = timeWindow(store, args.start, args.end);
    const service = args.service ? requireService(store, args.service) : undefined;
    const minRank = LOG_LEVEL_RANK[(args.min_level ?? "WARN") as LogLevel];
    const needles = args.contains
      ? args.contains
          .toLowerCase()
          .split("|")
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
    const limit = Math.max(1, Math.min(20, Math.round(args.limit ?? 8)));

    const matches = store.logs.filter(
      (l) =>
        l.ts >= from &&
        l.ts <= to &&
        (!service || l.service === service) &&
        LOG_LEVEL_RANK[l.level] >= minRank &&
        (needles.length === 0 || needles.some((n) => l.message.toLowerCase().includes(n))),
    );

    // Signature groups.
    const groups = new Map<string, { sig: string; service: string; level: LogLevel; count: number; first: LogEntry; last: LogEntry }>();
    for (const l of matches) {
      const key = `${l.service}|${l.level}|${signature(l.message)}`;
      const g = groups.get(key);
      if (g) {
        g.count++;
        g.last = l;
      } else groups.set(key, { sig: signature(l.message), service: l.service, level: l.level, count: 1, first: l, last: l });
    }
    const top = [...groups.values()].sort((a, b) => b.count - a.count).slice(0, 8);

    // 5-minute histogram over the requested window.
    const bucketMs = 5 * 60_000;
    const histogram: Record<string, number> = {};
    for (let t = from - (from % bucketMs); t <= to; t += bucketMs) histogram[store.fmt(t)] = 0;
    for (const l of matches) {
      const k = store.fmt(l.ts - (l.ts % bucketMs));
      if (k in histogram) histogram[k]++;
    }

    // Examples: first occurrence of each top signature, then most recent lines.
    const picked = new Map<string, LogEntry>();
    for (const g of top) if (picked.size < limit) picked.set(g.first.id, g.first);
    for (let i = matches.length - 1; i >= 0 && picked.size < limit; i--) picked.set(matches[i].id, matches[i]);
    const examples = [...picked.values()].sort((a, b) => a.ts - b.ts);

    return {
      content: {
        total_matches: matches.length,
        window: `${store.fmt(from)}-${store.fmt(to)} UTC`,
        histogram_5min: matches.length ? histogram : undefined,
        top_signatures: top.map((g) => ({
          service: g.service,
          level: g.level,
          count: g.count,
          first_seen: store.fmt(g.first.ts, true),
          last_seen: store.fmt(g.last.ts, true),
          example_ref: g.first.id,
          signature: g.sig,
        })),
        lines: examples.map((l) => ({
          ref: l.id,
          time: store.fmt(l.ts, true),
          service: l.service,
          level: l.level,
          message: truncate(l.message),
          ...(l.traceId ? { trace: l.traceId } : {}),
        })),
      },
      refs: examples.map((l) => l.id),
      summary: `${matches.length} log lines${service ? ` in ${service}` : ""}${needles.length ? ` matching "${args.contains}"` : ""}; ${groups.size} distinct signatures`,
      services: service ? [service] : [...new Set(top.map((g) => g.service))],
    };
  },
});

// ---------------------------------------------------------------------------
// Metrics
// ---------------------------------------------------------------------------

export const queryMetric = defineTool({
  name: "query_metric",
  description:
    "Fetch one metric time series (1-minute resolution, downsampled to ≤30 points) with baseline median, min/max, detected onset of a sustained shift, and the evidence ref M:<service>/<metric>.",
  schema: z.object({
    service: z.string().describe("Service id, e.g. payments-db"),
    metric: z.string().describe("Metric name, e.g. queries_per_s (see topology for each service's metrics)"),
    start: timeArg("Start"),
    end: timeArg("End"),
  }),
  run(args, store) {
    const service = requireService(store, args.service);
    const metric = args.metric.trim();
    const series = store.series(service, metric);
    if (!series) {
      const available = store.services.get(service)?.metrics ?? [];
      throw new ToolInputError(`Metric "${metric}" not found for ${service}. Available: ${available.join(", ")}`);
    }
    const { from, to } = timeWindow(store, args.start, args.end);
    const i0 = Math.max(0, store.minuteIndex(from));
    const i1 = Math.min(series.points.length, Math.max(i0 + 1, store.minuteIndex(to) + 1));
    const slice = series.points.slice(i0, i1);
    const meta = METRIC_META[metric];
    const shift = detectShift(series.points, { baselineEnd: baselineLength(series.points.length), ratio: meta?.ratio });
    const ds = downsample(slice, 30, metric === "pod_restarts" ? "max" : "mean");
    const decimals = meta?.decimals ?? 2;
    const ref = `M:${service}/${metric}`;
    const base = shift?.baselineMedian ?? quantile(series.points.slice(0, baselineLength(series.points.length)), 0.5);

    return {
      content: {
        ref,
        unit: series.unit,
        description: meta?.description,
        resolution: ds.factor === 1 ? "1m" : `${ds.factor}m avg`,
        baseline_median: round(base, decimals),
        window_min: round(Math.min(...slice), decimals),
        window_max: round(Math.max(...slice), decimals),
        last: round(slice[slice.length - 1], decimals),
        sustained_shift: shift
          ? {
              onset: store.fmt(store.start + shift.onsetIndex * store.stepMs),
              direction: shift.direction,
              peak: round(shift.peak, decimals),
              change: formatRelChange(shift.relChange),
            }
          : "none detected",
        points: ds.values.map((v, i) => [store.fmt(store.start + (i0 + i * ds.factor) * store.stepMs), round(v, decimals)]),
      },
      refs: [ref],
      summary: shift
        ? `${ref}: ${shift.direction} ${formatRelChange(shift.relChange)} from ${store.fmt(store.start + shift.onsetIndex * store.stepMs)}`
        : `${ref}: no sustained shift`,
      services: [service],
    };
  },
});

export const scanAnomalies = defineTool({
  name: "scan_anomalies",
  description:
    "Scan every metric of every service (or one service) for sustained level shifts versus the baseline window. Returns anomalies ordered by onset time — the earliest shifts are often closest to the cause.",
  schema: z.object({
    service: z.string().optional().describe("Restrict to one service."),
    start: timeArg("Start"),
    end: timeArg("End"),
    limit: z.coerce.number().optional().describe("Max anomalies (default 14, max 25)."),
  }),
  run(args, store) {
    const service = args.service ? requireService(store, args.service) : undefined;
    const { from, to } = timeWindow(store, args.start, args.end);
    const limit = Math.max(1, Math.min(25, Math.round(args.limit ?? 14)));
    const found: Array<{ ref: string; onsetTs: number; score: number; row: Record<string, unknown> }> = [];
    for (const s of store.metrics) {
      if (service && s.service !== service) continue;
      const meta = METRIC_META[s.metric];
      const shift = detectShift(s.points, { baselineEnd: baselineLength(s.points.length), ratio: meta?.ratio });
      if (!shift) continue;
      const onsetTs = store.start + shift.onsetIndex * store.stepMs;
      if (onsetTs < from || onsetTs > to) continue;
      const d = meta?.decimals ?? 2;
      const ref = `M:${s.service}/${s.metric}`;
      found.push({
        ref,
        onsetTs,
        score: shift.score,
        row: {
          ref,
          onset: store.fmt(onsetTs),
          direction: shift.direction,
          baseline: round(shift.baselineMedian, d),
          peak: round(shift.peak, d),
          change: formatRelChange(shift.relChange),
          strength: Math.round(shift.score),
        },
      });
    }
    // Keep the strongest, then present chronologically.
    const kept = found.sort((a, b) => b.score - a.score).slice(0, limit).sort((a, b) => a.onsetTs - b.onsetTs || b.score - a.score);
    return {
      content: {
        method: "robust z-score vs first 20 min baseline; onset = first of 3 consecutive minutes beyond 4 sigma",
        total_anomalous_series: found.length,
        anomalies: kept.map((k) => k.row),
      },
      refs: kept.map((k) => k.ref),
      summary: `${found.length} anomalous series${service ? ` in ${service}` : ""}; earliest ${kept[0] ? `${kept[0].ref} @ ${store.fmt(kept[0].onsetTs)}` : "n/a"}`,
      services: [...new Set(kept.map((k) => k.ref.slice(2).split("/")[0]))],
    };
  },
});

// ---------------------------------------------------------------------------
// Traces
// ---------------------------------------------------------------------------

function criticalPath(trace: Trace): string {
  const children = new Map<string | null, Span[]>();
  for (const s of trace.spans) {
    const list = children.get(s.parentId) ?? [];
    list.push(s);
    children.set(s.parentId, list);
  }
  const parts: string[] = [];
  let node = (children.get(null) ?? [])[0];
  let guard = 0;
  while (node && guard++ < 12) {
    parts.push(`${node.service}:${truncate(node.operation, 48)} ${Math.round(node.durationMs)}ms${node.status === "error" ? " ✗" : ""}`);
    const kids = children.get(node.spanId) ?? [];
    node = kids.sort((a, b) => b.durationMs - a.durationMs)[0];
  }
  return parts.join(" > ");
}

/** The deepest errored span — where the error originated. */
function originError(trace: Trace): string | undefined {
  const errored = trace.spans.filter((s) => s.status === "error");
  const origin = errored.find((s) => !errored.some((c) => c.parentId === s.spanId));
  return origin ? `${origin.service}: ${truncate(origin.error ?? "error", 160)}` : undefined;
}

export const searchTraces = defineTool({
  name: "search_traces",
  description:
    "Search sampled distributed traces. Returns latency percentiles, error ratio, the hottest span operations (where time is spent), error origins (deepest failing span), and example traces with their critical path and refs (T-…).",
  schema: z.object({
    service: z.string().optional().describe("Only traces that touch this service."),
    endpoint: z.string().optional().describe("Substring of the endpoint, e.g. checkout."),
    status: z.enum(["error", "ok", "any"]).optional().describe("Default any."),
    min_duration_ms: z.coerce.number().optional(),
    start: timeArg("Start"),
    end: timeArg("End"),
    limit: z.coerce.number().optional().describe("Example traces (default 4, max 8)."),
  }),
  run(args, store) {
    const service = args.service ? requireService(store, args.service) : undefined;
    const { from, to } = timeWindow(store, args.start, args.end);
    const limit = Math.max(1, Math.min(8, Math.round(args.limit ?? 4)));
    const ep = args.endpoint?.toLowerCase();
    const matches = store.traces.filter(
      (t) =>
        t.ts >= from &&
        t.ts <= to &&
        (!service || t.spans.some((s) => s.service === service)) &&
        (!ep || t.endpoint.toLowerCase().includes(ep)) &&
        (!args.status || args.status === "any" || t.status === args.status) &&
        (args.min_duration_ms === undefined || t.durationMs >= args.min_duration_ms),
    );
    const durations = matches.map((t) => t.durationMs);

    const ops = new Map<string, { total: number; count: number; errors: number }>();
    const origins = new Map<string, number>();
    for (const t of matches) {
      for (const s of t.spans) {
        const key = `${s.service} ${truncate(s.operation, 60)}`;
        const o = ops.get(key) ?? { total: 0, count: 0, errors: 0 };
        o.total += s.durationMs;
        o.count++;
        if (s.status === "error") o.errors++;
        ops.set(key, o);
      }
      const origin = originError(t);
      if (origin) origins.set(origin, (origins.get(origin) ?? 0) + 1);
    }
    const nonRoot = [...ops.entries()].filter(([k]) => !k.startsWith("web-gateway "));
    const hot = nonRoot
      .sort((a, b) => b[1].total - a[1].total)
      .slice(0, 6)
      .map(([k, v]) => ({ span: k, avg_ms: Math.round(v.total / v.count), calls: v.count, errors: v.errors }));

    const sorted = [...matches].sort((a, b) => b.durationMs - a.durationMs);
    const examples = [...sorted.filter((t) => t.status === "error").slice(0, Math.ceil(limit / 2)), ...sorted]
      .filter((t, i, arr) => arr.findIndex((x) => x.id === t.id) === i)
      .slice(0, limit);

    return {
      content: {
        note: "Traces are head-sampled (~6/min).",
        matched: matches.length,
        error_ratio: matches.length ? round(matches.filter((t) => t.status === "error").length / matches.length, 3) : 0,
        duration_p50_ms: Math.round(quantile(durations, 0.5)),
        duration_p99_ms: Math.round(quantile(durations, 0.99)),
        hottest_spans: hot,
        error_origins: [...origins.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 5)
          .map(([origin, count]) => ({ origin, count })),
        examples: examples.map((t) => ({
          ref: t.id,
          time: store.fmt(t.ts, true),
          endpoint: t.endpoint,
          duration_ms: Math.round(t.durationMs),
          status: t.status,
          critical_path: criticalPath(t),
          ...(t.status === "error" ? { origin_error: originError(t) } : {}),
        })),
      },
      refs: examples.map((t) => t.id),
      summary: `${matches.length} traces${service ? ` via ${service}` : ""}${ep ? ` on ${args.endpoint}` : ""}; p99 ${Math.round(quantile(durations, 0.99))}ms; top error origin: ${[...origins.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "none"}`,
      services: service ? [service] : [...new Set(hot.map((h) => h.span.split(" ")[0]))].slice(0, 4),
    };
  },
});

export const getTrace = defineTool({
  name: "get_trace",
  description: "Show the full span tree of one trace (consecutive identical child calls are collapsed as ×N — useful for spotting N+1 query patterns).",
  schema: z.object({ trace_id: z.string().describe("Trace ref, e.g. T-9f3a1c0b") }),
  run(args, store) {
    const id = args.trace_id.trim().replace(/^t-/i, "T-").toLowerCase().replace(/^t-/, "T-");
    const trace = store.trace(id);
    if (!trace) throw new ToolInputError(`Trace ${args.trace_id} not found. Use refs returned by search_traces.`);
    const children = new Map<string | null, Span[]>();
    for (const s of trace.spans) {
      const list = children.get(s.parentId) ?? [];
      list.push(s);
      children.set(s.parentId, list);
    }
    const lines: string[] = [];
    const walk = (parent: string | null, depth: number) => {
      const kids = (children.get(parent) ?? []).sort((a, b) => a.startMs - b.startMs);
      for (let i = 0; i < kids.length && lines.length < 45; i++) {
        const s = kids[i];
        let j = i;
        while (j + 1 < kids.length && kids[j + 1].service === s.service && kids[j + 1].operation === s.operation && !children.has(kids[j + 1].spanId)) j++;
        const n = j - i + 1;
        const pad = "  ".repeat(depth);
        if (n > 1) {
          const avg = kids.slice(i, j + 1).reduce((a, b) => a + b.durationMs, 0) / n;
          lines.push(`${pad}${s.service} ${truncate(s.operation, 80)} ×${n} (avg ${Math.round(avg)}ms each)`);
          i = j;
          continue;
        }
        lines.push(`${pad}${s.service} ${truncate(s.operation, 80)} ${Math.round(s.durationMs)}ms${s.status === "error" ? ` ERROR: ${truncate(s.error ?? "", 120)}` : ""}`);
        walk(s.spanId, depth + 1);
      }
    };
    walk(null, 0);
    return {
      content: {
        ref: trace.id,
        time: store.fmt(trace.ts, true),
        endpoint: trace.endpoint,
        duration_ms: Math.round(trace.durationMs),
        status: trace.status,
        span_count: trace.spans.length,
        tree: lines,
      },
      refs: [trace.id],
      summary: `${trace.id} ${trace.endpoint} ${Math.round(trace.durationMs)}ms ${trace.status}`,
      services: [...new Set(trace.spans.map((s) => s.service))],
    };
  },
});

// ---------------------------------------------------------------------------
// Changes
// ---------------------------------------------------------------------------

export const listChanges = defineTool({
  name: "list_changes",
  description: "List deploys, config changes, feature-flag flips, secret rotations and infra maintenance in a time window, with refs (C-…).",
  schema: z.object({
    service: z.string().optional(),
    kind: z.enum(["deploy", "config", "feature_flag", "secret_rotation", "infra"]).optional(),
    start: timeArg("Start"),
    end: timeArg("End"),
  }),
  run(args, store) {
    const service = args.service ? requireService(store, args.service) : undefined;
    const { from, to } = timeWindow(store, args.start, args.end);
    const list = store.changes.filter((c) => c.ts >= from && c.ts <= to && (!service || c.service === service) && (!args.kind || c.kind === args.kind));
    return {
      content: {
        count: list.length,
        changes: list.map((c) => ({
          ref: c.id,
          time: store.fmt(c.ts, true),
          kind: c.kind,
          service: c.service,
          author: c.author,
          summary: c.summary,
          ...(c.details.from_version ? { version: `${c.details.from_version} -> ${c.details.to_version}` } : {}),
        })),
      },
      refs: list.map((c) => c.id),
      summary: `${list.length} changes${service ? ` on ${service}` : ""}: ${list.map((c) => `${c.id} ${c.kind}@${store.fmt(c.ts)}`).join(", ") || "none"}`,
      services: [...new Set(list.map((c) => c.service))],
    };
  },
});

export const getChange = defineTool({
  name: "get_change",
  description: "Full details of one change: metadata, configuration values and code diff when available.",
  schema: z.object({ change_id: z.string().describe("Change ref, e.g. C-4471") }),
  run(args, store) {
    const id = args.change_id.trim().toUpperCase().replace(/^C(\d)/, "C-$1");
    const c = store.change(id);
    if (!c) throw new ToolInputError(`Change ${args.change_id} not found. Use refs from list_changes.`);
    return {
      content: {
        ref: c.id,
        time: store.fmt(c.ts, true),
        kind: c.kind,
        service: c.service,
        author: c.author,
        summary: c.summary,
        details: c.details,
        ...(c.diff ? { diff: c.diff.split("\n").slice(0, 60) } : {}),
      },
      refs: [c.id],
      summary: `${c.id} ${c.kind} on ${c.service}: ${truncate(c.summary, 90)}`,
      services: [c.service],
    };
  },
});

// ---------------------------------------------------------------------------
// Topology / health snapshot (also embedded in every agent's context)
// ---------------------------------------------------------------------------

export type HealthStatus = "healthy" | "degraded" | "critical" | "unknown";

export interface ServiceHealth {
  id: string;
  kind: string;
  team: string;
  description: string;
  dependsOn: string[];
  metrics: string[];
  status: HealthStatus;
  notes: string[];
}

/** Dashboard-style snapshot at time `at`: which services look unhealthy. */
export function healthSnapshot(store: TelemetryStore, at: number): ServiceHealth[] {
  const idx = Math.min(store.minuteIndex(at), Math.floor((store.end - store.start) / store.stepMs) - 1);
  return [...store.services.values()].map((svc) => {
    const notes: string[] = [];
    let worst = 0;
    for (const metric of svc.metrics) {
      const s = store.series(svc.id, metric);
      if (!s || idx < 0) continue;
      const meta = METRIC_META[metric];
      const shift = detectShift(s.points.slice(0, idx + 1), { baselineEnd: baselineLength(s.points.length), ratio: meta?.ratio });
      if (!shift) continue;
      const sev = Math.min(2, shift.score >= 25 ? 2 : 1);
      worst = Math.max(worst, sev);
      notes.push(`${metric} ${formatRelChange(shift.relChange)} since ${store.fmt(store.start + shift.onsetIndex * store.stepMs)}`);
    }
    const hasData = svc.metrics.some((m) => store.series(svc.id, m));
    return {
      id: svc.id,
      kind: svc.kind,
      team: svc.team,
      description: svc.description,
      dependsOn: svc.dependsOn,
      metrics: svc.metrics,
      status: !hasData ? "unknown" : worst === 2 ? "critical" : worst === 1 ? "degraded" : "healthy",
      notes: notes.slice(0, 4),
    };
  });
}

export const ALL_TOOLS = [searchLogs, queryMetric, scanAnomalies, searchTraces, getTrace, listChanges, getChange];
