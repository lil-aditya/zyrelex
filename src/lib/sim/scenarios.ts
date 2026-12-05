import { lerp, ramp, simulate, type ScenarioContext, type ScenarioDef, type SvcState } from "./engine";
import type { Rng } from "./rng";
import { DB_POOL_MAX } from "./topology";

/**
 * Fault-injection scenarios. Each one is a realistic failure with a causal
 * chain that cascades across services, plus deliberate red herrings (a change
 * that is close in time but innocent, benign warnings, symptoms that look like
 * a cause). Ground truth is machine-checkable for the eval harness.
 */

const set = (s: SvcState, metric: string, target: number, t: number) => {
  s.values[metric] = lerp(s.values[metric] ?? 0, target, t);
};

const sku = (r: Rng) => `sku-${r.int(10000, 99999)}`;
const ord = (r: Rng) => `ord_${r.hex(8)}`;

// ---------------------------------------------------------------------------
// 1. Bad deploy: N+1 un-indexed queries inside a transaction -> pool exhaustion
// ---------------------------------------------------------------------------
const checkoutTimeouts: ScenarioDef = {
  id: "checkout-timeouts",
  title: "Checkout timeouts during lunch peak",
  teaser: "web-gateway is returning 502s on POST /api/checkout and p99 latency hit 30 s. Error budget is burning fast.",
  difficulty: "medium",
  tags: ["deploy", "database", "cascading failure"],
  quietServices: ["payments-svc", "payments-db", "catalog-svc", "web-gateway"],
  setup(ctx: ScenarioContext) {
    const { world, t0, rng } = ctx;

    const deploy = ctx.change({
      minute: t0 - 2 + rng.float(0, 0.4),
      kind: "deploy",
      service: "payments-svc",
      author: ctx.person(),
      summary: "Evaluate per-SKU fraud rules before authorising a charge (FRAUD-412)",
      details: { from_version: "v2.13.2", to_version: "v2.14.0", commit: rng.hex(7), pr: `#${rng.int(1800, 2100)}`, migration: "20261120_create_fraud_rules.sql" },
      diff: [
        "--- a/src/charge/charge.service.ts",
        "+++ b/src/charge/charge.service.ts",
        "@@ -88,9 +88,17 @@ export class ChargeService {",
        "   async charge(order: Order): Promise<ChargeResult> {",
        "     return this.db.transaction(async (tx) => {",
        "       const intent = await tx.insert(paymentIntents).values(toIntent(order)).returning();",
        "+      // FRAUD-412: evaluate per-SKU fraud rules before authorising",
        "+      for (const item of order.items) {",
        "+        const rule = await tx.query(",
        "+          'SELECT risk_score, action FROM fraud_rules WHERE sku = $1',",
        "+          [item.sku],",
        "+        );",
        "+        if (rule.rows[0]?.action === 'block') throw new FraudBlockedError(item.sku);",
        "+      }",
        "       const result = await this.provider.charge(intent, order.total);",
        "       await tx.update(paymentIntents).set({ status: result.status }).where(eq(paymentIntents.id, intent.id));",
        "       return result;",
        "     });",
        "   }",
        "--- /dev/null",
        "+++ b/migrations/20261120_create_fraud_rules.sql",
        "+CREATE TABLE fraud_rules (id bigserial PRIMARY KEY, sku text NOT NULL, risk_score int, action text);",
        "+-- 1.8M rows backfilled from risk-engine export",
      ].join("\n"),
    });

    // Red herrings: a catalog deploy and a checkout-related flag shortly before.
    ctx.change({
      minute: t0 - 6 - rng.float(0, 2),
      kind: "deploy",
      service: "catalog-svc",
      author: ctx.person(),
      summary: "Serve product images from new CDN hostname",
      details: { from_version: "v3.8.0", to_version: "v3.8.1", commit: rng.hex(7) },
      diff: "--- a/src/config/cdn.ts\n+++ b/src/config/cdn.ts\n-export const IMAGE_HOST = 'img.shopflow-static.net';\n+export const IMAGE_HOST = 'img.shopflow-cdn.net';",
    });
    const cdnStart = t0 - 5;
    world.emit("catalog-svc", cdnStart, cdnStart + 6, "WARN", 1.2, (r) => `image CDN warm-up: ${r.int(20, 140)} origin fetches for img.shopflow-cdn.net in last minute`);
    ctx.change({
      minute: t0 - 12 - rng.float(0, 2),
      kind: "feature_flag",
      service: "web-gateway",
      author: ctx.person(),
      summary: "Enable express checkout button for 50% of web users",
      details: { flag: "checkout.express_button", old: "0%", new: "50%" },
    });

    // Fault: from t0 the new code reaches all pods and the pool saturates.
    const R = 4;
    world.during("payments-db", t0, null, (s, e) => {
      const t = ramp(e, R);
      s.values.queries_per_s *= 1 + 6.5 * t;
      set(s, "cpu_pct", 84, t);
      set(s, "query_latency_ms", 46, t);
      set(s, "connections", 53, t);
    });
    world.during("payments-svc", t0, null, (s, e) => {
      const t = ramp(e, R);
      set(s, "db_pool_in_use", DB_POOL_MAX, ramp(e, 2));
      set(s, "db_pool_wait_ms", 14000, t);
      set(s, "latency_p50_ms", 3800, t);
      set(s, "latency_p99_ms", 30000, t);
      set(s, "error_rate", 0.27, t);
      set(s, "rps", s.values.rps * 1.35, t);
      set(s, "cpu_pct", 35, t);
      s.fault = { rate: 0.2 * t, message: 'TimeoutError: timeout acquiring connection from pool "payments-db" after 30000ms' };
    });
    world.during("orders-svc", t0, null, (s, e) => {
      const t = ramp(e - 0.5, R);
      set(s, "error_rate", 0.24, t);
      set(s, "latency_p50_ms", 4100, t);
      set(s, "latency_p99_ms", 30500, t);
    });
    world.during("web-gateway", t0, null, (s, e) => {
      const t = ramp(e - 0.5, R);
      set(s, "error_rate", 0.045, t);
      set(s, "latency_p99_ms", 30100, t);
      set(s, "latency_p50_ms", 46, t);
    });
    world.during("kafka", t0, null, (s, e) => set(s, "publish_rate", 38, ramp(e, R)));
    world.during("notification-svc", t0 + 1, null, (s, e) => set(s, "rps", 14, ramp(e, R)));

    const lastKey = rng.int(80, 260);
    world.emit("payments-svc", t0, null, "ERROR", (e) => 10 * ramp(e, R), (r) =>
      `TimeoutError: timeout acquiring connection from pool "payments-db" after 30000ms (pool max=${DB_POOL_MAX}, in_use=${DB_POOL_MAX}, waiting=${lastKey + r.int(-40, 60)})`);
    world.emit("payments-svc", t0, null, "WARN", (e) => 6 * ramp(e, R), (r) =>
      `slow query ${r.int(38, 190)}ms: SELECT risk_score, action FROM fraud_rules WHERE sku = $1`);
    world.emit("payments-db", t0, null, "WARN", (e) => 5 * ramp(e, R), (r) =>
      `duration: ${r.int(40, 230)}.${r.int(100, 999)} ms  statement: SELECT risk_score, action FROM fraud_rules WHERE sku = $1`);
    world.emit("payments-db", t0 + 3, null, "ERROR", 0.4, () => `FATAL: sorry, too many clients already`);
    world.emit("orders-svc", t0, null, "ERROR", (e) => 8 * ramp(e - 0.5, R), (r) =>
      `payments-svc POST /v1/charge failed: 504 Gateway Timeout after 30000ms order=${ord(r)}`);
    world.emit("web-gateway", t0, null, "ERROR", (e) => 6 * ramp(e - 0.5, R), (r) =>
      `POST /api/checkout 502 upstream=orders-svc ${r.int(30000, 35000)}ms`);

    return {
      alert: {
        minute: t0 + 4,
        title: "High 5xx rate on POST /api/checkout",
        severity: "SEV2",
        service: "web-gateway",
        metric: "error_rate",
        description:
          "web-gateway 5xx ratio for route POST /api/checkout is 31% (threshold 5%) for 3 consecutive minutes. Checkout p99 latency ~30 s. Customer-facing.",
      },
      extraSpans: (minute, service, operation, r) => {
        if (service !== "payments-svc" || operation !== "charge" || minute < t0 - 1) return [];
        const q = world.at(minute, "payments-db").values.query_latency_ms;
        const n = r.int(3, 14);
        return Array.from({ length: n }, () => ({
          service: "payments-db",
          operation: "SELECT risk_score, action FROM fraud_rules WHERE sku = $1",
          durationMs: r.latency(q, q * 3),
        }));
      },
      truth: {
        rootCauseServices: ["payments-svc"],
        acceptableCategories: ["code_regression", "resource_exhaustion"],
        causalChangeId: deploy.id,
        summary:
          "payments-svc v2.14.0 added one un-indexed fraud_rules query per order item inside the charge transaction. Query volume on payments-db rose ~7x, transactions held pooled connections far longer, the pool (50) saturated and charges timed out, cascading 504s through orders-svc to web-gateway.",
        keyEvidence: [
          { type: "change", id: deploy.id, label: "payments-svc v2.14.0 deploy" },
          { type: "metric", service: "payments-db", metric: "queries_per_s", label: "payments-db query volume x7" },
          { type: "metric", service: "payments-svc", metric: "db_pool_wait_ms", label: "connection pool wait" },
          { type: "log", service: "payments-svc", pattern: "timeout acquiring connection", label: "pool timeout errors" },
        ],
      },
    };
  },
};

export const SCENARIOS: ScenarioDef[] = [
  checkoutTimeouts,
];

export function getScenario(id: string): ScenarioDef | undefined {
  return SCENARIOS.find((s) => s.id === id);
}

export interface ScenarioSummary {
  id: string;
  title: string;
  teaser: string;
  difficulty: ScenarioDef["difficulty"];
  tags: string[];
}

export function listScenarios(): ScenarioSummary[] {
  return SCENARIOS.map(({ id, title, teaser, difficulty, tags }) => ({ id, title, teaser, difficulty, tags }));
}

const cache = new Map<string, ReturnType<typeof simulate>>();

/** Memoised simulation (deterministic, so safe to share across requests). */
export function runScenario(id: string, seed: number) {
  const key = `${id}:${seed}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const def = getScenario(id);
  if (!def) throw new Error(`Unknown scenario: ${id}`);
  const result = simulate(def, seed);
  if (cache.size > 24) cache.delete(cache.keys().next().value as string);
  cache.set(key, result);
  return result;
}
