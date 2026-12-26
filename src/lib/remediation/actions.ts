import type { RemediationAction } from "../sim/types";
import { TelemetryStore } from "../telemetry/store";
import { ToolInputError } from "../tools/types";

/** Canonical form: change ids upper-cased (C-1234), service ids lower-cased. */
export function normalizeAction(action: RemediationAction): RemediationAction {
  const t = action.target.trim();
  return { type: action.type, target: action.type === "rollback_change" ? TelemetryStore.normalizeRef(t) : t.toLowerCase() };
}

/** Throws a ToolInputError explaining why the action cannot apply to this system. */
export function validateAction(store: TelemetryStore, raw: RemediationAction): RemediationAction {
  const action = normalizeAction(raw);
  if (action.type === "rollback_change") {
    if (!/^C-\d+$/.test(action.target)) throw new ToolInputError(`rollback_change needs a change id like C-1234, got "${raw.target}".`);
    if (!store.change(action.target)) throw new ToolInputError(`Change ${action.target} does not exist in the change log.`);
    return action;
  }
  const svc = store.services.get(action.target);
  if (!svc) throw new ToolInputError(`Unknown service "${raw.target}". Known services: ${[...store.services.keys()].join(", ")}`);
  if (action.type === "failover_dependency" && svc.kind !== "external") throw new ToolInputError(`failover_dependency only applies to external dependencies; ${svc.id} is a ${svc.kind}.`);
  if (action.type !== "failover_dependency" && svc.kind === "external") throw new ToolInputError(`${svc.id} is a third-party service; the only action available for it is failover_dependency.`);
  return action;
}

export function describeAction(store: TelemetryStore, action: RemediationAction): string {
  switch (action.type) {
    case "rollback_change": {
      const c = store.change(action.target);
      if (!c) return `Roll back ${action.target}`;
      const what = c.kind === "feature_flag" ? `flag ${c.details.flag ?? ""}`.trim() : c.kind === "secret_rotation" ? "secret rotation" : c.kind === "deploy" ? `deploy ${c.details.to_version ?? ""}`.trim() : c.kind;
      return `Roll back ${c.id} (${what} on ${c.service})`;
    }
    case "restart_service":
      return `Rolling restart of ${action.target}`;
    case "scale_service":
      return `Scale out ${action.target} (2× replicas, raise autoscaler ceiling)`;
    case "failover_dependency":
      return `Fail over ${action.target} to the standby provider`;
    case "rotate_credential":
      return `Issue a fresh certificate / credential for ${action.target}`;
  }
}

export const actionKey = (a: RemediationAction) => `${a.type}:${a.target}`;
