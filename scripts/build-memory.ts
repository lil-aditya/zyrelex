/**
 * Build the seed incident memory from the recorded runs in public/recordings.
 * Every case comes from a genuine, completed investigation: the diagnosis is
 * the report the agents wrote, the fix is the best option the twin verified.
 *
 *   npx tsx scripts/build-memory.ts
 */
import { readFileSync, writeFileSync } from "node:fs";
import { buildCase, type IncidentCase } from "../src/lib/memory/cases";
import type { RunEvent } from "../src/lib/orchestrator/events";
import { runScenario } from "../src/lib/sim/scenarios";
import { TelemetryStore } from "../src/lib/telemetry/store";

const DIR = "public/recordings";
const index = JSON.parse(readFileSync(`${DIR}/index.json`, "utf8")) as Array<{ file: string; fix?: string }>;
const cases: IncidentCase[] = [];

// Only runs whose diagnosis matched ground truth become seed cases: the stand-in
// for a human confirming the postmortem before it is remembered.
const evalRows = JSON.parse(readFileSync("eval/results.json", "utf8")).rows as Array<{ scenario: string; seed: number; grade?: { correct: boolean } }>;
const confirmed = new Set(evalRows.filter((r) => r.grade?.correct).map((r) => `${r.scenario}-${r.seed}`));

for (const entry of index) {
  const { file } = entry;
  const { events } = JSON.parse(readFileSync(`${DIR}/${file}.json`, "utf8")) as { events: RunEvent[] };
  const started = events.find((e) => e.type === "run.started");
  const report = events.find((e) => e.type === "report");
  const rem = events.find((e) => e.type === "remediation");
  const done = events.find((e) => e.type === "run.completed");
  if (started?.type !== "run.started" || started.source.kind !== "scenario" || report?.type !== "report" || done?.type !== "run.completed") {
    console.log(`skip ${file}: incomplete`);
    continue;
  }
  const store = new TelemetryStore(runScenario(started.source.scenarioId, started.source.seed).bundle);
  const best = rem?.type === "remediation" ? rem.results[rem.best] : undefined;
  if (rem?.type === "remediation") {
    const pick = rem.results[rem.recommended];
    entry.fix = `${pick.label} · ${pick.outcome.replace("_", " ")}`;
  }
  if (!confirmed.has(file)) {
    console.log(`skip ${file}: diagnosis not confirmed by the eval grader`);
    continue;
  }
  const c = buildCase(store, file.replace(/[^a-z0-9]/gi, "").slice(-6), report.report, report.verification, best && best.outcome !== "invalid" ? best : undefined);
  c.createdAt = done.at;
  c.runId = file;
  cases.push(c);
  console.log(`${c.id}  ${file}  -> ${c.diagnosis.service} / ${c.diagnosis.category}${c.remediation ? ` · fix: ${c.remediation.label} (${c.remediation.outcome})` : ""}`);
}

writeFileSync("src/lib/memory/seed-cases.json", JSON.stringify(cases, null, 1) + "\n");
writeFileSync(`${DIR}/index.json`, JSON.stringify(index, null, 2));
console.log(`\nwrote ${cases.length} seed cases to src/lib/memory/seed-cases.json`);
