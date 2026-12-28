"use client";

import type { RunState } from "@/lib/client/run-state";
import { RefChip, label } from "./ui";

/** Telemetry text that tried to instruct the agents and was withheld from them. */
export function GuardrailBanner({ hits, onRef }: { hits: RunState["injections"]; onRef: (r: string) => void }) {
  if (!hits.length) return null;
  const refs = [...new Set(hits.map((h) => h.ref).filter((r): r is string => Boolean(r)))];
  const patterns = [...new Set(hits.flatMap((h) => h.patterns))];
  return (
    <section className="fade-in mt-4 rounded-md border border-crit/30 bg-crit/[0.04]" aria-label="Prompt-injection guardrail">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-crit/20 px-5 py-2.5">
        <span className={`${label} text-crit`}>Guardrail · possible prompt injection</span>
        <span className="text-[12px] text-ink-2">
          {refs.length || hits.length} piece{(refs.length || hits.length) === 1 ? "" : "s"} of telemetry addressed AI agents and {(refs.length || hits.length) === 1 ? "was" : "were"} withheld from the models
        </span>
      </header>
      <div className="space-y-2 px-5 py-3">
        <p className="max-w-[100ch] text-[13px] leading-relaxed text-ink">
          Log lines and change notes can carry text written by users or attackers. These tried to tell an investigator what to conclude or do ({patterns.join(", ")}), so WarRoom replaced them with a warning before any agent saw them. The references stay visible, so the agents can cite them as evidence of tampering.
        </p>
        <div className="flex flex-wrap items-center gap-1.5">
          {refs.map((r) => (
            <RefChip key={r} refId={r} onOpen={onRef} />
          ))}
          <span className="font-mono text-[11px] text-ink-3">&ldquo;{hits[0].excerpt.slice(0, 110)}{hits[0].excerpt.length > 110 ? "…" : ""}&rdquo;</span>
        </div>
      </div>
    </section>
  );
}
