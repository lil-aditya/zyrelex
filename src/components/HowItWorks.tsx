import { ArrowRight, ShieldCheck } from "lucide-react";
import { ROLE_META } from "./ui";

const STAGES = [
  { role: "commander", title: "Triage", text: "Reads the alert + dashboard snapshot, proposes competing hypotheses, dispatches specialists with concrete objectives." },
  { role: "metrics", title: "Investigate", text: "Logs, metrics, traces and change specialists run in parallel — each a tool-calling loop with a scoped toolset and step budget." },
  { role: "commander", title: "Synthesize", text: "Findings (with machine-verified citations) are ranked into a hypothesis board with calibrated confidence." },
  { role: "skeptic", title: "Challenge", text: "A red-team agent tries to falsify the leading theory: temporal precedence, mechanism, alternatives. Objections trigger a follow-up round." },
  { role: "scribe", title: "Report", text: "Writes the postmortem; deterministic checks then verify every citation and that the cause precedes the effect." },
] as const;

const GUARDRAILS = [
  ["Structured outputs", "Every agent returns zod-validated JSON via forced function calls, with automatic repair on schema errors."],
  ["Citation verification", "Every evidence ref (L-, M:, T-, C-) is resolved against the telemetry store; fabricated refs are flagged, never silently trusted."],
  ["Causality check", "A claimed triggering change must precede the first sustained anomaly — computed with robust statistics, not by the model."],
  ["Resilient LLM layer", "Per-model rate limiting, retries honouring Retry-After, quota-aware failover across models/providers, circuit breaker."],
  ["Budgets & degradation", "Caps on LLM calls, tool calls and wall-clock; failed agents are skipped, a failed scribe yields a deterministic report."],
  ["Eval harness", "Scenarios carry ground truth, so root-cause accuracy and evidence recall can be benchmarked (npm run eval)."],
] as const;

export function HowItWorks() {
  return (
    <section className="space-y-5">
      <div>
        <h2 className="text-lg font-semibold text-ink">How it works</h2>
        <p className="text-sm text-ink-2">An explicit state machine orchestrates seven agents over seven read-only investigation tools.</p>
      </div>
      <ol className="grid gap-2 lg:grid-cols-5">
        {STAGES.map((s, i) => {
          const m = ROLE_META[s.role];
          const Icon = m.icon;
          return (
            <li key={s.title} className="relative rounded-xl border border-line bg-surface-1 p-3">
              <div className="mb-1.5 flex items-center gap-2">
                <span className="flex h-6 w-6 items-center justify-center rounded-md" style={{ background: `${m.color}22`, color: m.color }}>
                  <Icon className="h-3.5 w-3.5" aria-hidden />
                </span>
                <span className="text-sm font-semibold text-ink">
                  {i + 1}. {s.title}
                </span>
              </div>
              <p className="text-[12.5px] leading-snug text-ink-2">{s.text}</p>
              {i < STAGES.length - 1 && <ArrowRight className="absolute -right-2.5 top-1/2 z-10 hidden h-4 w-4 -translate-y-1/2 text-ink-3 lg:block" aria-hidden />}
            </li>
          );
        })}
      </ol>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {GUARDRAILS.map(([t, d]) => (
          <div key={t} className="rounded-xl border border-line bg-surface-1 p-3">
            <div className="mb-1 flex items-center gap-1.5 text-sm font-medium text-ink">
              <ShieldCheck className="h-4 w-4 text-good" aria-hidden /> {t}
            </div>
            <p className="text-[12.5px] leading-snug text-ink-2">{d}</p>
          </div>
        ))}
      </div>
    </section>
  );
}
