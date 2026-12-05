/**
 * Call graphs for the sampled distributed traces. Each request type is a tree
 * of spans; the engine samples latencies from the per-minute world state, so
 * when a dependency degrades the slowdown shows up on the right hop.
 */
export interface SpanTemplate {
  service: string;
  operation: string;
  /** [p50, p99] self time in ms (app services only; data stores use their metrics). */
  selfMs?: [number, number];
  /** Client-side timeout applied to this span. */
  timeoutMs?: number;
  children?: SpanTemplate[];
  /** For cache lookups: whose cache_hit_rate decides hit/miss, and what runs on a miss. */
  cacheOwner?: string;
  missFallback?: SpanTemplate;
}

const redis = (op: string, cacheOwner?: string, missFallback?: SpanTemplate): SpanTemplate => ({
  service: "redis-cache",
  operation: op,
  ...(cacheOwner ? { cacheOwner } : {}),
  ...(missFallback ? { missFallback } : {}),
});

const validateToken: SpanTemplate = {
  service: "auth-svc",
  operation: "validate_token",
  selfMs: [3, 12],
  timeoutMs: 5_000,
  children: [redis("GET session:*")],
};

export const TRACE_TEMPLATES: Array<{ perMinute: number; root: SpanTemplate }> = [
  {
    perMinute: 2,
    root: {
      service: "web-gateway",
      operation: "POST /api/checkout",
      selfMs: [2, 8],
      children: [
        validateToken,
        {
          service: "orders-svc",
          operation: "create_order",
          selfMs: [10, 40],
          timeoutMs: 35_000,
          children: [
            {
              service: "inventory-svc",
              operation: "reserve_stock",
              selfMs: [3, 15],
              timeoutMs: 5_000,
              children: [redis("GET stock:*", "inventory-svc", { service: "catalog-db", operation: "SELECT stock_levels" })],
            },
            {
              service: "payments-svc",
              operation: "charge",
              selfMs: [8, 30],
              timeoutMs: 30_000,
              children: [
                { service: "payments-db", operation: "INSERT payment_intents" },
                { service: "payment-provider", operation: "POST /v1/charges", timeoutMs: 10_000 },
                { service: "payments-db", operation: "UPDATE payment_intents" },
              ],
            },
            { service: "orders-db", operation: "INSERT orders" },
            { service: "kafka", operation: "publish order.created", selfMs: [1, 6] },
          ],
        },
      ],
    },
  },
  {
    perMinute: 2,
    root: {
      service: "web-gateway",
      operation: "GET /api/products/{id}",
      selfMs: [1.5, 6],
      children: [
        {
          service: "catalog-svc",
          operation: "get_product",
          selfMs: [4, 18],
          timeoutMs: 8_000,
          children: [
            redis("GET product:*", "catalog-svc", { service: "catalog-db", operation: "SELECT products" }),
            {
              service: "inventory-svc",
              operation: "get_stock",
              selfMs: [2, 10],
              timeoutMs: 5_000,
              children: [redis("GET stock:*", "inventory-svc", { service: "catalog-db", operation: "SELECT stock_levels" })],
            },
          ],
        },
      ],
    },
  },
  {
    perMinute: 1,
    root: {
      service: "web-gateway",
      operation: "GET /api/orders",
      selfMs: [1.5, 6],
      children: [
        validateToken,
        {
          service: "orders-svc",
          operation: "list_orders",
          selfMs: [6, 25],
          timeoutMs: 10_000,
          children: [{ service: "orders-db", operation: "SELECT orders" }],
        },
      ],
    },
  },
  {
    perMinute: 1,
    root: {
      service: "web-gateway",
      operation: "POST /api/auth/login",
      selfMs: [1.5, 6],
      children: [
        {
          service: "auth-svc",
          operation: "login",
          selfMs: [20, 60],
          timeoutMs: 5_000,
          children: [{ service: "users-db", operation: "SELECT users" }, redis("SET session:*")],
        },
      ],
    },
  },
];
