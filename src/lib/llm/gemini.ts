import { hashString } from "../sim/rng";
import { LLMError, type ChatMessage, type LLMProvider, type LLMRequest, type LLMResponse, type ToolCall } from "./types";

/**
 * Google Gemini (Generative Language API, v1beta REST) adapter.
 *
 * - Function calling with forced calls (mode ANY + allowedFunctionNames) is
 *   how we get structured output, so the same pattern works on every provider.
 * - Gemini 3 models attach `thoughtSignature`s to function-call parts that must
 *   be echoed back; we keep the model's raw parts and replay them verbatim.
 * - 429s are classified into per-minute throttling (retry after RetryInfo
 *   delay) vs. daily quota exhaustion (fail over to another target).
 */

const API = "https://generativelanguage.googleapis.com/v1beta";
const SKIP_SIGNATURE = "skip_thought_signature_validator";

interface GeminiPart {
  text?: string;
  thought?: boolean;
  functionCall?: { name: string; args?: Record<string, unknown>; id?: string };
  functionResponse?: { name: string; response: Record<string, unknown>; id?: string };
  thoughtSignature?: string;
}

interface GeminiContent {
  role: "user" | "model";
  parts: GeminiPart[];
}

export interface GeminiOptions {
  apiKey: string;
  model: string;
  timeoutMs?: number;
  thinkingBudget?: number;
  /** Gemini 3+ only: "low" | "medium" | "high" (ignored for older models). */
  thinkingLevel?: string;
  fetchImpl?: typeof fetch;
}

export class GeminiProvider implements LLMProvider {
  readonly provider = "gemini";
  readonly model: string;
  readonly key: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly thinkingBudget?: number;
  private readonly thinkingLevel?: string;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: GeminiOptions) {
    this.apiKey = opts.apiKey;
    this.model = opts.model;
    this.timeoutMs = opts.timeoutMs ?? 90_000;
    this.thinkingBudget = opts.thinkingBudget;
    this.thinkingLevel = opts.thinkingLevel;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.key = `gemini:${opts.model}:${hashString(opts.apiKey).toString(16)}`;
  }

  private get needsSignatures() {
    return /gemini-3|latest/.test(this.model);
  }

  toContents(messages: ChatMessage[]): GeminiContent[] {
    const out: GeminiContent[] = [];
    for (const m of messages) {
      if (m.role === "user") out.push({ role: "user", parts: [{ text: m.text }] });
      else if (m.role === "assistant") {
        if (m.raw && m.raw.provider === this.provider && m.raw.model === this.model && Array.isArray(m.raw.data)) {
          out.push({ role: "model", parts: m.raw.data as GeminiPart[] });
          continue;
        }
        const parts: GeminiPart[] = [];
        if (m.text) parts.push({ text: m.text });
        for (const [i, c] of (m.toolCalls ?? []).entries()) {
          parts.push({
            functionCall: { name: c.name, args: c.args },
            ...(this.needsSignatures && i === 0 ? { thoughtSignature: SKIP_SIGNATURE } : {}),
          });
        }
        if (parts.length === 0) parts.push({ text: "(no output)" });
        out.push({ role: "model", parts });
      } else {
        out.push({
          role: "user",
          parts: m.results.map((r) => ({
            functionResponse: { name: r.name, response: r.content, ...(r.callId.startsWith("call_") ? {} : { id: r.callId }) },
          })),
        });
      }
    }
    return out;
  }

  private thinkingConfig(): Record<string, unknown> | undefined {
    if (this.thinkingLevel && this.needsSignatures) return { thinkingLevel: this.thinkingLevel };
    if (this.thinkingBudget !== undefined) return { thinkingBudget: this.thinkingBudget };
    return undefined;
  }

  buildBody(req: LLMRequest): Record<string, unknown> {
    const thinking = this.thinkingConfig();
    const body: Record<string, unknown> = {
      systemInstruction: { parts: [{ text: req.system }] },
      contents: this.toContents(req.messages),
      generationConfig: {
        temperature: req.temperature ?? 0.2,
        maxOutputTokens: req.maxOutputTokens ?? 8192,
        ...(thinking ? { thinkingConfig: thinking } : {}),
      },
    };
    if (req.tools?.length) {
      body.tools = [{ functionDeclarations: req.tools.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })) }];
      const choice = req.toolChoice ?? "auto";
      body.toolConfig = {
        functionCallingConfig:
          choice === "auto"
            ? { mode: "AUTO" }
            : choice === "required"
              ? { mode: "ANY" }
              : { mode: "ANY", allowedFunctionNames: [choice.name] },
      };
    }
    return body;
  }

  async generate(req: LLMRequest): Promise<LLMResponse> {
    const signals = [AbortSignal.timeout(this.timeoutMs), ...(req.signal ? [req.signal] : [])];
    let res: Response;
    try {
      res = await this.fetchImpl(`${API}/models/${encodeURIComponent(this.model)}:generateContent`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": this.apiKey },
        body: JSON.stringify(this.buildBody(req)),
        signal: AbortSignal.any(signals),
      });
    } catch (e) {
      if (req.signal?.aborted) throw new LLMError("aborted", "Run aborted", this.meta());
      const name = e instanceof Error ? e.name : "";
      if (name === "TimeoutError" || name === "AbortError") throw new LLMError("timeout", `Gemini request timed out after ${this.timeoutMs}ms`, this.meta());
      throw new LLMError("network", `Gemini network error: ${e instanceof Error ? e.message : String(e)}`, this.meta());
    }

    const text = await res.text();
    if (!res.ok) throw this.classify(res.status, text, res.headers.get("retry-after"));

    let json: {
      candidates?: Array<{ content?: { parts?: GeminiPart[] }; finishReason?: string }>;
      promptFeedback?: { blockReason?: string };
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
      modelVersion?: string;
    };
    try {
      json = JSON.parse(text);
    } catch {
      throw new LLMError("invalid_response", "Gemini returned non-JSON body", this.meta());
    }
    if (json.promptFeedback?.blockReason) throw new LLMError("safety", `Prompt blocked: ${json.promptFeedback.blockReason}`, this.meta());
    const cand = json.candidates?.[0];
    if (!cand) throw new LLMError("invalid_response", "Gemini returned no candidates", this.meta());
    const finish = cand.finishReason;
    if (finish === "SAFETY" || finish === "RECITATION" || finish === "PROHIBITED_CONTENT") {
      throw new LLMError("safety", `Generation stopped: ${finish}`, this.meta());
    }
    if (finish === "MALFORMED_FUNCTION_CALL" || finish === "UNEXPECTED_TOOL_CALL") {
      throw new LLMError("invalid_response", `Gemini produced ${finish}`, this.meta());
    }

    const parts = cand.content?.parts ?? [];
    const toolCalls: ToolCall[] = [];
    const texts: string[] = [];
    parts.forEach((p, i) => {
      if (p.functionCall) {
        toolCalls.push({ id: p.functionCall.id ?? `call_${i}_${p.functionCall.name}`, name: p.functionCall.name, args: p.functionCall.args ?? {} });
      } else if (p.text && !p.thought) texts.push(p.text);
    });
    if (toolCalls.length === 0 && texts.join("").trim() === "" && finish === "MAX_TOKENS") {
      throw new LLMError("invalid_response", "Gemini hit MAX_TOKENS before producing output", this.meta());
    }

    const u = json.usageMetadata ?? {};
    return {
      text: texts.join("\n").trim(),
      toolCalls,
      raw: { provider: this.provider, model: this.model, data: parts },
      usage: { inputTokens: u.promptTokenCount ?? 0, outputTokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0) },
      provider: this.provider,
      model: json.modelVersion ?? this.model,
      finishReason: finish,
    };
  }

  private meta() {
    return { provider: this.provider, model: this.model };
  }

  classify(status: number, body: string, retryAfterHeader: string | null): LLMError {
    let message = body.slice(0, 300);
    let retryAfterMs: number | undefined;
    let daily = false;
    try {
      const err = JSON.parse(body)?.error as {
        message?: string;
        details?: Array<{ "@type"?: string; retryDelay?: string; violations?: Array<{ quotaId?: string; quotaMetric?: string }> }>;
      };
      if (err?.message) message = err.message.slice(0, 300);
      for (const d of err?.details ?? []) {
        if (d.retryDelay) {
          const secs = parseFloat(d.retryDelay);
          if (!Number.isNaN(secs)) retryAfterMs = Math.ceil(secs * 1000);
        }
        for (const v of d.violations ?? []) if (/PerDay/i.test(`${v.quotaId ?? ""}${v.quotaMetric ?? ""}`)) daily = true;
      }
    } catch {
      /* non-JSON error body */
    }
    if (retryAfterMs === undefined && retryAfterHeader) {
      const secs = Number(retryAfterHeader);
      if (!Number.isNaN(secs)) retryAfterMs = secs * 1000;
    }
    const meta = { ...this.meta(), status, retryAfterMs };
    if (status === 429) {
      return daily
        ? new LLMError("quota_exhausted", `Gemini daily quota exhausted for ${this.model}: ${message}`, meta)
        : new LLMError("rate_limited", `Gemini rate limited: ${message}`, meta);
    }
    if (status === 401 || status === 403) return new LLMError("auth", `Gemini rejected the API key: ${message}`, meta);
    if (status === 404) return new LLMError("not_found", `Gemini model ${this.model} not available: ${message}`, meta);
    if (status === 400) {
      if (/API key not valid|API_KEY_INVALID/i.test(message)) return new LLMError("auth", `Gemini rejected the API key: ${message}`, meta);
      if (/not found|is not supported/i.test(message)) return new LLMError("not_found", message, meta);
      return new LLMError("bad_request", `Gemini bad request: ${message}`, meta);
    }
    if (status === 503) return new LLMError("overloaded", `Gemini overloaded: ${message}`, meta);
    if (status === 504) return new LLMError("timeout", `Gemini deadline exceeded: ${message}`, meta);
    return new LLMError("server", `Gemini HTTP ${status}: ${message}`, meta);
  }
}
