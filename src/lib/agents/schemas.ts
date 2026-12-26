import { z } from "zod";
import { ACTION_TYPES, ROOT_CAUSE_CATEGORIES } from "../sim/types";

/**
 * Structured outputs for every agent. Agents return these by calling a
 * "submit_*" function; arguments are validated with zod and, on failure, the
 * validation error is fed back to the model for a repair attempt.
 */

export const Category = z.enum(ROOT_CAUSE_CATEGORIES);
export const SPECIALISTS = ["logs", "metrics", "traces", "changes"] as const;
export const SpecialistRole = z.enum(SPECIALISTS);
export type SpecialistRole = z.infer<typeof SpecialistRole>;

const refs = (what = "Evidence refs exactly as returned by tools (L-…, M:service/metric, T-…, C-…).") => z.array(z.string()).describe(what);

// ---- Commander: triage --------------------------------------------------------

export const TriagePlan = z.object({
  situation: z.string().describe("2-3 sentence read of the alert and the health snapshot."),
  hypotheses: z
    .array(
      z.object({
        id: z.string().describe("H1, H2, …"),
        statement: z.string(),
        suspected_service: z.string(),
        category: Category,
        rationale: z.string(),
      }),
    )
    .min(2)
    .max(4),
  assignments: z
    .array(
      z.object({
        agent: SpecialistRole,
        objective: z.string().describe("Concrete question this specialist must answer."),
        focus_services: z.array(z.string()),
      }),
    )
    .min(2)
    .max(4),
});
export type TriagePlan = z.infer<typeof TriagePlan>;

// ---- Specialists ---------------------------------------------------------------

export const Finding = z.object({
  claim: z.string().describe("One factual, checkable observation (what, where, when)."),
  evidence: refs(),
  service: z.string().optional(),
  time: z.string().optional().describe("HH:MM when it started, if relevant"),
  significance: z.enum(["high", "medium", "low"]),
});
export type Finding = z.infer<typeof Finding>;

export const FindingsReport = z.object({
  summary: z.string().describe("2-3 sentences: what you found and what it implies."),
  findings: z.array(Finding).max(8),
  hypothesis_assessments: z
    .array(
      z.object({
        hypothesis_id: z.string(),
        stance: z.enum(["supports", "contradicts", "inconclusive"]),
        reason: z.string(),
      }),
    )
    .optional(),
  new_hypothesis: z
    .object({ statement: z.string(), suspected_service: z.string(), category: Category })
    .optional()
    .describe("Only if the evidence points somewhere none of the hypotheses cover."),
});
export type FindingsReport = z.infer<typeof FindingsReport>;

// ---- Commander: synthesis ---------------------------------------------------------

export const Hypothesis = z.object({
  id: z.string(),
  statement: z.string(),
  root_cause_service: z.string(),
  category: Category,
  causal_change: z.string().optional().describe("C-… ref of the change that triggered it; omit if none."),
  confidence: z.number().min(0).max(1),
  status: z.enum(["leading", "plausible", "refuted"]),
  supporting_evidence: refs(),
  contradicting_evidence: refs(),
});
export type Hypothesis = z.infer<typeof Hypothesis>;

export const HypothesisBoard = z.object({
  assessment: z.string().describe("Short reasoning: how the evidence fits together, causal chain."),
  hypotheses: z.array(Hypothesis).min(1).max(5),
  leading_id: z.string(),
  open_questions: z.array(z.string()).max(4),
});
export type HypothesisBoard = z.infer<typeof HypothesisBoard>;

// ---- Skeptic --------------------------------------------------------------------------

export const SkepticVerdict = z.object({
  verdict: z.enum(["confirmed", "weakened", "refuted"]),
  reasoning: z.string(),
  checks: z
    .array(
      z.object({
        question: z.string(),
        result: z.string(),
        evidence: refs(),
        outcome: z.enum(["passed", "failed", "inconclusive"]),
      }),
    )
    .min(1)
    .max(6),
  alternative: z
    .object({ statement: z.string(), root_cause_service: z.string(), category: Category })
    .optional()
    .describe("Required when verdict is refuted."),
});
export type SkepticVerdict = z.infer<typeof SkepticVerdict>;

export const FollowUpPlan = z.object({
  rationale: z.string(),
  assignments: z
    .array(z.object({ agent: SpecialistRole, objective: z.string(), focus_services: z.array(z.string()) }))
    .min(1)
    .max(3),
});
export type FollowUpPlan = z.infer<typeof FollowUpPlan>;

// ---- Scribe ------------------------------------------------------------------------------

export const IncidentReport = z.object({
  title: z.string(),
  severity: z.enum(["SEV1", "SEV2", "SEV3"]),
  summary: z.string().describe("Executive summary, 2-4 sentences."),
  root_cause: z.object({
    service: z.string(),
    category: Category,
    causal_change: z.string().optional().describe("C-… ref, omit if no change caused it"),
    description: z.string(),
    mechanism: z.array(z.string()).describe("Causal chain, step by step from trigger to customer impact."),
  }),
  confidence: z.number().min(0).max(1),
  impact: z.object({
    user_impact: z.string(),
    affected_services: z.array(z.string()),
    started_at: z.string().describe("HH:MM UTC"),
    detected_at: z.string().describe("HH:MM UTC"),
  }),
  timeline: z.array(z.object({ time: z.string(), event: z.string(), evidence: refs() })).max(12),
  evidence: z.array(z.object({ ref: z.string(), why_it_matters: z.string() })).max(10),
  ruled_out: z.array(z.object({ hypothesis: z.string(), reason: z.string() })).max(5),
  remediation: z.object({
    immediate: z.array(z.string()).describe("Mitigations to apply now."),
    follow_up: z.array(z.string()).describe("Durable fixes / action items."),
  }),
});
export type IncidentReport = z.infer<typeof IncidentReport>;

// ---- Responder -------------------------------------------------------------------------

export const RemediationPlan = z.object({
  summary: z.string().describe("1-2 sentences: what to do now and why."),
  candidates: z
    .array(
      z.object({
        type: z.enum(ACTION_TYPES),
        target: z.string().describe("C-… change id for rollback_change; otherwise a service id."),
        rationale: z.string().describe("Why this action addresses the diagnosed mechanism."),
        expected_effect: z.string(),
        risk: z.enum(["low", "medium", "high"]),
      }),
    )
    .min(1)
    .max(4),
  recommended: z.number().int().min(1).describe("1-based index into candidates of the action to take first."),
  rollback_plan: z.string().describe("How to undo the recommended action if it misbehaves."),
  watch: z.array(z.string()).max(4).describe("Metric refs (M:service/metric) to watch after applying it."),
});
export type RemediationPlan = z.infer<typeof RemediationPlan>;