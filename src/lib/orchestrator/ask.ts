import { z } from "zod";
import { Budget, runAgent, type AgentContext } from "../agents/runtime";
import { contextBlock, RULES } from "../agents/prompts";
import type { LLMClient, LLMHooks } from "../llm/client";
import type { TelemetryBundle } from "../sim/types";
import { TelemetryStore } from "../telemetry/store";
import { dryRunRemediation } from "../tools/remediation-tools";
import { ALL_TOOLS, healthSnapshot } from "../tools/telemetry-tools";
import type { ToolOutput } from "../tools/types";
import type { RunEventBody } from "./events";
import { splitRefs } from "./verify";

/**
 * "Ask the war room": a follow-up question about a finished investigation,
 * answered by an agent with the same tools (and the twin, for what-if
 * questions). Its citations go through the same deterministic check.
 */
const Answer = z.object({
  answer: z.string().describe("3-6 sentences answering the question directly, citing evidence refs (L-…, M:…, T-…, C-…) inline in [brackets]. Never cite tool names."),
  evidence: z.array(z.string()).describe("Evidence refs the answer relies on, exactly as tools returned them."),
  confidence: z.number().min(0).max(1),
});

export interface AskResult {
  answer: string;
  confidence: number;
  verified: string[];
  unverified: string[];
  tools: Array<{ tool: string; summary: string }>;
  llmCalls: number;
}

export async function askWarRoom(args: { bundle: TelemetryBundle; question: string; context: string; llm: (hooks: LLMHooks, deadline: number) => LLMClient; signal: AbortSignal }): Promise<AskResult> {
  const store = new TelemetryStore(args.bundle);
  // The budget horizon must exceed the runtime's wrap-up reserve, or the agent is forced to answer
  // before using any tool; the model client's own deadline keeps the request inside ~55 s.
  const budget = new Budget(6, 12, Date.now() + 5 * 60_000);
  const clientDeadline = Date.now() + 55_000;
  const tools: AskResult["tools"] = [];
  let llmCalls = 0;
  const emit = (e: RunEventBody) => {
    if (e.type === "tool.result") tools.push({ tool: e.tool, summary: e.summary });
  };
  const llm = args.llm(
    {
      onCall: () => {
        llmCalls++;
        budget.llmCalls++;
      },
    },
    clientDeadline,
  );
  const ctx: AgentContext = { llm, store, emit, signal: args.signal, budget, cache: new Map<string, ToolOutput>() };
  const out = await runAgent(ctx, {
    agentId: "ask",
    model: "smart",
    system: `${RULES}\n\nROLE: War-room assistant. The investigation is finished; an engineer asks a follow-up question. Always verify with at least one tool call before answering, even if the summary seems to settle it: for "what if we did X?" questions run dry_run_remediation (the digital twin); for claims about the incident, query the logs, metrics, traces or changes. Answer from what the tools return. Be direct and concise, and say plainly when the evidence doesn't support something.`,
    prompt: `${contextBlock(store, healthSnapshot(store, store.bundle.alert.firedAt))}\n\nINVESTIGATION RESULT (from the team's verified report):\n${args.context}\n\nQUESTION: ${args.question}\n\nYou have at most 3 rounds of tool calls, then call submit_answer.`,
    tools: [...ALL_TOOLS, dryRunRemediation],
    final: { name: "submit_answer", description: "Submit the answer with its evidence refs.", schema: Answer },
    maxSteps: 4,
  });
  // Only evidence-shaped refs are checked; a tool name in brackets is not a claim about the telemetry.
  const cited = [...new Set([...out.evidence, ...TelemetryStore.extractRefs(out.answer)])].filter((r) => /^\s*(L-|M:|T-|C-)/i.test(r));
  const { verified, unverified } = splitRefs(store, cited);
  return { answer: out.answer, confidence: out.confidence, verified, unverified, tools, llmCalls };
}
