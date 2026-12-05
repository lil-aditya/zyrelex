import type { Emitter } from "./engine";
import type { Rng } from "./rng";

/**
 * Normal background chatter for each service — including the benign warnings
 * every real system has, which agents must learn to ignore.
 */

const sku = (r: Rng) => `sku-${r.int(10000, 99999)}`;
const ms = (r: Rng, median: number, p99: number) => Math.round(r.latency(median, p99));

const PATHS = ["/api/products/{id}", "/api/checkout", "/api/orders", "/api/auth/login", "/api/cart"];

const EMITTERS: Record<string, Emitter[]> = {
  "web-gateway": [
    {
      level: "INFO",
      rate: 3,
      make: (r) => {
        const path = r.pick(PATHS).replace("{id}", sku(r));
        const method = path.startsWith("/api/checkout") || path.startsWith("/api/auth") ? "POST" : "GET";
        return `${method} ${path} 200 ${ms(r, 38, 210)}ms`;
      },
    },
    { level: "WARN", rate: 0.06, make: (r) => `client closed request before response (499) path=${r.pick(PATHS).replace("{id}", sku(r))}` },
  ],
  "auth-svc": [
    { level: "INFO", rate: 1.5, make: (r) => `token validated sub=usr_${r.hex(6)} scopes=checkout,orders` },
    { level: "WARN", rate: 0.08, make: (r) => `JWKS cache refresh took ${r.int(300, 600)}ms` },
  ],
  "catalog-svc": [
    { level: "INFO", rate: 1.5, make: (r) => `product served ${sku(r)} cache=${r.chance(0.94) ? "hit" : "miss"} ${ms(r, 18, 120)}ms` },
    { level: "WARN", rate: 0.05, make: (r) => `deprecated endpoint /v1/products called by client=ios-app/5.${r.int(0, 3)}` },
  ],
  "inventory-svc": [
    { level: "INFO", rate: 1.5, make: (r) => `stock lookup ${sku(r)} warehouse=${r.pick(["eu-west", "eu-central"])} qty=${r.int(0, 400)}` },
  ],
  "orders-svc": [
    { level: "INFO", rate: 1.5, make: (r) => `order ord_${r.hex(8)} created items=${r.int(1, 9)} total=${r.int(9, 480)}.${r.int(10, 99)} EUR` },
    { level: "WARN", rate: 0.04, make: () => `kafka producer retry (NOT_LEADER_FOR_PARTITION) topic=order.created` },
  ],
  "payments-svc": [
    { level: "INFO", rate: 1.2, make: (r) => `charge ch_${r.hex(10)} authorized amount=${r.int(9, 480)}.${r.int(10, 99)} EUR provider_latency=${ms(r, 180, 520)}ms` },
    { level: "WARN", rate: 0.04, make: (r) => `3DS challenge required for card bin 4${r.int(10000, 99999)}` },
  ],
  "notification-svc": [
    { level: "INFO", rate: 1, make: (r) => `email sent template=order_confirmation to=***@${r.pick(["gmail.com", "outlook.com", "proton.me", "web.de"])}` },
    { level: "WARN", rate: 0.15, make: () => `email-provider responded 429 Too Many Requests, retrying in 2s` },
  ],
  "users-db": [{ level: "INFO", rate: 0.2, make: (r) => `checkpoint complete: wrote ${r.int(800, 4000)} buffers (${r.float(0.5, 3).toFixed(1)}%)` }],
  "catalog-db": [
    { level: "INFO", rate: 0.25, make: (r) => `checkpoint complete: wrote ${r.int(1500, 6000)} buffers (${r.float(0.5, 3).toFixed(1)}%)` },
    { level: "WARN", rate: 0.03, make: (r) => `duration: ${r.int(1000, 1600)} ms  statement: SELECT * FROM products WHERE search_vector @@ plainto_tsquery($1)` },
  ],
  "orders-db": [{ level: "INFO", rate: 0.2, make: (r) => `checkpoint complete: wrote ${r.int(600, 3000)} buffers (${r.float(0.5, 3).toFixed(1)}%)` }],
  "payments-db": [{ level: "INFO", rate: 0.2, make: (r) => `checkpoint complete: wrote ${r.int(500, 2500)} buffers (${r.float(0.5, 3).toFixed(1)}%)` }],
  "redis-cache": [{ level: "INFO", rate: 0.15, make: () => `Background saving terminated with success` }],
  kafka: [{ level: "INFO", rate: 0.15, make: (r) => `[GroupCoordinator] Stabilized group notification-svc generation ${r.int(200, 260)}` }],
  "payment-provider": [],
  "email-provider": [],
};

export function baselineEmitters(service: string): Emitter[] {
  return EMITTERS[service] ?? [];
}
