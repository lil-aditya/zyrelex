import { runScenario } from "@/lib/sim/scenarios";

/**
 * A downloadable example of the upload format (JSON telemetry bundle),
 * generated from a simulator scenario and trimmed to stay small.
 */
export async function GET() {
  const { bundle } = runScenario("checkout-provider-errors", 42);
  const iso = (t: number) => new Date(t).toISOString();
  const sample = {
    title: "Example: checkout errors (exported telemetry)",
    alert: {
      title: bundle.alert.title,
      service: bundle.alert.service,
      severity: bundle.alert.severity,
      metric: bundle.alert.metric,
      description: bundle.alert.description,
      fired_at: iso(bundle.alert.firedAt),
    },
    services: bundle.services.map((s) => ({ id: s.id, kind: s.kind, team: s.team, description: s.description, depends_on: s.dependsOn })),
    logs: bundle.logs
      .filter((l) => l.level !== "INFO")
      .slice(-400)
      .map((l) => ({ ts: iso(l.ts), service: l.service, level: l.level, message: l.message, ...(l.traceId ? { trace_id: l.traceId } : {}) })),
    metrics: {
      start: iso(bundle.meta.start),
      step_seconds: 60,
      series: bundle.metrics
        .filter((m) => ["payments-svc", "payment-provider", "orders-svc", "web-gateway", "payments-db"].includes(m.service))
        .map((m) => ({ service: m.service, metric: m.metric, unit: m.unit, points: m.points })),
    },
    changes: bundle.changes.map((c) => ({ id: c.id, ts: iso(c.ts), kind: c.kind, service: c.service, author: c.author, summary: c.summary, details: c.details, ...(c.diff ? { diff: c.diff } : {}) })),
  };
  return new Response(JSON.stringify(sample, null, 2), {
    headers: { "content-type": "application/json", "content-disposition": 'attachment; filename="warroom-sample-bundle.json"' },
  });
}
