/** Provider-neutral chat + tool-calling types. */

export type JSONSchema = Record<string, unknown>;

export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface RawTurn {
  provider: string;
  model: string;
  data: unknown;
}

export type ChatMessage =
  | { role: "user"; text: string }
  | { role: "assistant"; text?: string; toolCalls?: ToolCall[]; raw?: RawTurn }
  | { role: "tool"; results: Array<{ callId: string; name: string; content: Record<string, unknown> }> };

export interface ToolSpec {
  name: string;
  description: string;
  parameters: JSONSchema;
}

export type ToolChoice = "auto" | "required" | { name: string };

export interface LLMRequest {
  system: string;
  messages: ChatMessage[];
  tools?: ToolSpec[];
  toolChoice?: ToolChoice;
  temperature?: number;
  maxOutputTokens?: number;
  signal?: AbortSignal;
}

export interface LLMUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface LLMResponse {
  text: string;
  toolCalls: ToolCall[];
  raw?: RawTurn;
  usage: LLMUsage;
  provider: string;
  model: string;
  finishReason?: string;
}

export interface LLMProvider {
  readonly provider: string;
  readonly model: string;
  /** Stable identity for rate limiting / circuit breaking (no secrets). */
  readonly key: string;
  generate(req: LLMRequest): Promise<LLMResponse>;
}

export type ModelRole = "fast" | "smart";

export type LLMErrorKind =
  | "rate_limited"
  | "quota_exhausted"
  | "auth"
  | "not_found"
  | "bad_request"
  | "overloaded"
  | "server"
  | "timeout"
  | "network"
  | "invalid_response"
  | "safety"
  | "aborted"
  | "unavailable";

const RETRYABLE: ReadonlySet<LLMErrorKind> = new Set(["rate_limited", "overloaded", "server", "timeout", "network", "invalid_response"]);

export class LLMError extends Error {
  readonly kind: LLMErrorKind;
  readonly status?: number;
  readonly retryAfterMs?: number;
  readonly provider?: string;
  readonly model?: string;

  constructor(
    kind: LLMErrorKind,
    message: string,
    opts: { status?: number; retryAfterMs?: number; provider?: string; model?: string } = {},
  ) {
    super(message);
    this.name = "LLMError";
    this.kind = kind;
    this.status = opts.status;
    this.retryAfterMs = opts.retryAfterMs;
    this.provider = opts.provider;
    this.model = opts.model;
  }

  get retryable(): boolean {
    return RETRYABLE.has(this.kind);
  }

  /** Errors after which this target should be skipped for a while. */
  get disablesTarget(): boolean {
    return this.kind === "quota_exhausted" || this.kind === "auth" || this.kind === "not_found";
  }
}

export function isAbortError(e: unknown): boolean {
  return (e instanceof LLMError && e.kind === "aborted") || (e instanceof Error && e.name === "AbortError");
}
