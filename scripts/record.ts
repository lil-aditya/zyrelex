/**
 * Record real investigations for the "Recorded investigations" replay list
 * (lets judges watch a full run even when live LLM quota is exhausted).
 *
 *   npm run record -- --scenarios checkout-timeouts,checkout-provider-errors --seed 7
 *
 * Only completed runs are saved; recordings are genuine event logs.
 */
import type { RunMode } from "../src/lib/orchestrator/events";
import { SCENARIOS } from "../src/lib/sim/scenarios";
import { saveRecording } from "./recordings";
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

async function main() {
  for (const id of ids) {
    console.log(`\n● recording ${id} seed=${seed}`);
    const { status, events, bundle } = await runHeadless(id, seed, mode, true);
    if (status !== "completed") {
      console.log(`  skipped: status ${status}`);
      continue;
    }
    console.log(`  saved ${saveRecording(id, seed, events, bundle)}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
