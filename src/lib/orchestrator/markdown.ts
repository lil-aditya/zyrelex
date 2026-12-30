import type { IncidentReport } from "../agents/schemas";
import type { AlertView, RemediationView, Verification } from "./events";

/** Deterministic postmortem rendering from the structured report. */
export function reportToMarkdown(report: IncidentReport, alert: AlertView, verification: Verification, generatedAt: number, remediation?: RemediationView): string {
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  const lines: string[] = [];
  lines.push(`# ${report.title}`);
  lines.push("");
  lines.push(`**Severity:** ${report.severity} · **Confidence:** ${pct(report.confidence)} · **Alert:** ${alert.id} "${alert.title}"`);
  lines.push(`**Impact window:** started ${report.impact.started_at} UTC, detected ${report.impact.detected_at} UTC`);
  lines.push("");
  lines.push("## Summary", "", report.summary, "");
  lines.push("## Root cause", "");
  lines.push(`- **Service:** \`${report.root_cause.service}\``);
  lines.push(`- **Category:** ${report.root_cause.category.replace(/_/g, " ")}`);
  if (report.root_cause.causal_change) lines.push(`- **Trigger:** \`${report.root_cause.causal_change}\``);
  lines.push("", report.root_cause.description, "");
  lines.push("**Causal chain**", "");
  report.root_cause.mechanism.forEach((m, i) => lines.push(`${i + 1}. ${m}`));
  lines.push("");
  lines.push("## Impact", "", report.impact.user_impact, "", `Affected services: ${report.impact.affected_services.map((s) => `\`${s}\``).join(", ")}`, "");
  lines.push("## Timeline (UTC)", "");
  for (const t of report.timeline) lines.push(`- **${t.time}** — ${t.event}${t.evidence.length ? ` _(${t.evidence.join(", ")})_` : ""}`);
  lines.push("");
  lines.push("## Evidence", "", "| Ref | Why it matters |", "| --- | --- |");
  for (const e of report.evidence) lines.push(`| \`${e.ref}\` | ${e.why_it_matters.replace(/\|/g, "\\|")} |`);
  lines.push("");
  if (report.ruled_out.length) {
    lines.push("## Ruled out", "");
    for (const r of report.ruled_out) lines.push(`- ${r.hypothesis} — ${r.reason}`);
    lines.push("");
  }
  lines.push("## Remediation", "", "**Immediate**", "");
  report.remediation.immediate.forEach((r) => lines.push(`- [ ] ${r}`));
  lines.push("", "**Follow-up**", "");
  report.remediation.follow_up.forEach((r) => lines.push(`- [ ] ${r}`));
  lines.push("");
  if (remediation) {
    const rec = remediation.results[remediation.recommended];
    lines.push(remediation.twin ? "## Remediation plan (tested in the digital twin)" : "## Remediation plan (not tested: no digital twin for this telemetry)", "");
    lines.push(remediation.plan.summary, "");
    lines.push("| Action | Outcome | Policy | Detail |", "| --- | --- | --- | --- |");
    remediation.results.forEach((r, i) =>
      lines.push(`| ${i === remediation.recommended ? "**" : ""}${r.label}${i === remediation.recommended ? "** (recommended)" : ""} | ${r.outcome.replace("_", " ")} | ${r.policy.decision}: ${r.policy.approver} | ${r.detail.replace(/\|/g, "\\|")} |`),
    );
    lines.push("");
    if (rec) lines.push(`**Rollback plan:** ${remediation.plan.rollback_plan}`, "", `**Watch after applying:** ${remediation.plan.watch.join(", ") || "the alert metric"}`, "");
    if (remediation.best !== remediation.recommended) lines.push(`> The twin found a better-verified option: ${remediation.results[remediation.best]?.label}.`, "");
    if (remediation.search) lines.push(`> Twin search: code dry-ran ${remediation.search.tested} more actions around the diagnosis and added ${remediation.search.added}.`, "");
    if (remediation.overridden) lines.push("> The Responder's pick did worse in the twin, so the twin's best verified option is recommended.", "");
  }
  const pv = remediation?.prevention;
  if (pv) {
    lines.push("## Prevention (backtested in the digital twin)", "");
    const lead = pv.incident.leadMinutes;
    lines.push(
      pv.verdict === "none"
        ? `No metric on the diagnosed path moved before the existing alert. Best rule found: \`${pv.rule.text}\`. Prevention here has to come from the change side (a check before the change ships).`
        : `- [ ] Add alert: \`${pv.rule.text}\` (would have paged ${lead} min before the existing alert in this incident${pv.verdict === "sooner" ? "; no real early warning, a tighter page on the right service" : ""})`,
      "",
      `Held out: caught ${pv.recurrences.caughtEarly} of ${pv.recurrences.tested} fresh recurrences of the same failure before their alert${pv.recurrences.medianLeadMinutes !== null ? ` (median ${pv.recurrences.medianLeadMinutes} min)` : ""}; ${pv.healthy.falsePages} false pages in ${pv.healthy.hours} h of normal traffic. Chosen from ${pv.considered} rules that stayed quiet on ${pv.calibration.windows} other normal windows. Written and tested by code, no model call.`,
      "",
    );
  }
  lines.push("## Verification (automated)", "");
  lines.push(`- Citations: ${verification.validRefs}/${verification.citedRefs} refs resolve in telemetry${verification.invalidRefs.length ? ` (unresolvable: ${verification.invalidRefs.join(", ")})` : ""}`);
  lines.push(`- Groundedness: ${pct(verification.groundedness)} of timeline/evidence claims cite valid evidence`);
  lines.push(`- Causality check: ${verification.causality.status} — ${verification.causality.detail}`);
  if (verification.counterfactual) lines.push(`- Counterfactual check (digital twin): ${verification.counterfactual.status} — ${verification.counterfactual.detail}`);
  if (remediation?.coherence) lines.push(`- Fix coherence (digital twin): ${remediation.coherence.status} — ${remediation.coherence.detail}`);
  lines.push("");
  lines.push(`_Generated by WarRoom multi-agent investigation at ${new Date(generatedAt).toISOString()}. Draft for human review._`);
  return lines.join("\n");
}
