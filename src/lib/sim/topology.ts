import type { ServiceDef } from "./types";

/**
 * The simulated platform: a small e-commerce system ("ShopFlow") with
 * 7 application services, 4 Postgres databases, a Redis cache, a Kafka
 * cluster and 2 external SaaS dependencies.
 */

export const APP_METRICS = [
  "rps",
  "error_rate",
  "latency_p50_ms",
  "latency_p99_ms",
  "cpu_pct",
  "memory_mb",
  "pod_restarts",
] as const;

export const DB_METRICS = ["connections", "queries_per_s", "query_latency_ms", "cpu_pct"] as const;
export const CACHE_METRICS = ["memory_used_pct", "hit_rate", "evictions_per_s", "ops_per_s"] as const;
export const QUEUE_METRICS = ["consumer_lag", "publish_rate"] as const;
export const EXTERNAL_METRICS = ["probe_latency_ms", "probe_success_rate"] as const;

export interface MetricMeta {
  unit: string;
  /** Relative (multiplicative) noise, or absolute when `absNoise` is set. */
  noise: number;
  absNoise?: boolean;
  /** Follows request load (diurnal trend). */
  loadScaled?: number;
  ratio?: boolean;
  integer?: boolean;
  decimals: number;
  description: string;
}

export const METRIC_META: Record<string, MetricMeta> = {
  rps: { unit: "req/s", noise: 0.05, loadScaled: 1, decimals: 1, description: "requests per second served" },
  error_rate: { unit: "ratio", noise: 0.0012, absNoise: true, ratio: true, decimals: 4, description: "fraction of requests answered with 5xx" },
  latency_p50_ms: { unit: "ms", noise: 0.06, decimals: 1, description: "median request latency" },
  latency_p99_ms: { unit: "ms", noise: 0.1, decimals: 0, description: "99th percentile request latency" },
  cpu_pct: { unit: "%", noise: 0.05, loadScaled: 0.4, decimals: 1, description: "CPU utilisation" },
  memory_mb: { unit: "MiB", noise: 0.012, decimals: 0, description: "resident memory (avg per pod)" },
  pod_restarts: { unit: "count", noise: 0, absNoise: true, integer: true, decimals: 0, description: "container restarts in the minute" },
  connections: { unit: "count", noise: 0.04, loadScaled: 0.5, integer: true, decimals: 0, description: "open client connections" },
  queries_per_s: { unit: "qps", noise: 0.05, loadScaled: 1, decimals: 0, description: "queries executed per second" },
  query_latency_ms: { unit: "ms", noise: 0.07, decimals: 2, description: "mean query latency" },
  memory_used_pct: { unit: "%", noise: 0.005, decimals: 1, description: "used memory vs maxmemory" },
  hit_rate: { unit: "ratio", noise: 0.004, absNoise: true, ratio: true, decimals: 3, description: "keyspace hit ratio" },
  evictions_per_s: { unit: "keys/s", noise: 0.05, decimals: 0, description: "keys evicted due to maxmemory" },
  ops_per_s: { unit: "ops/s", noise: 0.04, loadScaled: 1, decimals: 0, description: "commands processed per second" },
  consumer_lag: { unit: "messages", noise: 0.15, integer: true, decimals: 0, description: "consumer group lag (notification-svc)" },
  publish_rate: { unit: "msg/s", noise: 0.06, loadScaled: 1, decimals: 1, description: "messages published per second" },
  probe_latency_ms: { unit: "ms", noise: 0.08, decimals: 0, description: "synthetic probe round-trip latency" },
  probe_success_rate: { unit: "ratio", noise: 0.002, absNoise: true, ratio: true, decimals: 3, description: "synthetic probe success ratio" },
  db_pool_in_use: { unit: "connections", noise: 0.06, loadScaled: 0.6, integer: true, decimals: 0, description: "DB connection pool slots in use (max 50)" },
  db_pool_wait_ms: { unit: "ms", noise: 0.15, decimals: 1, description: "time spent waiting for a pooled DB connection" },
  provider_latency_ms: { unit: "ms", noise: 0.08, decimals: 0, description: "latency of calls to payment-provider" },
  provider_error_rate: { unit: "ratio", noise: 0.001, absNoise: true, ratio: true, decimals: 4, description: "fraction of payment-provider calls that failed" },
  cache_hit_rate: { unit: "ratio", noise: 0.005, absNoise: true, ratio: true, decimals: 3, description: "application-level cache hit ratio" },
  disk_used_pct: { unit: "%", noise: 0.003, decimals: 1, description: "data volume used (WAL + tables)" },
  replicas: { unit: "pods", noise: 0, absNoise: true, integer: true, decimals: 0, description: "running pods (managed by the horizontal pod autoscaler)" },
};

interface ServiceSpec extends Omit<ServiceDef, "metrics"> {
  baseline: Record<string, number>;
}

const SPECS: ServiceSpec[] = [
  {
    id: "web-gateway",
    kind: "gateway",
    team: "edge",
    description: "Public API gateway: routing, auth check, rate limiting",
    dependsOn: ["auth-svc", "catalog-svc", "orders-svc"],
    baseline: { rps: 420, error_rate: 0.003, latency_p50_ms: 38, latency_p99_ms: 210, cpu_pct: 34, memory_mb: 610, pod_restarts: 0, replicas: 6 },
  },
  {
    id: "auth-svc",
    kind: "service",
    team: "identity",
    description: "Token validation and sessions",
    dependsOn: ["users-db", "redis-cache"],
    baseline: { rps: 160, error_rate: 0.001, latency_p50_ms: 12, latency_p99_ms: 70, cpu_pct: 22, memory_mb: 380, pod_restarts: 0, replicas: 3 },
  },
  {
    id: "catalog-svc",
    kind: "service",
    team: "discovery",
    description: "Product catalogue and search",
    dependsOn: ["catalog-db", "redis-cache", "inventory-svc"],
    baseline: { rps: 260, error_rate: 0.001, latency_p50_ms: 18, latency_p99_ms: 120, cpu_pct: 28, memory_mb: 720, pod_restarts: 0, replicas: 4, cache_hit_rate: 0.94 },
  },
  {
    id: "inventory-svc",
    kind: "service",
    team: "fulfilment",
    description: "Stock levels and reservations",
    dependsOn: ["catalog-db", "redis-cache"],
    baseline: { rps: 300, error_rate: 0.001, latency_p50_ms: 9, latency_p99_ms: 60, cpu_pct: 25, memory_mb: 450, pod_restarts: 0, replicas: 3, cache_hit_rate: 0.96 },
  },
  {
    id: "orders-svc",
    kind: "service",
    team: "checkout",
    description: "Order creation and order history",
    dependsOn: ["orders-db", "payments-svc", "inventory-svc", "kafka"],
    baseline: { rps: 55, error_rate: 0.002, latency_p50_ms: 85, latency_p99_ms: 420, cpu_pct: 30, memory_mb: 540, pod_restarts: 0, replicas: 3, db_pool_in_use: 9, db_pool_wait_ms: 1.2 },
  },
  {
    id: "payments-svc",
    kind: "service",
    team: "payments",
    description: "Payment authorisation via external provider",
    dependsOn: ["payments-db", "payment-provider"],
    baseline: {
      rps: 38,
      error_rate: 0.002,
      latency_p50_ms: 140,
      latency_p99_ms: 650,
      cpu_pct: 26,
      memory_mb: 500,
      pod_restarts: 0, replicas: 3,
      db_pool_in_use: 11,
      db_pool_wait_ms: 1.5,
      provider_latency_ms: 180,
      provider_error_rate: 0.002,
    },
  },
  {
    id: "notification-svc",
    kind: "service",
    team: "engagement",
    description: "Order e-mails, consumes order events from Kafka",
    dependsOn: ["kafka", "email-provider"],
    baseline: { rps: 20, error_rate: 0.004, latency_p50_ms: 60, latency_p99_ms: 400, cpu_pct: 15, memory_mb: 300, pod_restarts: 0, replicas: 2 },
  },
  {
    id: "users-db",
    kind: "database",
    team: "identity",
    description: "Postgres 16 — accounts",
    dependsOn: [],
    baseline: { connections: 40, queries_per_s: 600, query_latency_ms: 2.1, cpu_pct: 18, disk_used_pct: 48 },
  },
  {
    id: "catalog-db",
    kind: "database",
    team: "discovery",
    description: "Postgres 16 — products & stock (read replicas)",
    dependsOn: [],
    baseline: { connections: 70, queries_per_s: 1100, query_latency_ms: 3.2, cpu_pct: 31, disk_used_pct: 55 },
  },
  {
    id: "orders-db",
    kind: "database",
    team: "checkout",
    description: "Postgres 16 — orders",
    dependsOn: [],
    baseline: { connections: 35, queries_per_s: 380, query_latency_ms: 3.8, cpu_pct: 22, disk_used_pct: 61 },
  },
  {
    id: "payments-db",
    kind: "database",
    team: "payments",
    description: "Postgres 16 — payments ledger & fraud rules",
    dependsOn: [],
    baseline: { connections: 28, queries_per_s: 420, query_latency_ms: 2.6, cpu_pct: 20, disk_used_pct: 52 },
  },
  {
    id: "redis-cache",
    kind: "cache",
    team: "platform",
    description: "Redis 7 — shared cache (sessions, products, stock)",
    dependsOn: [],
    baseline: { memory_used_pct: 61, hit_rate: 0.95, evictions_per_s: 0, ops_per_s: 5200 },
  },
  {
    id: "kafka",
    kind: "queue",
    team: "platform",
    description: "Kafka — order events",
    dependsOn: [],
    baseline: { consumer_lag: 40, publish_rate: 55 },
  },
  {
    id: "payment-provider",
    kind: "external",
    team: "vendor",
    description: "External card payment API (third-party SaaS)",
    dependsOn: [],
    baseline: { probe_latency_ms: 190, probe_success_rate: 1 },
  },
  {
    id: "email-provider",
    kind: "external",
    team: "vendor",
    description: "External transactional e-mail API (third-party SaaS)",
    dependsOn: [],
    baseline: { probe_latency_ms: 240, probe_success_rate: 0.998 },
  },
];

export const SERVICES: ServiceDef[] = SPECS.map(({ baseline, ...rest }) => ({
  ...rest,
  metrics: Object.keys(baseline),
}));

export const BASELINES: Record<string, Record<string, number>> = Object.fromEntries(
  SPECS.map((s) => [s.id, s.baseline]),
);

export const SERVICE_IDS = SERVICES.map((s) => s.id);

export const DB_POOL_MAX = 50;
