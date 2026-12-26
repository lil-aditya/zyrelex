import { LLMClient, type LLMHooks } from "../../src/lib/llm/client";
import { RateLimiter } from "../../src/lib/llm/limiter";
import type { LLMProvider, LLMRequest, LLMResponse, ToolCall } from "../../src/lib/llm/types";

/**
 * Deterministic test double for an LLM provider: inspects which functions are
 * offered and answers with plausible, schema-valid calls. Used only in tests
 * to exercise the orchestrator without network access.
 */
export class ScriptedProvider implements LLMProvider {
  readonly provider = "scripted";
  readonly model = "scripted-1";
  readonly key = "scripted";
  calls = 0;
  constructor(private readonly opts: { failSpecialists?: boolean; failResponder?: boolean; verdict?: "confirmed" | "refuted" } = {}) {}

  async generate(req: LLMRequest): Promise<LLMResponse> {
    this.calls++;
    const names = (req.tools ?? []).map((t) => t.name);
    const forced = typeof req.toolChoice === "object" ? req.toolChoice.name : undefined;
    const call = (name: string, args: Record<string, unknown>): LLMResponse => ({
      text: "",
      toolCalls: [{ id: `c${this.calls}`, name, args } satisfies ToolCall],
      usage: { inputTokens: 100, outputTokens: 50 },
      provider: this.provider,
      model: this.model,
    });
    const lastTool = [...req.messages].reverse().find((m) => m.role === "tool");
    const seenRefs = lastTool && lastTool.role === "tool" ? JSON.stringify(lastTool.results).match(/(M:[a-z-]+\/[a-z_0-9]+|C-\d+|L-\d+)/g) ?? [] : [];

    if (names.includes("submit_triage")) {
      return call("submit_triage", {
        situation: "Checkout errors at the edge.",
        hypotheses: [
          { id: "H1", statement: "payments-svc deploy regression", suspected_service: "payments-svc", category: "code_regression", rationale: "recent deploy" },
          { id: "H2", statement: "payment provider outage", suspected_service: "payment-provider", category: "dependency_failure", rationale: "external" },
        ],
        assignments: [
          { agent: "metrics", objective: "Find earliest anomaly", focus_services: ["payments-svc"] },
          { agent: "changes", objective: "Check recent changes", focus_services: ["payments-svc"] },
        ],
      });
    }
    if (names.includes("submit_findings")) {
      if (this.opts.failSpecialists) throw new Error("scripted specialist failure");
      if (!forced && !lastTool) {
        if (names.includes("scan_anomalies")) return call("scan_anomalies", {});
        if (names.includes("search_logs")) return call("search_logs", { min_level: "ERROR" });
      }
      return call("submit_findings", {
        summary: "Found anomalies.",
        findings: [{ claim: "Something shifted", evidence: [...seenRefs.slice(0, 2), "L-999999"], significance: "high", time: "15:00" }],
      });
    }
    if (names.includes("submit_hypotheses")) {
      return call("submit_hypotheses", {
        assessment: "payments regression is most likely",
        hypotheses: [
          { id: "H1", statement: "payments-svc deploy regression", root_cause_service: "payments-svc", category: "code_regression", confidence: 0.8, status: "leading", supporting_evidence: ["M:payments-db/queries_per_s"], contradicting_evidence: [] },
          { id: "H2", statement: "provider outage", root_cause_service: "payment-provider", category: "dependency_failure", confidence: 0.1, status: "refuted", supporting_evidence: [], contradicting_evidence: [] },
        ],
        leading_id: "H1",
        open_questions: [],
      });
    }
    if (names.includes("submit_verdict")) {
      if (!forced && !lastTool) return call("list_changes", {});
      return call("submit_verdict", {
        verdict: this.opts.verdict ?? "confirmed",
        reasoning: "Survives checks",
        checks: [{ question: "Did change precede onset?", result: "yes", evidence: seenRefs.slice(0, 1), outcome: "passed" }],
        ...(this.opts.verdict === "refuted" ? { alternative: { statement: "provider", root_cause_service: "payment-provider", category: "dependency_failure" } } : {}),
      });
    }
    if (names.includes("submit_followup")) {
      return call("submit_followup", { rationale: "check traces", assignments: [{ agent: "traces", objective: "find error origin", focus_services: ["payments-svc"] }] });
    }
    if (names.includes("submit_remediation")) {
      if (this.opts.failResponder) throw new Error("scripted responder failure");
      if (!forced && !lastTool) return call("dry_run_remediation", { type: "restart_service", target: "payments-svc" });
      return call("submit_remediation", {
        summary: "Restart payments-svc.",
        candidates: [
          { type: "restart_service", target: "payments-svc", rationale: "clears state", expected_effect: "recovery", risk: "low" },
          { type: "rollback_change", target: "C-0000", rationale: "made-up change", expected_effect: "recovery", risk: "low" },
        ],
        recommended: 1,
        rollback_plan: "none needed",
        watch: ["M:web-gateway/error_rate"],
      });
    }
    if (names.includes("submit_report")) {
      return call("submit_report", {
        title: "Checkout failures",
        severity: "SEV2",
        summary: "payments regression",
        root_cause: { service: "payments-svc", category: "code_regression", causal_change: "C-0000", description: "bad deploy", mechanism: ["deploy", "pool exhaustion"] },
        confidence: 0.8,
        impact: { user_impact: "checkouts failed", affected_services: ["payments-svc"], started_at: "15:00", detected_at: "15:04" },
        timeline: [{ time: "15:00", event: "db qps up", evidence: ["M:payments-db/queries_per_s"] }],
        evidence: [{ ref: "M:payments-db/queries_per_s", why_it_matters: "N+1" }, { ref: "L-42", why_it_matters: "made up" }],
        ruled_out: [],
        remediation: { immediate: ["rollback"], follow_up: ["add index"] },
      });
    }
    throw new Error(`ScriptedProvider: unexpected request (${names.join(",")})`);
  }
}

export function scriptedClient(provider: ScriptedProvider, hooks: LLMHooks): LLMClient {
  const target = { provider, limiter: new RateLimiter(10_000, 10) };
  return new LLMClient({ fast: [target], smart: [target] }, { hooks, baseDelayMs: 1 });
}
