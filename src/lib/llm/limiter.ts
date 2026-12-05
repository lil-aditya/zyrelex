import { LLMError } from "./types";

/** Abortable sleep. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new LLMError("aborted", "Run aborted"));
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, Math.max(0, ms));
    const onAbort = () => {
      clearTimeout(timer);
      reject(new LLMError("aborted", "Run aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Token bucket (requests/minute) + concurrency cap for one model endpoint.
 * Free-tier LLM quotas are per model, so each target gets its own limiter,
 * shared by every run handled by this server instance.
 */
export class RateLimiter {
  private tokens: number;
  private last = Date.now();
  private pausedUntil = 0;
  private active = 0;
  private readonly capacity: number;
  private readonly perMs: number;

  constructor(
    readonly rpm: number,
    readonly maxConcurrent: number,
  ) {
    this.capacity = Math.max(1, Math.floor(rpm / 2));
    this.tokens = this.capacity;
    this.perMs = rpm / 60_000;
  }

  private refill() {
    const now = Date.now();
    this.tokens = Math.min(this.capacity, this.tokens + (now - this.last) * this.perMs);
    this.last = now;
  }

  /** Back off the whole bucket after the provider said 429. */
  penalize(ms: number) {
    this.pausedUntil = Math.max(this.pausedUntil, Date.now() + ms);
    this.tokens = 0;
  }

  /** Milliseconds until a request could start (0 = now). */
  estimateWait(): number {
    this.refill();
    const pause = Math.max(0, this.pausedUntil - Date.now());
    const tokenWait = this.tokens >= 1 ? 0 : (1 - this.tokens) / this.perMs;
    return Math.max(pause, tokenWait);
  }

  async acquire(signal?: AbortSignal): Promise<() => void> {
    for (;;) {
      if (signal?.aborted) throw new LLMError("aborted", "Run aborted");
      this.refill();
      const now = Date.now();
      if (now >= this.pausedUntil && this.tokens >= 1 && this.active < this.maxConcurrent) {
        this.tokens -= 1;
        this.active++;
        let released = false;
        return () => {
          if (!released) {
            released = true;
            this.active--;
          }
        };
      }
      const wait = Math.max(50, Math.min(2_000, this.estimateWait() || 100));
      await sleep(wait, signal);
    }
  }
}
