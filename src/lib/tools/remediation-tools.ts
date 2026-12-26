import { z } from "zod";
import { dryRun, dryRunForModel } from "../remediation/twin";
import { ACTION_TYPES } from "../sim/types";
import { defineTool } from "./types";

export const dryRunRemediation = defineTool({
  name: "dry_run_remediation",
  description:
    "Test a remediation action in the digital twin: the incident is re-simulated from the same seed with the action applied 5 minutes after the alert, and the outcome is measured on the alert metric (resolved / temporary / mitigated / no_effect / worse). Also returns the policy decision (auto / approve / escalate / deny) and blast radius. Nothing is executed on a real system.",
  schema: z.object({
    type: z.enum(ACTION_TYPES).describe("rollback_change | restart_service | scale_service | failover_dependency | rotate_credential"),
    target: z.string().describe("Change id (C-…) for rollback_change; otherwise a service id."),
  }),
  run(args, store) {
    const r = dryRun(store, args, { strict: true });
    return {
      content: dryRunForModel(r),
      refs: [...(r.action.type === "rollback_change" ? [r.action.target] : []), ...(r.sli ? [r.sli.ref] : [])],
      summary: `${r.label}: ${r.outcome.replace("_", " ")} · policy ${r.policy.decision}`,
      services: r.action.type === "rollback_change" ? [] : [r.action.target],
    };
  },
});
