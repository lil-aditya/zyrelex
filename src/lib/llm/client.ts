import { RateLimiter, sleep } from "./limiter";
import { LLMError, type LLMProvider, type LLMRequest, type LLMResponse, type ModelRole } from "./types";

/**
 * Resilient LLM client used by every agent.
 *
 *  role ("fast" | "smart") -> ordered chain of targets (provider+model)
 *  per target: shared RPM limiter, retries with exponential backoff + jitter
 *              honouring server Retry-After / RetryInfo
 *  across targets: failover on quota exhaustion / auth / missing model / retries
 *              exhausted, with a process-wide circuit breaker so later runs skip
 *              a target that is known to be out of quota.
 */

export interface LLMTarget {
  provider: LLMProvider;
  limiter: RateLimiter;
}

export interface LLMCallInfo {
  agentId: string;
  provider: string;
  model: string;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
}

export interface LLMRetryInfo {
  agentId: string;
  provider: string;
  model: string;
  attempt: number;
  kind: string;
  delayMs: number;
  message: string;
}

export interface LLMFailoverInfo {
  agentId: string;
  from: string;
  to: string;
  reason: string;
}

export interface LLMHooks {
  onCall?(info: LLMCallInfo): void;
  onRetry?(info: LLMRetryInfo): void;
  onFailover?(info: LLMFailoverInfo): void;
}

export interface LLMClientOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  /** Epoch ms after which no new waits are started (run deadline). */
  deadline?: number;
  hooks?: LLMHooks;
}

/** Process-wide circuit breaker: target key -> disabled-until epoch ms. */
const breaker = new Map<string, { until: number; reason: string }>();
const limiters = new Map<string, RateLimiter>();

export function sharedLimiter(key: string, rpm: number, maxConcurrent: number): RateLimiter {
  let l = limiters.get(key);
  if (!l) {
    l = new RateLimiter(rpm, maxConcurrent);
    limiters.set(key, l);
  }
  return l;
}

export function breakerStatus(): Array<{ target: string; until: number; reason: string }> {
  const now = Date.now();
  return [...breaker.entries()].filter(([, v]) => v.until > now).map(([target, v]) => ({ target, ...v }));
}

export function resetBreaker() {
  breaker.clear();
}

export class LLMClient {
  private readonly chains: Record<ModelRole, LLMTarget[]>;
  private readonly maxRetries: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly deadline?: number;
  private readonly hooks: LLMHooks;

  constructor(chains: Record<ModelRole, LLMTarget[]>, opts: LLMClientOptions = {}) {
    this.chains = chains;
    this.maxRetries = opts.maxRetries ?? 3;
    this.baseDelayMs = opts.baseDelayMs ?? 1_500;
    this.maxDelayMs = opts.maxDelayMs ?? 30_000;
    this.deadline = opts.deadline;
    this.hooks = opts.hooks ?? {};
  }

  get configured(): boolean {
    return this.chains.fast.length > 0 || this.chains.smart.length > 0;
  }

  describe(): Record<ModelRole, string[]> {
    return {
      fast: this.chains.fast.map((t) => `${t.provider.provider}/${t.provider.model}`),
      smart: this.chains.smart.map((t) => `${t.provider.provider}/${t.provider.model}`),
    };
  }

  private backoff(attempt: number): number {
    const exp = Math.min(this.maxDelayMs, this.baseDelayMs * 2 ** attempt);
    return Math.round(exp * (0.75 + Math.random() * 0.5));
  }

  async generate(role: ModelRole, req: LLMRequest, agentId: string): Promise<LLMResponse> {
    const chain = this.chains[role].length ? this.chains[role] : this.chains[role === "fast" ? "smart" : "fast"];
    if (!chain.length) throw new LLMError("unavailable", "No LLM provider configured. Set GEMINI_API_KEY or supply your own key.");

    let lastError: LLMError | undefined;
    const tried: string[] = [];
    for (let ti = 0; ti < chain.length; ti++) {
      const target = chain[ti];
      const label = `${target.provider.provider}/${target.provider.model}`;
      const tripped = breaker.get(target.provider.key);
      if (tripped && tripped.until > Date.now()) {
        lastError = new LLMError("unavailable", `${label} skipped: ${tripped.reason}`);
        continue;
      }
      if (tried.length) this.hooks.onFailover?.({ agentId, from: tried[tried.length - 1], to: label, reason: lastError?.message ?? "previous target failed" });
      tried.push(label);

      for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
        const release = await target.limiter.acquire(req.signal);
        const t0 = Date.now();
        try {
          const res = await target.provider.generate(req);
          this.hooks.onCall?.({
            agentId,
            provider: res.provider,
            model: res.model,
            latencyMs: Date.now() - t0,
            inputTokens: res.usage.inputTokens,
            outputTokens: res.usage.outputTokens,
          });
          return res;
        } catch (e) {
          const err = e instanceof LLMError ? e : new LLMError("server", e instanceof Error ? e.message : String(e));
          lastError = err;
          if (err.kind === "aborted") throw err;
          if (err.kind === "rate_limited") target.limiter.penalize(err.retryAfterMs ?? this.backoff(attempt));
          if (err.disablesTarget) {
            const ttl = err.kind === "quota_exhausted" ? 15 * 60_000 : 5 * 60_000;
            breaker.set(target.provider.key, { until: Date.now() + ttl, reason: err.message.slice(0, 160) });
            break;
          }
          if (!err.retryable || attempt === this.maxRetries) break;
          const delay = Math.min(this.maxDelayMs * 2, err.retryAfterMs ?? this.backoff(attempt));
          if (this.deadline && Date.now() + delay > this.deadline - 15_000) break;
          this.hooks.onRetry?.({
            agentId,
            provider: target.provider.provider,
            model: target.provider.model,
            attempt: attempt + 1,
            kind: err.kind,
            delayMs: delay,
            message: err.message.slice(0, 200),
          });
          await sleep(delay, req.signal);
        } finally {
          release();
        }
      }
    }
    throw lastError ?? new LLMError("unavailable", "All LLM targets failed");
  }
}
