import type { AgentRole } from "@/lib/orchestrator/events";
import { ROLE_META, RoleMark, cx, label } from "./ui";

const STAGES: Array<{ title: string; who: AgentRole[] | "code"; text: string }> = [
  { title: "First responder", who: ["investigator"], text: "One agent works the incident with all seven tools and writes the report. Similar past incidents are offered as hypotheses." },
  { title: "Escalation gate", who: "code", text: "Citations resolve, claims are grounded, the trigger precedes the first anomaly, undoing it fixes it in the twin, confidence ≥ 70%, no injection seen. Pass: straight to remediation." },
  { title: "Triage", who: ["commander"], text: "On escalation: the first responder's answer becomes one hypothesis among several, and each specialist gets a concrete objective." },
  { title: "Investigate", who: ["logs", "metrics", "traces", "changes"], text: "Four specialists in parallel, each a tool-calling loop with scoped tools and a step budget. Identical tool calls are answered once from a shared cache." },
  { title: "Synthesize", who: ["commander"], text: "Findings, with their citations already checked, are ranked into a hypothesis board with confidence." },
  { title: "Challenge", who: ["skeptic"], text: "Tests the leading theory: did the change come first, does the diff explain the mechanism, is there a better alternative. Objections reopen the investigation." },
  { title: "Report & fix", who: ["scribe", "responder"], text: "In parallel: the postmortem is written while the Responder proposes fixes and tries each one in a digital twin of the incident." },
  { title: "Close the loop", who: "code", text: "Every fix is re-measured in the twin; if none works, code tries the other actions around the diagnosis, and a fix that only works elsewhere escalates the fast path. Then code writes the alert that would have paged earlier and backtests it. A human signs off." },
];

const GUARDRAILS = [
  ["Structured outputs", "Every agent finishes by calling a submit function. Arguments are validated with zod and schema errors are sent back for repair."],
  ["Citations are checked", "Each reference (L-, M:, T-, C-) is resolved against the telemetry. One that doesn't exist is struck through in the report, never trusted."],
  ["Causality is computed", "The first sustained anomaly comes from median/MAD statistics, not from the model, so a cause that follows its effect is caught."],
  ["Fixes are tested, not trusted", "The twin re-simulates the incident from the same seed with the action applied, and code classifies the result: resolves, temporary, partial, no effect or worse. A right diagnosis should be fixable where it points, so a fix that only works elsewhere overrules the report."],
  ["Policy as code", "Deterministic rules decide whether an action needs no approval, one approval or an escalation (re-enabling a revoked secret goes to security), or is denied."],
  ["Incident memory", "Verified incidents are remembered by telemetry fingerprint. Precedents reach the agents as hypotheses to test, never as citable evidence. On-call can confirm or reject a diagnosis; rejected ones are never recalled."],
  ["Telemetry is untrusted", "Text in logs or change notes that addresses AI agents or dictates a conclusion is withheld before any model sees it and flagged. Zero false positives on 120k lines of ordinary telemetry."],
  ["Runs survive time limits", "Each request runs one time slice, then hands the browser a compressed, signed checkpoint of the whole investigation; the run resumes in a fresh invocation. No shared storage needed."],
  ["A human signs off", "Nothing is executed for real. Approving a fix runs it in the twin with the sign-off policy requires, and the service map shows the platform afterwards."],
  ["Action items are backtested", "The alert a postmortem asks for is written by code on the diagnosed path, then tested on fresh recurrences and on normal traffic it never saw. Across 32 eval diagnoses: 0 false pages in 1,152 h."],
  ["Resilient by design", "Per-model rate limits, retries that honour Retry-After, quota-aware failover and a circuit breaker. Hard caps on calls and time; a failed agent is replaced by code: a default plan, a report from the board, fixes from the leading hypothesis."],
  ["Graded against ground truth", "Every scenario knows its real cause, so accuracy, evidence recall and fix success are measured by `npm run eval`, not judged by another model."],
] as const;

export function HowItWorks() {
  return (
    <section id="method" className="scroll-mt-20 pt-24">
      <div className="grid gap-4 lg:grid-cols-12">
        <h2 className="font-serif text-[32px] font-[420] leading-[1.1] tracking-[-0.015em] text-ink lg:col-span-5">How an investigation runs</h2>
        <p className="max-w-[58ch] text-[14.5px] leading-relaxed text-ink-2 lg:col-span-7 lg:pt-1.5">
          An explicit state machine rather than a chat loop, and adaptive: a single first responder handles what it can prove, and the full team of eight is called in by code, not by the model&rsquo;s own judgement, when the proof fails. Eight tools (seven read-only queries over the telemetry, one dry run in the twin) and fixed budgets. Every step
          streams to the browser as a typed event, so a run can be watched live, stored and replayed exactly, and the whole run state can be checkpointed between steps.
        </p>
      </div>

      <ol className="mt-10 grid gap-px overflow-hidden rounded-md border border-line bg-line sm:grid-cols-2 lg:grid-cols-4">
        {STAGES.map((s, i) => (
          <li key={s.title} className={cx("flex flex-col bg-surface-1 p-4", s.who === "code" && "bg-surface-2/70")}>
            <div className="flex items-center justify-between">
              <span className="font-mono text-[11px] tabular-nums text-ink-3">{String(i + 1).padStart(2, "0")}</span>
              {i < STAGES.length - 1 && (
                <span className="hidden font-mono text-[11px] text-ink-3 lg:inline" aria-hidden>
                  →
                </span>
              )}
            </div>
            <h3 className="mt-3 text-[14px] font-semibold text-ink">{s.title}</h3>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1">
              {s.who === "code" ? (
                <span className="font-mono text-[11px] text-ink-2">no model</span>
              ) : (
                s.who.map((r) => (
                  <span key={r} className="inline-flex items-center gap-1.5 text-[11.5px] text-ink-2">
                    <RoleMark role={r} /> {ROLE_META[r].label.replace(" analyst", "")}
                  </span>
                ))
              )}
            </div>
            <p className="mt-3 text-[12.5px] leading-relaxed text-ink-2">{s.text}</p>
          </li>
        ))}
      </ol>

      <h3 className={cx(label, "mt-14")}>Guardrails</h3>
      <dl className="mt-4 grid gap-x-12 sm:grid-cols-2 lg:grid-cols-3">
        {GUARDRAILS.map(([t, d]) => (
          <div key={t} className="border-t border-line py-5">
            <dt className="text-[14px] font-semibold text-ink">{t}</dt>
            <dd className="mt-1.5 text-[13px] leading-relaxed text-ink-2">{d.split("`").map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part))}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
