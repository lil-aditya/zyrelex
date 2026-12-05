import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { RunEvent } from "../src/lib/orchestrator/events";
import type { TelemetryBundle } from "../src/lib/sim/types";

interface IndexEntry {
  file: string;
  title: string;
  rootCause?: string;
  durationMs?: number;
  model?: string;
  recordedAt: string;
}

const DIR = "public/recordings";

/** Persist a genuine run's event log for the replay list (public/recordings). */
export function saveRecording(scenarioId: string, seed: number, events: RunEvent[], bundle: TelemetryBundle): string {
  mkdirSync(DIR, { recursive: true });
  const indexPath = `${DIR}/index.json`;
  const index: IndexEntry[] = existsSync(indexPath) ? JSON.parse(readFileSync(indexPath, "utf8")) : [];
  const report = events.find((e) => e.type === "report");
  const done = events.find((e) => e.type === "run.completed");
  const file = `${scenarioId}-${seed}`;
  writeFileSync(`${DIR}/${file}.json`, JSON.stringify({ recordedAt: new Date().toISOString(), events }));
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
  return `${DIR}/${file}.json`;
}
