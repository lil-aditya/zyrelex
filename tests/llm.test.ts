import { describe, expect, it } from "vitest";
import { LLMClient, resetBreaker } from "../src/lib/llm/client";
import { GeminiProvider } from "../src/lib/llm/gemini";
import { RateLimiter } from "../src/lib/llm/limiter";
import { OpenAICompatibleProvider } from "../src/lib/llm/openai-compatible";
import { sanitizeSchema } from "../src/lib/llm/schema";
import type { LLMProvider, LLMRequest, LLMResponse } from "../src/lib/llm/types";
import { LLMError } from "../src/lib/llm/types";

const req: LLMRequest = { system: "s", messages: [{ role: "user", text: "hi" }], tools: [{ name: "f", description: "d", parameters: { type: "object", properties: {} } }], toolChoice: { name: "f" } };

function mockFetch(responses: Array<{ status: number; body: unknown }>) {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    const r = responses[Math.min(calls.length - 1, responses.length - 1)];
    return new Response(JSON.stringify(r.body), { status: r.status });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

describe("Gemini adapter", () => {
  it("builds a forced function call request and parses function calls + thought signatures", async () => {
    const { impl, calls } = mockFetch([
      {
        status: 200,
        body: {
          candidates: [{ content: { parts: [{ functionCall: { name: "f", args: { a: 1 } }, thoughtSignature: "sig" }] }, finishReason: "STOP" }],
          usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 3 },
        },
      },
    ]);
    const g = new GeminiProvider({ apiKey: "k", model: "gemini-test", fetchImpl: impl });
    const res = await g.generate(req);
    expect(calls[0].url).toContain("gemini-test:generateContent");
    expect(calls[0].body.toolConfig).toEqual({ functionCallingConfig: { mode: "ANY", allowedFunctionNames: ["f"] } });
    expect(res.toolCalls[0]).toMatchObject({ name: "f", args: { a: 1 } });
    expect(res.usage).toEqual({ inputTokens: 10, outputTokens: 8 });
    // raw parts (with signature) are replayed verbatim on the next turn
    const contents = g.toContents([{ role: "assistant", toolCalls: res.toolCalls, raw: res.raw }]);
    expect(contents[0].parts[0].thoughtSignature).toBe("sig");
  });

  it("classifies per-minute throttling vs daily quota exhaustion", () => {
    const g = new GeminiProvider({ apiKey: "k", model: "m" });
    const perMinute = g.classify(429, JSON.stringify({ error: { message: "slow down", details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "12s" }] } }), null);
    expect(perMinute.kind).toBe("rate_limited");
    expect(perMinute.retryAfterMs).toBe(12_000);
    const daily = g.classify(429, JSON.stringify({ error: { message: "quota", details: [{ violations: [{ quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier" }] }] } }), null);
    expect(daily.kind).toBe("quota_exhausted");
    expect(g.classify(400, JSON.stringify({ error: { message: "API key not valid" } }), null).kind).toBe("auth");
    expect(g.classify(503, "{}", null).retryable).toBe(true);
  });
});

describe("OpenAI-compatible adapter", () => {
  it("maps tool calls and tool results", async () => {
    const { impl, calls } = mockFetch([{ status: 200, body: { choices: [{ message: { content: null, tool_calls: [{ id: "x", function: { name: "f", arguments: '{"a":2}' } }] } }], usage: { prompt_tokens: 3, completion_tokens: 4 } } }]);
    const p = new OpenAICompatibleProvider({ baseUrl: "https://api.example/v1/", apiKey: "k", model: "m", fetchImpl: impl });
    const res = await p.generate({ ...req, messages: [...req.messages, { role: "assistant", toolCalls: [{ id: "x0", name: "f", args: {} }] }, { role: "tool", results: [{ callId: "x0", name: "f", content: { ok: true } }] }] });
    expect(calls[0].url).toBe("https://api.example/v1/chat/completions");
    expect(calls[0].body.tool_choice).toEqual({ type: "function", function: { name: "f" } });
    expect((calls[0].body.messages as Array<{ role: string }>).map((m) => m.role)).toEqual(["system", "user", "assistant", "tool"]);
    expect(res.toolCalls[0].args).toEqual({ a: 2 });
  });
});

class FakeProvider implements LLMProvider {
  readonly provider = "fake";
  calls = 0;
  constructor(
    readonly model: string,
    private readonly script: Array<LLMError | "ok">,
  ) {}
  get key() {
    return `fake:${this.model}`;
  }
  async generate(): Promise<LLMResponse> {
    const step = this.script[Math.min(this.calls++, this.script.length - 1)];
    if (step instanceof LLMError) throw step;
    return { text: "", toolCalls: [], usage: { inputTokens: 1, outputTokens: 1 }, provider: this.provider, model: this.model };
  }
}

describe("LLM client resilience", () => {
  const target = (p: LLMProvider) => ({ provider: p, limiter: new RateLimiter(10_000, 5) });

  it("retries transient errors with backoff", async () => {
    resetBreaker();
    const p = new FakeProvider("a", [new LLMError("overloaded", "busy"), "ok"]);
    const retries: number[] = [];
    const c = new LLMClient({ fast: [target(p)], smart: [] }, { baseDelayMs: 1, hooks: { onRetry: (i) => retries.push(i.attempt) } });
    await c.generate("fast", req, "t");
    expect(p.calls).toBe(2);
    expect(retries).toEqual([1]);
  });

  it("fails over on quota exhaustion and opens the circuit for that target", async () => {
    resetBreaker();
    const a = new FakeProvider("quota", [new LLMError("quota_exhausted", "daily")]);
    const b = new FakeProvider("backup", ["ok"]);
    const failovers: string[] = [];
    const c = new LLMClient({ fast: [target(a), target(b)], smart: [] }, { baseDelayMs: 1, hooks: { onFailover: (i) => failovers.push(`${i.from}->${i.to}`) } });
    const r = await c.generate("fast", req, "t");
    expect(r.model).toBe("backup");
    expect(failovers).toEqual(["fake/quota->fake/backup"]);
    await c.generate("fast", req, "t");
    expect(a.calls).toBe(1); // skipped by the circuit breaker on the second call
  });

  it("does not retry non-retryable errors", async () => {
    resetBreaker();
    const p = new FakeProvider("bad", [new LLMError("bad_request", "nope")]);
    const c = new LLMClient({ fast: [target(p)], smart: [] }, { baseDelayMs: 1 });
    await expect(c.generate("fast", req, "t")).rejects.toThrow("nope");
    expect(p.calls).toBe(1);
  });
});

describe("schema sanitizer", () => {
  it("keeps only keywords Gemini accepts", () => {
    const s = sanitizeSchema({ $schema: "x", type: "object", additionalProperties: false, properties: { a: { type: "integer", minimum: -9007199254740991, format: "int64" } } });
    expect(s).toEqual({ type: "object", properties: { a: { type: "integer" } } });
  });
});
