/**
 * Replay the closed loop (twin search + fix-coherence gate) on recorded runs
 * from a version that didn't have it. Deterministic: no model calls. It uses
 * the reports and fix plans the agents actually wrote, re-measures every
 * candidate in the twin, then asks what the shipped code would have done.
 *
 *   npx tsx scripts/replay-closed-loop.ts [recordings dir] [output .md]
 *
 * It cannot say what the team would have concluded after an escalation it
 * never ran; it only reports where the loop would have acted.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { gradeReport } from "../src/lib/eval/grade";
import type { RemediationView, RunEvent } from "../src/lib/orchestrator/events";
import { closeTheLoop, pickBest } from "../src/lib/orchestrator/run";
import { verifyReport } from "../src/lib/orchestrator/verify";
import { dryRun } from "../src/lib/remediation/twin";
import { runScenario } from "../src/lib/sim/scenarios";
import { TelemetryStore } from "../src/lib/telemetry/store";

const dir = process.argv[2] ?? "eval/open-loop/recordings";
const out = process.argv[3] ?? "eval/open-loop/REPLAY.md";

interface Line {
  run: string;
  path: "fast path" | "escalated";
  correct: boolean;
  before: string;
  coherence: string;
  search: string;
  after: string;
  secondGate: boolean;
  changed: boolean;
}

const lines: Line[] = [];
for (const file of readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "index.json").sort()) {
  const { events } = JSON.parse(readFileSync(`${dir}/${file}`, "utf8")) as { events: RunEvent[] };
  const started = events.find((e) => e.type === "run.started");
  const report = events.findLast((e) => e.type === "report");
  const rem = events.findLast((e) => e.type === "remediation");
  if (started?.type !== "run.started" || started.source.kind !== "scenario" || report?.type !== "report" || rem?.type !== "remediation") continue;
  const { scenarioId, seed } = started.source;
  const { bundle, truth } = runScenario(scenarioId, seed);
  const store = new TelemetryStore(bundle);
  const fast = events.some((e) => e.type === "escalation") && !events.some((e) => e.type === "escalation" && e.escalate);

  // Re-measure the recorded candidates with the current twin; it must agree with the recording.
  const results = rem.plan.candidates.map((c) => dryRun(store, { type: c.type, target: c.target }));
  results.forEach((r, i) => {
    if (r.outcome !== rem.results[i]?.outcome) throw new Error(`${file}: twin disagrees with the recording on ${r.label} (${r.outcome} vs ${rem.results[i]?.outcome})`);
  });
  const view: RemediationView = { plan: rem.plan, results, recommended: rem.recommended, best: pickBest(results), twin: rem.twin, degraded: rem.degraded };
  const r = report.report;
  const closed = closeTheLoop(store, view, { service: r.root_cause.service, ...(r.root_cause.causal_change ? { causalChange: r.root_cause.causal_change } : {}) });
  const rec = (v: RemediationView) => `${v.results[v.recommended].label} → ${v.results[v.recommended].outcome.replace("_", " ")}`;
  const secondGate = fast && Boolean(closed.coherence && closed.coherence.status !== "coherent");
  lines.push({
    run: `${scenarioId} ${seed}`,
    path: fast ? "fast path" : "escalated",
    correct: gradeReport(r, verifyReport(store, r), truth, bundle).correct,
    before: rec(view),
    coherence: closed.coherence?.status ?? "n/a",
    search: closed.search ? `${closed.search.tested} tried, ${closed.search.added} added` : "not needed",
    after: rec(closed),
    secondGate,
    changed: secondGate || closed.recommended !== view.recommended || Boolean(closed.search?.added),
  });
}

const changed = lines.filter((l) => l.changed);
const md = [
  `# Closed-loop replay`,
  ``,
  `The shipped twin search and fix-coherence gate, applied by \`scripts/replay-closed-loop.ts\` to ${lines.length} recorded runs from \`${dir}\` (a version without them). No model calls: the reports and fix plans are the ones the agents wrote; every candidate was re-measured in the twin and matched the recording.`,
  ``,
  `The loop would have acted on **${changed.length} of ${lines.length}** runs; it leaves the other ${lines.length - changed.length} unchanged (coherent, no search needed, no extra escalation). What the team would have concluded after an escalation is not simulated here.`,
  ``,
  `| Run | Path | Report correct | Recommended fix (recorded) | Fix coherence | Twin search | Recommended fix (closed loop) | Second gate escalates |`,
  `| --- | --- | --- | --- | --- | --- | --- | --- |`,
  ...lines.map(
    (l) =>
      `| ${l.changed ? `**${l.run}**` : l.run} | ${l.path} | ${l.correct ? "✅" : "❌"} | ${l.before} | ${l.coherence} | ${l.search} | ${l.after} | ${l.secondGate ? "**yes**" : l.path === "fast path" ? "no" : "n/a (already escalated)"} |`,
  ),
  ``,
].join("\n");
writeFileSync(out, md);
console.log(md);
