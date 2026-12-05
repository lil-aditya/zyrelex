import { hashString } from "../sim/rng";
import { LLMError, type ChatMessage, type LLMProvider, type LLMRequest, type LLMResponse, type ToolCall } from "./types";

/**
 * OpenAI-compatible Chat Completions adapter. Works with OpenAI, Groq,
 * OpenRouter, Together, Ollama, vLLM… — used as a fallback target so a run
 * survives a Gemini quota wall.
 */

export interface OpenAICompatOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  label?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

interface OAIMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }>;
  tool_call_id?: string;
}

export class OpenAICompatibleProvider implements LLMProvider {
  readonly provider: string;
  readonly model: string;
  readonly key: string;
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: OpenAICompatOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, "");
    this.apiKey = opts.apiKey;
    this.model = opts.model;
    this.provider = opts.label ?? "openai-compatible";
    this.timeoutMs = opts.timeoutMs ?? 90_000;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.key = `${this.provider}:${opts.model}:${hashString(`${this.baseUrl}|${opts.apiKey}`).toString(16)}`;
  }

  toMessages(system: string, messages: ChatMessage[]): OAIMessage[] {
    const out: OAIMessage[] = [{ role: "system", content: system }];
    for (const m of messages) {
      if (m.role === "user") out.push({ role: "user", content: m.text });
      else if (m.role === "assistant") {
        out.push({
          role: "assistant",
          content: m.text ?? null,
          ...(m.toolCalls?.length
            ? { tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: "function" as const, function: { name: c.name, arguments: JSON.stringify(c.args) } })) }
            : {}),
        });
      } else {
        for (const r of m.results) out.push({ role: "tool", tool_call_id: r.callId, content: JSON.stringify(r.content) });
      }
    }
    return out;
  }

  async generate(req: LLMRequest): Promise<LLMResponse> {
    const body: Record<string, unknown> = {
      model: this.model,
      messages: this.toMessages(req.system, req.messages),
      temperature: req.temperature ?? 0.2,
      max_tokens: req.maxOutputTokens ?? 4096,
    };
    if (req.tools?.length) {
      body.tools = req.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } }));
      const choice = req.toolChoice ?? "auto";
      body.tool_choice = typeof choice === "string" ? choice : { type: "function", function: { name: choice.name } };
    }

    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${this.apiKey}` },
        body: JSON.stringify(body),
        signal: AbortSignal.any([AbortSignal.timeout(this.timeoutMs), ...(req.signal ? [req.signal] : [])]),
      });
    } catch (e) {
      if (req.signal?.aborted) throw new LLMError("aborted", "Run aborted", this.meta());
      const name = e instanceof Error ? e.name : "";
      if (name === "TimeoutError" || name === "AbortError") throw new LLMError("timeout", `${this.provider} timed out`, this.meta());
      throw new LLMError("network", `${this.provider} network error: ${e instanceof Error ? e.message : String(e)}`, this.meta());
    }
    const text = await res.text();
    if (!res.ok) throw this.classify(res.status, text, res.headers.get("retry-after"));

    let json: {
      choices?: Array<{ message?: { content?: string | null; tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }> }; finish_reason?: string }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
      model?: string;
    };
    try {
      json = JSON.parse(text);
    } catch {
      throw new LLMError("invalid_response", `${this.provider} returned non-JSON`, this.meta());
    }
    const choice = json.choices?.[0];
    if (!choice?.message) throw new LLMError("invalid_response", `${this.provider} returned no choices`, this.meta());
    const toolCalls: ToolCall[] = [];
    for (const c of choice.message.tool_calls ?? []) {
      let args: Record<string, unknown> = {};
      try {
        args = c.function.arguments ? JSON.parse(c.function.arguments) : {};
      } catch {
        throw new LLMError("invalid_response", `${this.provider} produced invalid JSON arguments for ${c.function.name}`, this.meta());
      }
      toolCalls.push({ id: c.id, name: c.function.name, args });
    }
    return {
      text: (choice.message.content ?? "").trim(),
      toolCalls,
      usage: { inputTokens: json.usage?.prompt_tokens ?? 0, outputTokens: json.usage?.completion_tokens ?? 0 },
      provider: this.provider,
      model: json.model ?? this.model,
      finishReason: choice.finish_reason,
    };
  }

  private meta() {
    return { provider: this.provider, model: this.model };
  }

  classify(status: number, body: string, retryAfter: string | null): LLMError {
    let message = body.slice(0, 300);
    try {
      const m = JSON.parse(body)?.error?.message;
      if (typeof m === "string") message = m.slice(0, 300);
    } catch {
      /* ignore */
    }
    const retryAfterMs = retryAfter && !Number.isNaN(Number(retryAfter)) ? Number(retryAfter) * 1000 : undefined;
    const meta = { ...this.meta(), status, retryAfterMs };
    if (status === 429) {
      return /per day|daily|quota|insufficient_quota|TPD|RPD/i.test(message)
        ? new LLMError("quota_exhausted", `${this.provider} quota exhausted: ${message}`, meta)
        : new LLMError("rate_limited", `${this.provider} rate limited: ${message}`, meta);
    }
    if (status === 401 || status === 403) return new LLMError("auth", `${this.provider} auth failed: ${message}`, meta);
    if (status === 404) return new LLMError("not_found", `${this.provider} model not found: ${message}`, meta);
    if (status === 400 && /tool_use_failed|failed to call a function|failed_generation/i.test(body)) {
      return new LLMError("invalid_response", `${this.provider} produced a malformed tool call`, meta);
    }
    if (status === 400 || status === 422) return new LLMError("bad_request", `${this.provider} bad request: ${message}`, meta);
    if (status === 503 || status === 529) return new LLMError("overloaded", `${this.provider} overloaded: ${message}`, meta);
    return new LLMError("server", `${this.provider} HTTP ${status}: ${message}`, meta);
  }
}
