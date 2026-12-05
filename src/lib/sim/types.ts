/**
 * Telemetry data model shared by the simulator, the uploaded-bundle ingester,
 * the investigation tools and the UI. Everything an agent can cite has a
 * stable "evidence ref":
 *
 *   log      L-<n>                     e.g. L-1832
 *   metric   M:<service>/<metric>      e.g. M:payments-db/queries_per_s
 *   trace    T-<hex>                   e.g. T-9f3a1c0b
 *   change   C-<n>                     e.g. C-4471
 */

export type ServiceKind = "gateway" | "service" | "database" | "cache" | "queue" | "external";

export interface ServiceDef {
  id: string;
  kind: ServiceKind;
  team: string;
  description: string;
  dependsOn: string[];
  metrics: string[];
}

export type LogLevel = "DEBUG" | "INFO" | "WARN" | "ERROR" | "FATAL";

export const LOG_LEVEL_RANK: Record<LogLevel, number> = {
  DEBUG: 0,
  INFO: 1,
  WARN: 2,
  ERROR: 3,
  FATAL: 4,
};

export interface LogEntry {
  id: string;
  ts: number;
  service: string;
  level: LogLevel;
  message: string;
  pod?: string;
  traceId?: string;
}

export interface MetricSeries {
  service: string;
  metric: string;
  unit: string;
  /** One value per step, aligned with bundle.meta.start / stepMs. */
  points: number[];
}

export interface Span {
  spanId: string;
  parentId: string | null;
  service: string;
  operation: string;
  /** Offset from trace start, ms. */
  startMs: number;
  durationMs: number;
  status: "ok" | "error";
  error?: string;
}

export interface Trace {
  id: string;
  ts: number;
  endpoint: string;
  durationMs: number;
  status: "ok" | "error";
  spans: Span[];
}

export type ChangeKind = "deploy" | "config" | "feature_flag" | "secret_rotation" | "infra";

export interface ChangeEvent {
  id: string;
  ts: number;
  kind: ChangeKind;
  service: string;
  author: string;
  summary: string;
  details: Record<string, string>;
  diff?: string;
}

export type Severity = "SEV1" | "SEV2" | "SEV3";

export interface Alert {
  id: string;
  title: string;
  severity: Severity;
  service: string;
  metric?: string;
  firedAt: number;
  description: string;
}

export interface BundleMeta {
  source: "simulator" | "upload";
  scenarioId?: string;
  seed?: number;
  title: string;
  start: number;
  end: number;
  stepMs: number;
}

export interface TelemetryBundle {
  meta: BundleMeta;
  services: ServiceDef[];
  alert: Alert;
  logs: LogEntry[];
  metrics: MetricSeries[];
  traces: Trace[];
  changes: ChangeEvent[];
}

export const ROOT_CAUSE_CATEGORIES = [
  "code_regression",
  "config_change",
  "secret_or_credential",
  "resource_exhaustion",
  "dependency_failure",
  "capacity",
  "infrastructure",
  "unknown",
] as const;

export type RootCauseCategory = (typeof ROOT_CAUSE_CATEGORIES)[number];

/** How a scenario's key evidence is matched against refs an agent cited. */
export type EvidenceMatcher =
  | { type: "change"; id: string; label: string }
  | { type: "metric"; service: string; metric: string; label: string; /** evidence that this signal did NOT change */ steady?: boolean }
  | { type: "log"; service: string; pattern: string; label: string };

export interface GroundTruth {
  rootCauseServices: string[];
  acceptableCategories: RootCauseCategory[];
  causalChangeId: string | null;
  incidentStart: number;
  summary: string;
  keyEvidence: EvidenceMatcher[];
}
