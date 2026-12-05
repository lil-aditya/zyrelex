/**
 * Record real investigations for the "Recorded investigations" replay list
 * (lets judges watch a full run even when live LLM quota is exhausted).
 *
 *   npm run record -- --scenarios checkout-timeouts,checkout-provider-errors --seed 7
 *
 * Only completed runs are saved; recordings are genuine event logs.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { RunMode } from "../src/lib/orchestrator/events";
import { SCENARIOS } from "../src/lib/sim/scenarios";
import { runHeadless } from "./run-headless";

try {
  process.loadEnvFile(".env.local");
} catch {
  /* no .env.local — rely on the environment */
}

const arg = (name: string, def: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
};
const ids = arg("scenarios", SCENARIOS.map((s) => s.id).join(",")).split(",");
const seed = Number(arg("seed", "7"));
const mode = arg("mode", "standard") as RunMode;

interface IndexEntry {
  file: string;
  title: string;
  rootCause?: string;
  durationMs?: number;
  model?: string;
  recordedAt: string;
}

async function main() {
  const dir = "public/recordings";
  mkdirSync(dir, { recursive: true });
  const indexPath = `${dir}/index.json`;
  const index: IndexEntry[] = existsSync(indexPath) ? JSON.parse(readFileSync(indexPath, "utf8")) : [];
  for (const id of ids) {
    console.log(`\n● recording ${id} seed=${seed}`);
    const { status, events, bundle } = await runHeadless(id, seed, mode, true);
    if (status !== "completed") {
      console.log(`  skipped: status ${status}`);
      continue;
    }
    const report = events.find((e) => e.type === "report");
    const done = events.find((e) => e.type === "run.completed");
    const file = `${id}-${seed}`;
    writeFileSync(`${dir}/${file}.json`, JSON.stringify({ recordedAt: new Date().toISOString(), events }));
    const entry: IndexEntry = {
      file,
      title: bundle.meta.title,
      ...(report?.type === "report" ? { rootCause: `${report.report.root_cause.service} · ${report.report.root_cause.category.replace(/_/g, " ")}` } : {}),
      ...(done?.type === "run.completed" ? { durationMs: done.durationMs, model: Object.keys(done.stats.models).join(", ") } : {}),
      recordedAt: new Date().toISOString(),
    };
    const i = index.findIndex((x) => x.file === file);
    if (i >= 0) index[i] = entry;
    else index.push(entry);
    writeFileSync(indexPath, JSON.stringify(index, null, 2));
    console.log(`  saved ${dir}/${file}.json`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
