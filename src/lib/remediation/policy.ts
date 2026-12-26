import type { RemediationAction } from "../sim/types";
import type { TelemetryStore } from "../telemetry/store";

/**
 * Policy-as-code for remediation. Deterministic rules decide how much human
 * sign-off an action needs before anyone may run it. WarRoom itself never
 * executes actions; this is what the approval request would say.
 */

export type PolicyDecision = "auto" | "approve" | "escalate" | "deny";

export interface PolicyResult {
  decision: PolicyDecision;
  /** Who has to sign off. */
  approver: string;
  reasons: string[];
  /** Services that (transitively) depend on the target, including itself. */
  blastRadius: string[];
}

export const DECISION_RANK: Record<PolicyDecision, number> = { auto: 0, approve: 1, escalate: 2, deny: 3 };

/** Target plus every service that depends on it, directly or transitively. */
export function blastRadius(store: TelemetryStore, service: string): string[] {
  const dependents = new Map<string, string[]>();
  for (const s of store.services.values()) for (const d of s.dependsOn) dependents.set(d, [...(dependents.get(d) ?? []), s.id]);
  const seen = new Set<string>([service]);
  const queue = [service];
  while (queue.length) {
    for (const up of dependents.get(queue.shift()!) ?? []) {
      if (seen.has(up)) continue;
      seen.add(up);
      queue.push(up);
    }
  }
  return [...seen];
}

export function evaluatePolicy(store: TelemetryStore, action: RemediationAction): PolicyResult {
  if (action.type === "rollback_change") {
    const c = store.change(action.target);
    if (!c) return { decision: "deny", approver: "nobody", reasons: [`${action.target} is not in the change log`], blastRadius: [] };
    const radius = blastRadius(store, c.service);
    const labels = (c.details.labels ?? "").split(/[,\s]+/).filter(Boolean);
    if (c.kind === "secret_rotation")
      return { decision: "escalate", approver: "security on-call", reasons: ["Re-enables a credential that was deliberately revoked", "Requires a follow-up rotation"], blastRadius: radius };
    if (c.kind === "infra") return { decision: "escalate", approver: "platform team", reasons: ["Infrastructure rollbacks change shared capacity"], blastRadius: radius };
    if (labels.includes("revenue"))
      return { decision: "escalate", approver: `business owner (${c.details.owner ?? "change owner"})`, reasons: [`Change is labelled "revenue": reverting it has direct business impact`], blastRadius: radius };
    return {
      decision: "approve",
      approver: "on-call engineer",
      reasons: [`Reverts a ${c.kind.replace("_", " ")} to the last known-good state`, "Fully reversible"],
      blastRadius: radius,
    };
  }

  const svc = store.services.get(action.target);
  if (!svc) return { decision: "deny", approver: "nobody", reasons: [`Unknown service ${action.target}`], blastRadius: [] };
  const radius = blastRadius(store, svc.id);
  const stateful = svc.kind === "database" || svc.kind === "cache" || svc.kind === "queue";

  switch (action.type) {
    case "restart_service":
      if (svc.kind === "external") return { decision: "deny", approver: "nobody", reasons: ["Third-party service: not ours to restart"], blastRadius: radius };
      if (stateful) return { decision: "escalate", approver: `${svc.team} team`, reasons: ["Stateful component: a restart drops connections or cached data"], blastRadius: radius };
      return { decision: "auto", approver: "none (runbook-safe)", reasons: ["Stateless service; a rolling restart keeps capacity"], blastRadius: radius };
    case "scale_service":
      if (svc.kind === "external") return { decision: "deny", approver: "nobody", reasons: ["Cannot scale a third-party service"], blastRadius: radius };
      if (stateful) return { decision: "escalate", approver: `${svc.team} team`, reasons: ["Scaling a data store needs a change ticket"], blastRadius: radius };
      return { decision: "auto", approver: "none (within autoscaling limits)", reasons: ["Doubling replicas stays inside the cost guardrail"], blastRadius: radius };
    case "failover_dependency":
      if (svc.kind !== "external") return { decision: "deny", approver: "nobody", reasons: ["Failover only applies to external dependencies"], blastRadius: radius };
      return { decision: "approve", approver: "on-call engineer", reasons: ["Moves traffic to the standby provider", "Needs reconciliation of in-flight transactions"], blastRadius: radius };
    case "rotate_credential":
      if (svc.kind === "external") return { decision: "deny", approver: "nobody", reasons: ["Third-party credentials are rotated by the vendor"], blastRadius: radius };
      return { decision: "approve", approver: "on-call engineer (security notified)", reasons: ["Issues a new credential and rolls it out to the service"], blastRadius: radius };
    default:
      return { decision: "deny", approver: "nobody", reasons: ["Unsupported action"], blastRadius: radius };
  }
}
