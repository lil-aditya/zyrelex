import type { CaseReview, IncidentCase } from "../memory/cases";
import type { RunEvent } from "../orchestrator/events";

/**
 * Run persistence. Uses Upstash Redis (REST) when configured — the Vercel
 * Marketplace "Upstash for Redis" integration sets KV_REST_API_URL/TOKEN —
 * otherwise an in-memory LRU (fine for local dev; per-instance on serverless).
 */

export interface StoredRunMeta {
  id: string;
  createdAt: number;
  title: string;
  scenarioId?: string;
  seed?: number;
  status: string;
  rootCause?: string;
  durationMs?: number;
}

export interface StoredRun extends StoredRunMeta {
  events: RunEvent[];
}

export interface RunStore {
  readonly kind: string;
  save(run: StoredRun): Promise<void>;
  get(id: string): Promise<StoredRun | null>;
  list(limit: number): Promise<StoredRunMeta[]>;
  incr(key: string, ttlSeconds: number): Promise<number>;
  /** Incident memory, newest first. */
  addCase(c: IncidentCase): Promise<void>;
  listCases(limit: number): Promise<IncidentCase[]>;
  /** On-call verdicts on remembered diagnoses, by case id. */
  setReview(caseId: string, review: CaseReview): Promise<void>;
  listReviews(): Promise<Record<string, CaseReview>>;
}

function stripEvents(run: StoredRun): StoredRunMeta {
  const meta: StoredRunMeta & { events?: unknown } = { ...run };
  delete meta.events;
  return meta;
}

class MemoryRunStore implements RunStore {
  readonly kind = "memory";
  private runs = new Map<string, StoredRun>();
  private counters = new Map<string, { n: number; exp: number }>();
  private cases: IncidentCase[] = [];
  private reviews: Record<string, CaseReview> = {};

  async setReview(caseId: string, review: CaseReview) {
    this.reviews[caseId] = review;
  }
  async listReviews() {
    return { ...this.reviews };
  }

  async addCase(c: IncidentCase) {
    this.cases = [c, ...this.cases.filter((x) => x.id !== c.id)].slice(0, 300);
  }
  async listCases(limit: number) {
    return this.cases.slice(0, limit);
  }

  async save(run: StoredRun) {
    this.runs.delete(run.id);
    this.runs.set(run.id, run);
    while (this.runs.size > 40) this.runs.delete(this.runs.keys().next().value as string);
  }
  async get(id: string) {
    return this.runs.get(id) ?? null;
  }
  async list(limit: number) {
    return [...this.runs.values()]
      .reverse()
      .slice(0, limit)
      .map(stripEvents);
  }
  async incr(key: string, ttlSeconds: number) {
    const now = Date.now();
    const c = this.counters.get(key);
    if (!c || c.exp < now) {
      this.counters.set(key, { n: 1, exp: now + ttlSeconds * 1000 });
      return 1;
    }
    c.n++;
    return c.n;
  }
}

class UpstashRunStore implements RunStore {
  readonly kind = "upstash-redis";
  constructor(
    private url: string,
    private token: string,
  ) {}

  private async cmd<T>(...args: Array<string | number>): Promise<T> {
    const res = await fetch(this.url, {
      method: "POST",
      headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json" },
      body: JSON.stringify(args),
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`Redis ${args[0]} failed: HTTP ${res.status}`);
    const json = (await res.json()) as { result: T; error?: string };
    if (json.error) throw new Error(`Redis ${args[0]} failed: ${json.error}`);
    return json.result;
  }

  async save(run: StoredRun) {
    const { events, ...meta } = run;
    const ttl = 60 * 60 * 24 * 30;
    await this.cmd("SET", `run:${run.id}`, JSON.stringify({ ...meta, events }), "EX", ttl);
    await this.cmd("SET", `runmeta:${run.id}`, JSON.stringify(meta), "EX", ttl);
    await this.cmd("LREM", "runs:index", 0, run.id);
    await this.cmd("LPUSH", "runs:index", run.id);
    await this.cmd("LTRIM", "runs:index", 0, 199);
  }
  async get(id: string) {
    const raw = await this.cmd<string | null>("GET", `run:${id}`);
    return raw ? (JSON.parse(raw) as StoredRun) : null;
  }
  async list(limit: number) {
    const ids = await this.cmd<string[]>("LRANGE", "runs:index", 0, limit - 1);
    if (!ids.length) return [];
    const metas = await this.cmd<Array<string | null>>("MGET", ...ids.map((i) => `runmeta:${i}`));
    return metas.filter((m): m is string => Boolean(m)).map((m) => JSON.parse(m) as StoredRunMeta);
  }
  async setReview(caseId: string, review: CaseReview) {
    await this.cmd("HSET", "memory:reviews", caseId, JSON.stringify(review));
  }
  async listReviews() {
    const flat = await this.cmd<string[]>("HGETALL", "memory:reviews");
    const out: Record<string, CaseReview> = {};
    for (let i = 0; i + 1 < flat.length; i += 2) out[flat[i]] = JSON.parse(flat[i + 1]) as CaseReview;
    return out;
  }
  async addCase(c: IncidentCase) {
    await this.cmd("LPUSH", "memory:cases", JSON.stringify(c));
    await this.cmd("LTRIM", "memory:cases", 0, 299);
  }
  async listCases(limit: number) {
    const raw = await this.cmd<string[]>("LRANGE", "memory:cases", 0, limit - 1);
    return raw.map((r) => JSON.parse(r) as IncidentCase);
  }
  async incr(key: string, ttlSeconds: number) {
    const n = await this.cmd<number>("INCR", key);
    if (n === 1) await this.cmd("EXPIRE", key, ttlSeconds);
    return n;
  }
}

let instance: RunStore | undefined;

export function getRunStore(): RunStore {
  if (instance) return instance;
  const url = process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN;
  instance = url && token ? new UpstashRunStore(url, token) : new MemoryRunStore();
  return instance;
}

/** Fixed-window limiter backed by the run store (shared across instances with Redis). */
export async function checkRateLimit(key: string, limit: number, windowSeconds: number): Promise<{ ok: boolean; count: number }> {
  try {
    const count = await getRunStore().incr(`rl:${key}:${Math.floor(Date.now() / 1000 / windowSeconds)}`, windowSeconds);
    return { ok: count <= limit, count };
  } catch {
    // Fail open: storage hiccups must not take the demo down.
    return { ok: true, count: 0 };
  }
}
