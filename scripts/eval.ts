/**
 * Benchmark the agent team against scenario ground truth.
 *
 *   npm run eval -- --seeds 2 --mode standard [--scenarios a,b] [--record] [--memory on]
 *
 * Writes eval/results.json and eval/RESULTS.md. Every number comes from real
 * runs against the configured LLM — nothing is hand-entered. Memory is off by
 * default so diagnosis accuracy is measured without precedents.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { gradeReport, type Grade } from "../src/lib/eval/grade";
import { describeServerModels } from "../src/lib/llm/config";
import type { IncidentCase, MemoryPort } from "../src/lib/memory/cases";
import seedCases from "../src/lib/memory/seed-cases.json";
import type { RunMode } from "../src/lib/orchestrator/events";
import { SCENARIOS } from "../src/lib/sim/scenarios";
import { saveRecording } from "./recordings";
import { runHeadless, type Variant } from "./run-headless";

try {
  process.loadEnvFile(".env.local");
} catch {
  /* no .env.local — rely on the environment */
}

const arg = (name: string, def: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
};
const seeds = Number(arg("seeds", "1"));
const mode = arg("mode", "standard") as RunMode;
const only = arg("scenarios", "").split(",").filter(Boolean);
const seedBase = Number(arg("seed-base", "100"));
const record = process.argv.includes("--record");
const useMemory = arg("memory", "off") === "on";
const out = arg("out", "eval");
const resume = process.argv.includes("--resume");
const variant = arg("variant", "team") as Variant;

const memoryCases: IncidentCase[] = [...(seedCases as unknown as IncidentCase[])];
const memory: MemoryPort | undefined = useMemory ? { list: async () => [...memoryCases], add: async (c) => void memoryCases.unshift(c) } : undefined;

interface Row {
  scenario: string;
  seed: number;
  status: string;
  durationMs: number;
  llmCalls: number;
  toolCalls: number;
  cacheHits: number;
  tokens: number;
  retries: number;
  precedents?: number;
  escalated?: boolean;
  /** Which gate escalated: "report" (checks on the first responder's report) or "fix" (the twin contradicted it). */
  escalatedAt?: "report" | "fix";
  /** Tool outputs in which the prompt-injection guardrail quarantined text. */
  injections?: number;
  /** Model calls per model that actually served them (after any failover). */
  models?: Record<string, number>;
  reported?: { service: string; category: string; change?: string; confidence: number };
  grade?: Grade;
  remediation?: {
    recommended: string;
    outcome: string;
    policy: string;
    best: string;
    bestOutcome: string;
    twinChecked: number;
    /** Twin search ran: extra actions dry-run by code, and how many were added. */
    search?: { tested: number; added: number };
    /** The recommendation came from the twin search (or the twin's best), not the Responder. */
    fromSearch?: boolean;
    overridden?: boolean;
    coherence?: string;
  };
  error?: string;
}

async function main() {
  const prior = resume && existsSync(`${out}/results.json`) ? (JSON.parse(readFileSync(`${out}/results.json`, "utf8")).rows as Row[]) : [];
  const rows: Row[] = prior.filter((r) => r.status === "completed" || r.status === "degraded");
  const list = SCENARIOS.filter((s) => !only.length || only.includes(s.id));
  if (rows.length) console.log(`resuming: ${rows.length} completed runs kept from ${out}/results.json`);
  console.log(`WarRoom eval (${variant}): ${list.length} scenarios × ${seeds} seeds, mode=${mode}, memory=${useMemory ? `on (${memoryCases.length} cases)` : "off"}`);
  console.log(`models: ${JSON.stringify(describeServerModels())}`);
  for (const s of list) {
    for (let k = 0; k < seeds; k++) {
      const seed = seedBase + k;
      if (rows.some((r) => r.scenario === s.id && r.seed === seed)) continue;
      console.log(`\n▶ ${s.id} seed=${seed}`);
      const t0 = Date.now();
      const { status, events, bundle, truth } = await runHeadless(s.id, seed, mode, true, memory, variant);
      const done = events.findLast((e) => e.type === "run.completed" || e.type === "run.failed");
      const stats = done && "stats" in done ? done.stats : undefined;
      const report = events.find((e) => e.type === "report");
      const rem = events.findLast((e) => e.type === "remediation");
      const recalled = events.find((e) => e.type === "memory.recalled");
      const row: Row = {
        scenario: s.id,
        seed,
        status,
        durationMs: Date.now() - t0,
        llmCalls: stats?.llmCalls ?? 0,
        toolCalls: stats?.toolCalls ?? 0,
        cacheHits: stats?.cacheHits ?? 0,
        tokens: (stats?.inputTokens ?? 0) + (stats?.outputTokens ?? 0),
        retries: stats?.retries ?? 0,
        ...(recalled?.type === "memory.recalled" ? { precedents: recalled.matches.length } : {}),
        ...((() => {
          const all = events.filter((e) => e.type === "escalation");
          const up = all.find((e) => e.type === "escalation" && e.escalate);
          return all.length ? { escalated: Boolean(up), ...(up?.type === "escalation" && up.stage ? { escalatedAt: up.stage } : {}) } : {};
        })()),
        injections: events.filter((e) => e.type === "guardrail.injection").length,
        ...(stats?.models ? { models: { ...stats.models } } : {}),
      };
      if (rem?.type === "remediation") {
        const r = rem.results[rem.recommended];
        const b = rem.results[rem.best];
        row.remediation = {
          recommended: r.label,
          outcome: r.outcome,
          policy: r.policy.decision,
          best: b.label,
          bestOutcome: b.outcome,
          twinChecked: rem.results.length,
          ...(rem.search ? { search: { tested: rem.search.tested, added: rem.search.added }, fromSearch: rem.recommended >= rem.search.from } : {}),
          ...(rem.overridden ? { overridden: true } : {}),
          ...(rem.coherence ? { coherence: rem.coherence.status } : {}),
        };
      }
      if (report?.type === "report") {
        row.reported = {
          service: report.report.root_cause.service,
          category: report.report.root_cause.category,
          change: report.report.root_cause.causal_change,
          confidence: report.report.confidence,
        };
        row.grade = gradeReport(report.report, report.verification, truth, bundle);
        if (record && status === "completed") console.log(`  recorded ${saveRecording(s.id, seed, events, bundle)}`);
        console.log(
          `  → ${row.grade.correct ? "CORRECT" : "WRONG"}: ${row.reported.service}/${row.reported.category}/${row.reported.change ?? "-"} (truth ${truth.rootCauseServices[0]}/${truth.causalChangeId ?? "-"}) recall=${row.grade.evidenceRecall.toFixed(2)}${row.remediation ? ` · fix: ${row.remediation.recommended} → ${row.remediation.outcome}` : ""}`,
        );
      } else {
        row.error = done?.type === "run.failed" ? done.error : "no report";
        console.log(`  → FAILED: ${row.error}`);
      }
      rows.push(row);
      writeResults(rows, false);
    }
  }

  writeResults(rows, true);
}

/** "model: n calls" across all runs, most used first; failover means this can differ from the configured models. */
function servedBy(rows: Row[]): string {
  const total: Record<string, number> = {};
  for (const r of rows) for (const [m, n] of Object.entries(r.models ?? {})) total[m] = (total[m] ?? 0) + n;
  return Object.entries(total)
    .sort((a, b) => b[1] - a[1])
    .map(([m, n]) => `${m.replace(/^gemini\//, "")}: ${n}`)
    .join(", ");
}

/** Written after every run, so an interrupted eval keeps its progress (resume with --resume). */
function writeResults(rows: Row[], print: boolean) {
  const graded = rows.filter((r) => r.grade);
  const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : "n/a");
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const summary = {
    runs: rows.length,
    completed: graded.length,
    rootCauseAccuracy: pct(graded.filter((r) => r.grade!.correct).length, rows.length),
    serviceAccuracy: pct(graded.filter((r) => r.grade!.rootCauseService).length, rows.length),
    recommendedFixResolves: pct(rows.filter((r) => r.remediation?.outcome === "resolved").length, rows.length),
    meanEvidenceRecall: avg(graded.map((r) => r.grade!.evidenceRecall)).toFixed(2),
    meanCitationPrecision: avg(graded.map((r) => r.grade!.citationPrecision)).toFixed(2),
    medianDurationS: Math.round([...rows.map((r) => r.durationMs)].sort((a, b) => a - b)[Math.floor(rows.length / 2)] / 1000),
    meanLlmCalls: avg(rows.map((r) => r.llmCalls)).toFixed(1),
    meanCacheHits: avg(rows.map((r) => r.cacheHits)).toFixed(1),
    ...(rows.some((r) => r.escalated !== undefined) ? { escalatedToTeam: `${rows.filter((r) => r.escalated).length}/${rows.length}` } : {}),
    ...(rows.some((r) => r.escalatedAt === "fix") ? { escalatedByTwin: `${rows.filter((r) => r.escalatedAt === "fix").length}/${rows.length}` } : {}),
    ...(rows.some((r) => r.remediation?.coherence) ? { fixActsOnDiagnosis: `${rows.filter((r) => r.remediation?.coherence === "coherent").length}/${rows.length}` } : {}),
    ...(rows.some((r) => r.remediation?.coherence) ? { twinSearchRan: `${rows.filter((r) => r.remediation?.search).length}/${rows.length}`, fixFoundByTwinSearch: `${rows.filter((r) => r.remediation?.fromSearch && r.remediation.outcome === "resolved").length}/${rows.length}` } : {}),
    ...(rows.length && rows.every((r) => r.models) ? { modelCallsServedBy: servedBy(rows) } : {}),
  };

  mkdirSync(out, { recursive: true });
  const models = describeServerModels();
  writeFileSync(`${out}/results.json`, JSON.stringify({ generatedAt: new Date().toISOString(), variant, mode, memory: useMemory, models, summary, rows }, null, 2));
  const md = [
    `# WarRoom eval results`,
    ``,
    `Generated ${new Date().toISOString()} · ${variant === "single" ? "**single-agent baseline**" : variant === "adaptive" ? "**adaptive** (first responder, team on failed checks)" : "agent team"} · mode \`${mode}\` · memory ${useMemory ? "on" : "off"} · ${rows.length} runs · models configured: smart \`${models.smart[0]}\`, fast \`${models.fast[0]}\` (with failover; see modelCallsServedBy)`,
    ``,
    `| Metric | Value |`,
    `| --- | --- |`,
    ...Object.entries(summary).map(([k, v]) => `| ${k} | ${v} |`),
    ``,
    `| Scenario | Seed | Reported root cause | Correct | Evidence recall | Citations valid | Causality | Recommended fix (twin outcome · policy) | LLM calls | Time |`,
    `| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |`,
    ...rows.map(
      (r) =>
        `| ${r.scenario} | ${r.seed} | ${r.reported ? `${r.reported.service} · ${r.reported.category}${r.reported.change ? ` · ${r.reported.change}` : ""}` : r.error ?? r.status} | ${r.grade ? (r.grade.correct ? "✅" : "❌") : "—"} | ${r.grade ? r.grade.evidenceRecall.toFixed(2) : "—"} | ${r.grade ? r.grade.citationPrecision.toFixed(2) : "—"} | ${r.grade?.causality ?? "—"} | ${r.remediation ? `${r.remediation.recommended} (${r.remediation.outcome.replace("_", " ")} · ${r.remediation.policy})` : "—"} | ${r.llmCalls} | ${Math.round(r.durationMs / 1000)}s |`,
    ),
    ``,
  ].join("\n");
  writeFileSync(`${out}/RESULTS.md`, md);
  if (print) console.log(`\n${md}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
