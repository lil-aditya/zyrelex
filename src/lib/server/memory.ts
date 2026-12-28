import type { CaseReview, IncidentCase, MemoryPort } from "../memory/cases";
import seedCases from "../memory/seed-cases.json";
import { getRunStore } from "./run-store";

/**
 * Server-side incident memory: cases learned from live runs (Redis when
 * configured, otherwise this instance's memory) plus seed cases built from the
 * recorded eval runs, so a fresh deployment already remembers something.
 */
const SEEDS = seedCases as unknown as IncidentCase[];

export function serverMemory(): MemoryPort {
  const store = getRunStore();
  return {
    async list() {
      const [live, reviews] = await Promise.all([store.listCases(200).catch(() => [] as IncidentCase[]), store.listReviews().catch(() => ({}) as Record<string, CaseReview>)]);
      const ids = new Set(live.map((c) => c.id));
      return [...live, ...SEEDS.filter((c) => !ids.has(c.id))].map((c) => (reviews[c.id] ? { ...c, review: reviews[c.id] } : c));
    },
    async add(c) {
      await store.addCase(c);
    },
  };
}

export const seedCaseCount = SEEDS.length;

/** Record an on-call verdict on a remembered diagnosis. */
export async function reviewCase(caseId: string, verdict: CaseReview["verdict"]) {
  await getRunStore().setReview(caseId, { verdict, at: Date.now() });
}
