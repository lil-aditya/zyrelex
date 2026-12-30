/**
 * Backtest the prevention step on the diagnoses real runs produced.
 * Deterministic: no model calls. For every run in the given eval results it
 * takes the root-cause service the report named, writes the detection rule,
 * and reports how it does on held-out recurrences and normal traffic. The
 * control watches only the alerting service (no diagnosis), which is what
 * tightening the existing alert would give you.
 *
 *   npx tsx scripts/eval-prevention.ts [results.json ...] [--out eval/prevention]
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { EARLY_WARNING_MINUTES, proposeDetection, type PreventionView } from "../src/lib/remediation/prevention";
import { runScenario } from "../src/lib/sim/scenarios";
import { TelemetryStore } from "../src/lib/telemetry/store";

const args = process.argv.slice(2);
const outIdx = args.indexOf("--out");
const outDir = outIdx >= 0 ? args[outIdx + 1] : "eval/prevention";
const inputs = args.filter((a, i) => a !== "--out" && i !== outIdx + 1);
const files = inputs.length ? inputs : ["eval/results.json", "eval/ablation/closed-loop/results.json"];

interface Row {
  scenario: string;
  seed: number;
  reported: { service: string };
  grade: { rootCauseService: boolean };
}

interface Line {
  run: string;
  source: string;
  diagnosis: string;
  diagnosisCorrect: boolean;
  withDiagnosis: PreventionView | null;
  alertOnly: PreventionView | null;
}

const lines: Line[] = [];
for (const file of files) {
  const { rows } = JSON.parse(readFileSync(file, "utf8")) as { rows: Row[] };
  for (const r of rows) {
    if (!r.reported?.service) continue;
    const store = new TelemetryStore(runScenario(r.scenario, r.seed).bundle);
    lines.push({
      run: `${r.scenario} ${r.seed}`,
      source: file,
      diagnosis: r.reported.service,
      diagnosisCorrect: r.grade.rootCauseService,
      withDiagnosis: proposeDetection(store, { service: r.reported.service }),
      alertOnly: proposeDetection(store, { service: store.bundle.alert.service }),
    });
  }
}

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

function summarize(views: Array<PreventionView | null>) {
  const v = views.filter((x): x is PreventionView => Boolean(x));
  return {
    runs: views.length,
    rules: v.length,
    earlyWarnings: v.filter((x) => x.verdict === "early_warning").length,
    medianLeadMinutes: median(v.map((x) => x.incident.leadMinutes)),
    recurrencesCaughtEarly: v.reduce((n, x) => n + x.recurrences.caughtEarly, 0),
    recurrencesTested: views.reduce((n, x) => n + (x?.recurrences.tested ?? lines[0]?.withDiagnosis?.recurrences.tested ?? 5), 0),
    recurrenceEarlyWarnings: v.reduce((n, x) => n + x.recurrences.earlyWarnings, 0),
    recurrenceMedianLeadMinutes: median(v.flatMap((x) => (x.recurrences.medianLeadMinutes !== null ? [x.recurrences.medianLeadMinutes] : []))),
    falsePages: v.reduce((n, x) => n + x.healthy.falsePages, 0),
    healthyHoursPerRule: v[0]?.healthy.hours ?? 0,
  };
}

const withDx = summarize(lines.map((l) => l.withDiagnosis));
const control = summarize(lines.map((l) => l.alertOnly));
const early = [...new Set(lines.filter((l) => l.withDiagnosis?.verdict === "early_warning").map((l) => l.run.split(" ")[0]))];

const cell = (p: PreventionView | null) => (p ? `${p.incident.leadMinutes} min` : "none");
const md = [
  `# Prevention backtest`,
  ``,
  `For each of ${lines.length} recorded runs (${files.map((f) => `\`${f}\``).join(", ")}), \`scripts/eval-prevention.ts\` takes the root-cause service the report named and writes the detection rule the shipped code would propose. No model calls.`,
  ``,
  `A rule is chosen on the investigated incident only, among rules that never page on ${lines[0]?.withDiagnosis?.calibration.windows ?? 12} calibration windows of normal traffic or in the incident's own first 20 minutes, and whose condition holds from the page to the alert. It is then tested on data it was never chosen on: ${lines[0]?.withDiagnosis?.recurrences.tested ?? 5} fresh recurrences of the same failure (other seeds of the twin) and ${lines[0]?.withDiagnosis?.healthy.windows ?? 24} other normal windows (${withDx.healthyHoursPerRule} h per rule).`,
  ``,
  `| | With the run's diagnosis | Control: alerting service only |`,
  `| --- | --- | --- |`,
  `| Rule found | ${withDx.rules} of ${withDx.runs} | ${control.rules} of ${control.runs} |`,
  `| Early warning on the incident (≥ ${EARLY_WARNING_MINUTES} min before the alert) | **${withDx.earlyWarnings} of ${withDx.runs}** | ${control.earlyWarnings} of ${control.runs} |`,
  `| Median lead on the incident | ${withDx.medianLeadMinutes} min | ${control.medianLeadMinutes} min |`,
  `| Held-out recurrences paged before their alert | ${withDx.recurrencesCaughtEarly} of ${withDx.recurrencesTested} | ${control.recurrencesCaughtEarly} of ${control.recurrencesTested} |`,
  `| Held-out recurrences warned ≥ ${EARLY_WARNING_MINUTES} min early | **${withDx.recurrenceEarlyWarnings} of ${withDx.recurrencesTested}** | ${control.recurrenceEarlyWarnings} of ${control.recurrencesTested} |`,
  `| False pages on held-out normal traffic | ${withDx.falsePages} in ${withDx.rules * withDx.healthyHoursPerRule} h | ${control.falsePages} in ${control.rules * control.healthyHoursPerRule} h |`,
  ``,
  `Early warnings exist for ${early.length ? early.map((e) => `\`${e}\``).join(", ") : "no scenario"}. The other incident types give no warning in the metrics: the rule pages a minute or three before the existing alert because it watches the right service, not because it saw it coming. For those, prevention has to come from the change side.`,
  ``,
  `| Run | Diagnosis (from the run) | Rule | This incident | Recurrences caught early (median lead) | False pages | Alerting service only |`,
  `| --- | --- | --- | --- | --- | --- | --- |`,
  ...lines.map((l) => {
    const p = l.withDiagnosis;
    return `| ${l.run} | ${l.diagnosis}${l.diagnosisCorrect ? "" : " ❌"} | ${p ? `\`${p.rule.text}\`` : "none"} | ${cell(p)} | ${p ? `${p.recurrences.caughtEarly}/${p.recurrences.tested} (${p.recurrences.medianLeadMinutes ?? "n/a"} min)` : "n/a"} | ${p ? `${p.healthy.falsePages}/${p.healthy.windows}` : "n/a"} | ${cell(l.alertOnly)} |`;
  }),
  ``,
  `Lead = minutes before the alert that actually fired. The twin's normal traffic shares the platform, load curve and noise model with the incidents, so these numbers say the rule is specific to the failure, not that it would survive a real production's seasonality.`,
  ``,
].join("\n");

mkdirSync(outDir, { recursive: true });
writeFileSync(`${outDir}/RESULTS.md`, md);
writeFileSync(
  `${outDir}/results.json`,
  JSON.stringify(
    {
      files,
      summary: { withDiagnosis: withDx, alertServiceOnly: control, earlyWarningScenarios: early },
      rows: lines.map((l) => ({
        run: l.run,
        diagnosis: l.diagnosis,
        diagnosisCorrect: l.diagnosisCorrect,
        rule: l.withDiagnosis?.rule.text ?? null,
        verdict: l.withDiagnosis?.verdict ?? null,
        leadMinutes: l.withDiagnosis?.incident.leadMinutes ?? null,
        recurrences: l.withDiagnosis?.recurrences ?? null,
        falsePages: l.withDiagnosis?.healthy.falsePages ?? null,
        alertServiceOnly: l.alertOnly ? { rule: l.alertOnly.rule.text, leadMinutes: l.alertOnly.incident.leadMinutes } : null,
      })),
    },
    null,
    2,
  ) + "\n",
);
console.log(md);
