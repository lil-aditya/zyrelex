import { describe, expect, it } from "vitest";
import { LLMClient } from "../src/lib/llm/client";
import { RateLimiter } from "../src/lib/llm/limiter";
import type { LLMProvider, LLMRequest, LLMResponse } from "../src/lib/llm/types";
import { askWarRoom } from "../src/lib/orchestrator/ask";
import { runScenario } from "../src/lib/sim/scenarios";

describe("ask the war room", () => {
  it("lets the agent use tools (incl. the twin) before answering, and checks its citations", async () => {
    const { bundle, truth } = runScenario("orders-intermittent-503", 5);
    let calls = 0;
    const offered: string[][] = [];
    const provider: LLMProvider = {
      provider: "test",
      model: "test-1",
      key: "test-ask",
      async generate(req: LLMRequest): Promise<LLMResponse> {
        calls++;
        offered.push((req.tools ?? []).map((t) => t.name));
        const call =
          calls === 1
            ? { id: "1", name: "dry_run_remediation", args: { type: "restart_service", target: "orders-svc" } }
            : { id: "2", name: "submit_answer", args: { answer: `A restart only helps for a while [${truth.causalChangeId}] [L-999999].`, evidence: [truth.causalChangeId], confidence: 0.8 } };
        return { text: "", toolCalls: [call], usage: { inputTokens: 1, outputTokens: 1 }, provider: "test", model: "test-1" };
      },
    };
    const result = await askWarRoom({
      bundle,
      question: "What if we just restart orders-svc?",
      context: "Root cause: orders-svc memory leak",
      llm: (hooks) => new LLMClient({ fast: [{ provider, limiter: new RateLimiter(10_000, 10) }], smart: [{ provider, limiter: new RateLimiter(10_000, 10) }] }, { hooks, baseDelayMs: 1 }),
      signal: new AbortController().signal,
    });
    expect(offered[0]).toContain("dry_run_remediation"); // tools offered on the first step, not forced to answer
    expect(result.tools.map((t) => t.tool)).toEqual(["dry_run_remediation"]);
    expect(result.tools[0].summary).toMatch(/temporary/);
    expect(result.verified).toContain(truth.causalChangeId);
    expect(result.unverified).toContain("L-999999");
    expect(result.llmCalls).toBe(2);
  });
});
