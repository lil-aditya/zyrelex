import { z } from "zod";
import type { ChangeEvent, LogEntry, LogLevel, MetricSeries, ServiceDef, ServiceKind, TelemetryBundle, Trace } from "../sim/types";

/**
 * Bring-your-own-incident ingestion:
 *  - a JSON telemetry bundle (logs / metrics / traces / changes) exported from
 *    any observability stack, validated with zod; or
 *  - raw pasted log lines (JSON lines or "timestamp level [service] message").
 */

const time = z.union([z.string(), z.number()]).transform((v, ctx) => {
  const t = typeof v === "number" ? (v < 1e12 ? v * 1000 : v) : Date.parse(v);
  if (Number.isNaN(t)) {
    ctx.addIssue({ code: "custom", message: `invalid timestamp: ${v}` });
    return z.NEVER;
  }
  return t;
});
const LEVEL = z
  .string()
  .transform((s) => s.toUpperCase())
  .transform((s): LogLevel => (s.startsWith("FATAL") || s === "CRITICAL" ? "FATAL" : s.startsWith("ERR") ? "ERROR" : s.startsWith("WARN") ? "WARN" : s.startsWith("DEBUG") || s === "TRACE" ? "DEBUG" : "INFO"));
const svcId = z.string().min(1).max(80).transform((s) => s.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-"));

export const UploadBundle = z.object({
  title: z.string().max(200).optional(),
  alert: z.object({
    title: z.string().min(3).max(300),
    service: svcId,
    severity: z.enum(["SEV1", "SEV2", "SEV3"]).default("SEV2"),
    metric: z.string().optional(),
    description: z.string().max(2000).default(""),
    fired_at: time.optional(),
  }),
  services: z
    .array(z.object({ id: svcId, kind: z.enum(["gateway", "service", "database", "cache", "queue", "external"]).default("service"), team: z.string().default("unknown"), description: z.string().default(""), depends_on: z.array(svcId).default([]) }))
    .max(100)
    .default([]),
  logs: z.array(z.object({ ts: time, service: svcId, level: LEVEL.default("INFO"), message: z.string().max(4000), trace_id: z.string().optional() })).max(30_000).default([]),
  metrics: z
    .object({
      start: time,
      step_seconds: z.number().int().min(1).max(3600).default(60),
      series: z.array(z.object({ service: svcId, metric: z.string().min(1).max(80), unit: z.string().default(""), points: z.array(z.number()).max(2000) })).max(300),
    })
    .optional(),
  changes: z
    .array(
      z.object({
        id: z.string().optional(),
        ts: time,
        kind: z.enum(["deploy", "config", "feature_flag", "secret_rotation", "infra"]).default("deploy"),
        service: svcId,
        author: z.string().default("unknown"),
        summary: z.string().max(500),
        details: z.record(z.string(), z.string()).default({}),
        diff: z.string().max(20_000).optional(),
      }),
    )
    .max(500)
    .default([]),
  traces: z
    .array(
      z.object({
        id: z.string(),
        ts: time,
        endpoint: z.string(),
        duration_ms: z.number(),
        status: z.enum(["ok", "error"]).default("ok"),
        spans: z.array(
          z.object({ span_id: z.string(), parent_id: z.string().nullable().default(null), service: svcId, operation: z.string(), start_ms: z.number(), duration_ms: z.number(), status: z.enum(["ok", "error"]).default("ok"), error: z.string().optional() }),
        ),
      }),
    )
    .max(5_000)
    .default([]),
});
export type UploadBundle = z.infer<typeof UploadBundle>;

export function bundleFromUpload(input: unknown): TelemetryBundle {
  const u = UploadBundle.parse(input);
  const stepMs = (u.metrics?.step_seconds ?? 60) * 1000;

  const logs: LogEntry[] = [...u.logs]
    .sort((a, b) => a.ts - b.ts)
    .map((l, i) => ({ id: `L-${1000 + i}`, ts: l.ts, service: l.service, level: l.level, message: l.message, ...(l.trace_id ? { traceId: `T-${l.trace_id.replace(/^t-/i, "").toLowerCase()}` } : {}) }));
  const metrics: MetricSeries[] = (u.metrics?.series ?? []).map((s) => ({ service: s.service, metric: s.metric, unit: s.unit, points: s.points }));
  const usedIds = new Set<string>();
  const changes: ChangeEvent[] = [...u.changes]
    .sort((a, b) => a.ts - b.ts)
    .map((c, i) => {
      let id = c.id && /^C-\d+$/.test(c.id) ? c.id : `C-${1000 + i}`;
      if (usedIds.has(id)) id = `C-${5000 + i}`;
      usedIds.add(id);
      return { id, ts: c.ts, kind: c.kind, service: c.service, author: c.author, summary: c.summary, details: c.details, ...(c.diff ? { diff: c.diff } : {}) };
    });
  const traces: Trace[] = u.traces.map((t) => ({
    id: `T-${t.id.replace(/^t-/i, "").toLowerCase().replace(/[^0-9a-f]/g, "").slice(0, 16) || "0"}`,
    ts: t.ts,
    endpoint: t.endpoint,
    durationMs: t.duration_ms,
    status: t.status,
    spans: t.spans.map((s) => ({ spanId: s.span_id, parentId: s.parent_id, service: s.service, operation: s.operation, startMs: s.start_ms, durationMs: s.duration_ms, status: s.status, ...(s.error ? { error: s.error } : {}) })),
  }));

  const times = [...logs.map((l) => l.ts), ...changes.map((c) => c.ts), ...traces.map((t) => t.ts)];
  if (u.metrics) times.push(u.metrics.start, u.metrics.start + Math.max(0, ...metrics.map((m) => m.points.length)) * stepMs);
  if (u.alert.fired_at) times.push(u.alert.fired_at);
  if (times.length === 0) throw new Error("The bundle contains no logs, metrics, traces or changes.");
  const start = u.metrics?.start ?? Math.floor(Math.min(...times) / 60_000) * 60_000;
  const end = Math.max(...times) + 60_000;

  const declared = new Map(u.services.map((s) => [s.id, s]));
  const ids = new Set<string>([u.alert.service, ...declared.keys(), ...logs.map((l) => l.service), ...metrics.map((m) => m.service), ...changes.map((c) => c.service), ...traces.flatMap((t) => t.spans.map((s) => s.service))]);
  const services: ServiceDef[] = [...ids].map((id) => {
    const d = declared.get(id);
    return {
      id,
      kind: (d?.kind ?? "service") as ServiceKind,
      team: d?.team ?? "unknown",
      description: d?.description ?? "",
      dependsOn: d?.depends_on ?? [],
      metrics: metrics.filter((m) => m.service === id).map((m) => m.metric),
    };
  });

  return {
    meta: { source: "upload", title: u.title ?? u.alert.title, start, end, stepMs },
    services,
    alert: {
      id: "ALRT-UPLOAD",
      title: u.alert.title,
      severity: u.alert.severity,
      service: u.alert.service,
      ...(u.alert.metric ? { metric: u.alert.metric } : {}),
      firedAt: u.alert.fired_at ?? end - 60_000,
      description: u.alert.description || u.alert.title,
    },
    logs,
    metrics,
    traces,
    changes,
  };
}

const LINE_RE =
  /^\s*(?<ts>\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?)\s+(?:\[?(?<level>TRACE|DEBUG|INFO|NOTICE|WARN(?:ING)?|ERROR|ERR|FATAL|CRITICAL)\]?\s+)?(?:\[(?<svc>[\w.-]+)\]\s*|(?<svc2>[\w.-]+):\s+)?(?<msg>.*)$/i;

/** Parse pasted raw logs into an upload bundle (logs only). */
export function bundleFromRawLogs(text: string, alertTitle: string, alertService?: string): TelemetryBundle {
  const logs: UploadBundle["logs"] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("{")) {
      try {
        const j = JSON.parse(line) as Record<string, unknown>;
        const ts = j.ts ?? j.timestamp ?? j.time ?? j["@timestamp"];
        const svc = j.service ?? j.svc ?? j.app ?? j["service.name"] ?? "app";
        const msg = j.message ?? j.msg ?? j.error ?? line;
        if (ts !== undefined) {
          logs.push({ ts: typeof ts === "number" ? (ts < 1e12 ? ts * 1000 : ts) : Date.parse(String(ts)), service: String(svc).toLowerCase(), level: LEVEL.parse(String(j.level ?? j.severity ?? "INFO")), message: String(msg) });
          continue;
        }
      } catch {
        /* fall through to text parsing */
      }
    }
    const m = LINE_RE.exec(line);
    if (m?.groups) {
      const ts = Date.parse(m.groups.ts.replace(",", ".").replace(" ", "T") + (/[zZ]|[+-]\d{2}:?\d{2}$/.test(m.groups.ts) ? "" : "Z"));
      if (!Number.isNaN(ts)) {
        logs.push({ ts, service: (m.groups.svc ?? m.groups.svc2 ?? alertService ?? "app").toLowerCase(), level: LEVEL.parse(m.groups.level ?? "INFO"), message: m.groups.msg });
        continue;
      }
    }
    // Continuation line (stack trace): append to the previous entry.
    if (logs.length) logs[logs.length - 1].message += `\n${line}`;
  }
  const valid = logs.filter((l) => !Number.isNaN(l.ts));
  if (valid.length === 0) throw new Error("No timestamped log lines found. Expected JSON lines or lines starting with an ISO-8601 timestamp.");
  return bundleFromUpload({
    title: alertTitle,
    alert: { title: alertTitle, service: alertService ?? valid.find((l) => /ERROR|FATAL/.test(l.level))?.service ?? valid[0].service, description: alertTitle },
    logs: valid.map((l) => ({ ...l, ts: new Date(l.ts).toISOString() })),
  });
}
