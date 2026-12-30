"use client";

import { useEffect, useState } from "react";
import type { PreventionView } from "@/lib/remediation/prevention";
import { MetricChart } from "./MetricChart";
import { Panel, Tag, btn, fmtTime, label } from "./ui";

/** The rule as a Prometheus alerting rule, ready to paste. */
function prometheusRule(p: PreventionView, alertId?: string): string {
  const name = `${p.rule.service}_${p.rule.metric}_${p.rule.op === ">" ? "high" : "low"}`
    .split(/[^a-zA-Z0-9]+/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join("");
  const rec = `${p.recurrences.caughtEarly}/${p.recurrences.tested} recurrences caught early, ${p.healthy.falsePages} false pages in ${p.healthy.hours} h of normal traffic`;
  return [
    `- alert: ${name}`,
    `  expr: ${p.rule.metric}{service="${p.rule.service}"} ${p.rule.op} ${p.rule.threshold}`,
    `  for: ${p.rule.forMinutes}m`,
    `  labels:`,
    `    severity: page`,
    `    service: ${p.rule.service}`,
    `  annotations:`,
    `    summary: "${p.rule.text}"`,
    `    backtest: "${p.incident.leadMinutes} min before ${alertId ?? "the alert"} in the incident; ${rec}"`,
  ].join("\n");
}

function headline(p: PreventionView): string {
  const lead = p.incident.leadMinutes;
  if (p.verdict === "early_warning") return `This alert would have paged ${lead} minutes before the one that fired.`;
  if (p.verdict === "sooner") return `No early warning in the metrics. A tighter alert on the right service pages ${lead} min sooner.`;
  return "Nothing on the diagnosed path moved before the alert. Prevention has to come from the change side.";
}

export function PreventionPanel({
  view,
  scenario,
  diagnosedService,
  alertId,
}: {
  view?: PreventionView;
  scenario?: { scenarioId: string; seed: number };
  /** Root-cause service from the report: recordings made before prevention existed fetch it with this. */
  diagnosedService?: string;
  alertId?: string;
}) {
  const [fetched, setFetched] = useState<{ key: string; view: PreventionView | null } | null>(null);
  const [copied, setCopied] = useState(false);
  const key = scenario && diagnosedService ? `${scenario.scenarioId}:${scenario.seed}:${diagnosedService}` : null;
  const body = scenario && diagnosedService ? JSON.stringify({ scenarioId: scenario.scenarioId, seed: scenario.seed, service: diagnosedService }) : null;
  const need = !view && key !== null && fetched?.key !== key;

  useEffect(() => {
    if (!need || !body || !key) return;
    let live = true;
    fetch("/api/prevention", { method: "POST", headers: { "content-type": "application/json" }, body })
      .then((r) => (r.ok ? r.json() : { prevention: null }))
      .then((d: { prevention: PreventionView | null }) => live && setFetched({ key, view: d.prevention }))
      .catch(() => live && setFetched({ key, view: null }));
    return () => {
      live = false;
    };
  }, [need, body, key]);

  const p = view ?? (fetched?.key === key ? fetched.view : null);
  if (!p) return null;
  const lead = p.incident.leadMinutes;
  const rec = p.recurrences;

  return (
    <Panel title="Prevent the next one" meta="an alert written and backtested by code in the twin · no model call" className="fade-in mt-10">
      <div className="px-5 py-5 lg:px-6">
        <p className="max-w-[70ch] font-serif text-[22px] font-[420] leading-[1.25] tracking-[-0.01em] text-ink">{headline(p)}</p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Tag tone={p.verdict === "early_warning" ? "good" : p.verdict === "sooner" ? "neutral" : "muted"}>
            {p.verdict === "early_warning" ? "Early warning" : p.verdict === "sooner" ? "Tighter page" : "No earlier signal"}
          </Tag>
          <code className="rounded-[3px] border border-line bg-surface-2 px-2 py-1 font-mono text-[12.5px] text-ink">{p.rule.text}</code>
        </div>

        <div className="mt-6 grid gap-8 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
          <MetricChart
            points={p.series.points}
            start={p.series.start}
            stepMs={p.series.stepMs}
            unit={p.rule.unit}
            alertAt={p.incident.alertAt}
            threshold={p.rule.threshold}
            firesAt={p.incident.firesAt}
            title={`${p.rule.service} · ${p.rule.metric}`}
          />
          <dl className="divide-y divide-line self-start rounded-[5px] border border-line">
            <Row
              title="This incident"
              value={lead >= 1 ? `${lead} min earlier` : lead === 0 ? "Same minute" : `${-lead} min later`}
              detail={`Pages at ${fmtTime(p.incident.firesAt)}; the alert fired at ${fmtTime(p.incident.alertAt)} UTC. The rule was chosen on this incident.`}
            />
            <Row
              title="Fresh recurrences"
              value={`${rec.caughtEarly}/${rec.tested} caught early`}
              detail={`The same failure on ${rec.tested} other seeds of the twin, never seen while choosing${rec.medianLeadMinutes !== null ? `: median ${rec.medianLeadMinutes} min before their alert` : ""}.`}
            />
            <Row
              title="Normal traffic"
              value={`${p.healthy.falsePages} false page${p.healthy.falsePages === 1 ? "" : "s"}`}
              detail={`${p.healthy.hours} h of held-out normal windows. Picked from ${p.considered} rules that stayed quiet on ${p.calibration.windows} other normal windows.`}
            />
          </dl>
        </div>

        <p className="mt-5 max-w-[95ch] text-[12.5px] leading-relaxed text-ink-2">
          Searched the metrics on the diagnosed path ({p.scope.join(" → ")}): a wrong diagnosis watches the wrong service. A page must hold until the alert, not blip.
          {p.alternatives.length > 0 && ` Runners-up: ${p.alternatives.map((a) => `${a.text} (${a.leadMinutes} min)`).join("; ")}.`}
        </p>

        <details className="mt-4">
          <summary className={`${label} cursor-pointer hover:text-ink-2`}>Prometheus rule</summary>
          <div className="relative mt-2">
            <pre className="scroll-thin overflow-x-auto rounded-[5px] border border-line bg-surface-2 p-3 font-mono text-[12px] leading-relaxed text-ink">{prometheusRule(p, alertId)}</pre>
            <button
              type="button"
              className={`${btn("secondary", "sm")} absolute right-2 top-2`}
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(prometheusRule(p, alertId));
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                } catch {
                  /* clipboard unavailable */
                }
              }}
            >
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
        </details>
      </div>
    </Panel>
  );
}

function Row({ title, value, detail }: { title: string; value: string; detail: string }) {
  return (
    <div className="p-4">
      <dt className="text-[12.5px] font-medium text-ink">{title}</dt>
      <dd className="mt-1.5 font-mono text-[20px] tabular-nums text-ink">{value}</dd>
      <dd className="mt-1 text-[12px] leading-snug text-ink-2">{detail}</dd>
    </div>
  );
}
