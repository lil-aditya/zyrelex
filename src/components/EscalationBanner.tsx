"use client";

import type { RunState } from "@/lib/client/run-state";
import { RoleMark, cx, label } from "./ui";

/** Adaptive strategy: did the first responder's report pass the deterministic gate? */
export function EscalationBanner({ escalation }: { escalation?: RunState["escalation"] }) {
  if (!escalation) return null;
  const up = escalation.escalate;
  return (
    <section className={cx("fade-in mt-4 rounded-md border px-5 py-3", up ? "border-warn/30 bg-warn/[0.05]" : "border-good/30 bg-good/[0.04]")} aria-label="Escalation decision">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <RoleMark role="investigator" />
        <span className={cx(label, up ? "text-warn" : "text-good")}>{up ? "Escalated to the full team" : "Fast path"}</span>
        <span className="text-[13px] text-ink">
          {up
            ? "The first responder's report failed a check, so the commander, four specialists and the skeptic were called in."
            : "The first responder's report passed every check (citations, groundedness, causality, undo-test, confidence), so it went straight to remediation."}
        </span>
      </div>
      {up && escalation.reasons.length > 0 && (
        <ul className="mt-1.5 space-y-0.5 pl-5 text-[12.5px] text-ink-2">
          {escalation.reasons.map((r) => (
            <li key={r} className="list-disc">
              {r}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
