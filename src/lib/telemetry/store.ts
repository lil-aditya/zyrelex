import { METRIC_META } from "../sim/topology";
import type { ChangeEvent, LogEntry, MetricSeries, ServiceDef, Span, TelemetryBundle, Trace } from "../sim/types";
import { baselineLength, detectShift } from "./analysis";

export type EvidenceItem =
  | { ref: string; kind: "log"; ts: number; service: string; level: string; message: string; pod?: string; traceId?: string }
  | {
      ref: string;
      kind: "metric";
      service: string;
      metric: string;
      unit: string;
      description?: string;
      start: number;
      stepMs: number;
      points: number[];
      onset: number | null;
    }
  | { ref: string; kind: "trace"; ts: number; endpoint: string; durationMs: number; status: string; spans: Span[] }
  | {
      ref: string;
      kind: "change";
      ts: number;
      changeKind: string;
      service: string;
      author: string;
      summary: string;
      details: Record<string, string>;
      diff?: string;
    };

const REF_RE = /^(L-\d+|C-\d+|T-[0-9a-f]+|M:[a-z0-9._-]+\/[a-z0-9_.]+)$/i;
const ANY_REF_RE = /\b(L-\d+|C-\d+|T-[0-9a-f]{6,}|M:[a-z0-9._-]+[/:][a-z0-9_.]+)\b/gi;

/** Indexed, read-only view over one incident's telemetry. */
export class TelemetryStore {
  readonly bundle: TelemetryBundle;
  readonly services: Map<string, ServiceDef>;
  readonly logs: LogEntry[];
  private readonly logIndex: Map<string, LogEntry>;
  private readonly metricIndex: Map<string, MetricSeries>;
  private readonly traceIndex: Map<string, Trace>;
  private readonly changeIndex: Map<string, ChangeEvent>;

  constructor(bundle: TelemetryBundle) {
    this.bundle = bundle;
    this.services = new Map(bundle.services.map((s) => [s.id, s]));
    this.logs = [...bundle.logs].sort((a, b) => a.ts - b.ts);
    this.logIndex = new Map(this.logs.map((l) => [l.id, l]));
    this.metricIndex = new Map(bundle.metrics.map((m) => [`${m.service}/${m.metric}`, m]));
    this.traceIndex = new Map(bundle.traces.map((t) => [t.id, t]));
    this.changeIndex = new Map(bundle.changes.map((c) => [c.id, c]));
  }

  get start() {
    return this.bundle.meta.start;
  }
  get end() {
    return this.bundle.meta.end;
  }
  get stepMs() {
    return this.bundle.meta.stepMs;
  }
  get metrics() {
    return this.bundle.metrics;
  }
  get traces() {
    return this.bundle.traces;
  }
  get changes() {
    return this.bundle.changes;
  }

  // ---- time -------------------------------------------------------------

  fmt(ts: number, seconds = false): string {
    const iso = new Date(ts).toISOString();
    return seconds ? iso.slice(11, 19) : iso.slice(11, 16);
  }

  fmtDate(ts: number): string {
    return new Date(ts).toISOString().slice(0, 16).replace("T", " ") + " UTC";
  }

  /** Accepts "HH:MM", "HH:MM:SS" (UTC, on the incident date) or ISO-8601. */
  parseTime(input: string | undefined | null): number | undefined {
    if (!input) return undefined;
    const s = input.trim();
    const hm = /^(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*z|\s*utc)?$/i.exec(s);
    if (hm) {
      const d = new Date(this.start);
      let ts = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), +hm[1], +hm[2], hm[3] ? +hm[3] : 0);
      if (ts < this.start - 6 * 3600_000) ts += 24 * 3600_000;
      return ts;
    }
    const parsed = Date.parse(s);
    return Number.isNaN(parsed) ? undefined : parsed;
  }

  minuteIndex(ts: number): number {
    return Math.floor((ts - this.start) / this.stepMs);
  }

  // ---- lookups ------------------------------------------------------------

  series(service: string, metric: string): MetricSeries | undefined {
    return this.metricIndex.get(`${service}/${metric}`);
  }

  log(id: string) {
    return this.logIndex.get(id);
  }
  trace(id: string) {
    return this.traceIndex.get(id);
  }
  change(id: string) {
    return this.changeIndex.get(id);
  }

  /** Index of the first sustained anomaly in a series (or null). */
  onsetIndex(series: MetricSeries): number | null {
    const shift = detectShift(series.points, {
      baselineEnd: baselineLength(series.points.length),
      ratio: METRIC_META[series.metric]?.ratio,
    });
    return shift ? shift.onsetIndex : null;
  }

  // ---- evidence refs ------------------------------------------------------

  static normalizeRef(raw: string): string {
    let r = raw.trim().replace(/^[\[(`'"]+|[\])`'".,;]+$/g, "");
    if (/^m:/i.test(r)) {
      const body = r.slice(2);
      const idx = body.search(/[/:]/);
      if (idx > 0) r = `M:${body.slice(0, idx)}/${body.slice(idx + 1)}`;
      else r = `M:${body}`;
    } else if (/^[lct]-/i.test(r)) {
      r = r[0].toUpperCase() + r.slice(1);
    }
    return r;
  }

  static isRefShaped(ref: string): boolean {
    return REF_RE.test(ref);
  }

  /** Pull every ref-shaped token out of free text. */
  static extractRefs(text: string): string[] {
    return [...new Set([...text.matchAll(ANY_REF_RE)].map((m) => TelemetryStore.normalizeRef(m[1])))];
  }

  hasRef(raw: string): boolean {
    return this.resolveRef(raw) !== null;
  }

  resolveRef(raw: string): EvidenceItem | null {
    const ref = TelemetryStore.normalizeRef(raw);
    if (ref.startsWith("L-")) {
      const l = this.logIndex.get(ref);
      return l ? { ref, kind: "log", ts: l.ts, service: l.service, level: l.level, message: l.message, pod: l.pod, traceId: l.traceId } : null;
    }
    if (ref.startsWith("C-")) {
      const c = this.changeIndex.get(ref);
      return c
        ? { ref, kind: "change", ts: c.ts, changeKind: c.kind, service: c.service, author: c.author, summary: c.summary, details: c.details, diff: c.diff }
        : null;
    }
    if (ref.startsWith("T-")) {
      const t = this.traceIndex.get(ref.toLowerCase().replace(/^t-/, "T-"));
      return t ? { ref, kind: "trace", ts: t.ts, endpoint: t.endpoint, durationMs: t.durationMs, status: t.status, spans: t.spans } : null;
    }
    if (ref.startsWith("M:")) {
      const [service, metric] = ref.slice(2).split("/");
      const m = this.series(service, metric);
      if (!m) return null;
      const onset = this.onsetIndex(m);
      return {
        ref,
        kind: "metric",
        service,
        metric,
        unit: m.unit,
        description: METRIC_META[metric]?.description,
        start: this.start,
        stepMs: this.stepMs,
        points: m.points,
        onset: onset === null ? null : this.start + onset * this.stepMs,
      };
    }
    return null;
  }
}
