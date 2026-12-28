import type { z } from "zod";
import type { LLMClient } from "../llm/client";
import { cleanArgs, formatZodError, zodToToolSpec } from "../llm/schema";
import type { ChatMessage, ModelRole } from "../llm/types";
import type { RunEventBody } from "../orchestrator/events";
import type { TelemetryStore } from "../telemetry/store";
import { quarantine } from "../guardrails/injection";
import { ToolInputError, type ToolDef, type ToolOutput } from "../tools/types";

export type Emit = (event: RunEventBody) => void;

/** Shared run budget: caps cost and keeps the run inside the platform timeout. */
export class Budget {
  llmCalls = 0;
  toolCalls = 0;
  constructor(
    readonly maxLlmCalls: number,
    readonly maxToolCalls: number,
    readonly deadline: number,
  ) {}

  get msLeft() {
    return this.deadline - Date.now();
  }
  /** Agents should stop exploring and submit what they have. */
  shouldWrapUp(reserveMs = 70_000, reserveCalls = 4) {
    return this.msLeft < reserveMs || this.llmCalls >= this.maxLlmCalls - reserveCalls;
  }
  get llmExhausted() {
    return this.llmCalls >= this.maxLlmCalls || this.msLeft < 20_000;
  }
  get toolsExhausted() {
    return this.toolCalls >= this.maxToolCalls;
  }
}

export interface AgentContext {
  llm: LLMClient;
  store: TelemetryStore;
  emit: Emit;
  signal: AbortSignal;
  budget: Budget;
  /** Run-wide cache of tool results, shared by every agent. */
  cache?: Map<string, ToolOutput>;
  onCacheHit?: () => void;
  /** Present when the run executes in time slices (see orchestrator checkpoints). */
  slice?: SliceControl;
}

/**
 * Time-slice control. Agents stop *starting* model calls once `shouldYield()`
 * says so, and `signal` aborts calls still in flight when the slice's hard
 * deadline passes; either way the agent returns a snapshot to resume from.
 */
export interface SliceControl {
  shouldYield(): boolean;
  signal: AbortSignal;
  /** Called after each completed model call (progress guarantee per slice). */
  onCall(): void;
}

/** Everything needed to continue an agent where it stopped: plain JSON. */
export interface AgentSnapshot {
  messages: ChatMessage[];
  step: number;
  repairs: number;
  nudges: number;
}

export type AgentRun<T> = { done: true; output: T } | { done: false; snapshot: AgentSnapshot };

/** JSON with sorted keys, so argument order doesn't defeat the cache. */
function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v as Record<string, unknown>)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(v) ?? "null";
}

export interface FinalSpec<S extends z.ZodType> {
  name: string;
  description: string;
  schema: S;
}

export interface AgentOptions<S extends z.ZodType> {
  agentId: string;
  model: ModelRole;
  system: string;
  prompt: string;
  tools: ToolDef[];
  final: FinalSpec<S>;
  maxSteps: number;
  temperature?: number;
}

export class AgentError extends Error {}

/**
 * ReAct-style tool loop. The agent may call investigation tools for up to
 * `maxSteps` turns; on the last turn (or when the budget says wrap up) only
 * the submit function is offered and the call is forced. Output arguments
 * are zod-validated, with up to two repair rounds.
 */
export async function runAgent<S extends z.ZodType>(ctx: AgentContext, opts: AgentOptions<S>): Promise<z.infer<S>> {
  const r = await runAgentResumable(ctx, opts);
  if (!r.done) throw new AgentError(`${opts.agentId} was suspended outside a sliced run`);
  return r.output;
}

/**
 * The same loop, resumable: between steps (and when a slice's hard deadline
 * aborts an in-flight call) it returns a snapshot instead of an output. The
 * snapshot is the conversation so far, so resuming replays nothing and loses
 * at most the one call that was cut off.
 */
export async function runAgentResumable<S extends z.ZodType>(ctx: AgentContext, opts: AgentOptions<S>, from?: AgentSnapshot): Promise<AgentRun<z.infer<S>>> {
  const toolSpecs = opts.tools.map((t) => zodToToolSpec(t.name, t.description, t.schema));
  const finalSpec = zodToToolSpec(opts.final.name, opts.final.description, opts.final.schema);
  const messages: ChatMessage[] = from ? [...from.messages] : [{ role: "user", text: opts.prompt }];
  let repairs = from?.repairs ?? 0;
  let nudges = from?.nudges ?? 0;
  const suspend = (step: number): AgentRun<z.infer<S>> => ({ done: false, snapshot: { messages, step, repairs, nudges } });

  for (let step = from?.step ?? 1; step <= opts.maxSteps + 4; step++) {
    if (ctx.slice?.shouldYield()) return suspend(step);
    if (ctx.budget.llmExhausted && step > 1) throw new AgentError("LLM budget exhausted before the agent submitted");
    const force = step >= opts.maxSteps || ctx.budget.shouldWrapUp() || opts.tools.length === 0;
    let res;
    try {
      res = await ctx.llm.generate(
        opts.model,
        {
          system: opts.system,
          messages,
          tools: force ? [finalSpec] : [...toolSpecs, finalSpec],
          toolChoice: force ? { name: opts.final.name } : "auto",
          temperature: opts.temperature ?? 0.2,
          signal: ctx.slice ? AbortSignal.any([ctx.signal, ctx.slice.signal]) : ctx.signal,
        },
        opts.agentId,
      );
    } catch (e) {
      // The slice ran out mid-call (not a user cancel): resume this step later.
      if (ctx.slice?.signal.aborted && !ctx.signal.aborted) return suspend(step);
      throw e;
    }
    ctx.slice?.onCall();
    if (res.text) ctx.emit({ type: "agent.thought", agentId: opts.agentId, text: res.text.slice(0, 900) });
    messages.push({ role: "assistant", ...(res.text ? { text: res.text } : {}), toolCalls: res.toolCalls, ...(res.raw ? { raw: res.raw } : {}) });

    if (res.toolCalls.length === 0) {
      if (++nudges > 2) throw new AgentError(`${opts.agentId} kept answering in prose instead of calling ${opts.final.name}`);
      messages.push({
        role: "user",
        text: force
          ? `Call ${opts.final.name} now with your structured result.`
          : `Continue using the tools, or call ${opts.final.name} when you have enough evidence.`,
      });
      continue;
    }

    const results: Array<{ callId: string; name: string; content: Record<string, unknown> }> = [];
    let output: z.infer<S> | undefined;

    for (const call of res.toolCalls) {
      if (call.name === opts.final.name) {
        const parsed = opts.final.schema.safeParse(cleanArgs(call.args, false));
        if (parsed.success) {
          output = parsed.data;
          results.push({ callId: call.id, name: call.name, content: { status: "accepted" } });
        } else {
          repairs++;
          if (repairs > 2) throw new AgentError(`${opts.agentId} produced invalid ${opts.final.name} output: ${formatZodError(parsed.error)}`);
          results.push({ callId: call.id, name: call.name, content: { error: `Invalid arguments — fix and call ${opts.final.name} again: ${formatZodError(parsed.error)}` } });
        }
        continue;
      }

      const tool = opts.tools.find((t) => t.name === call.name);
      const started = Date.now();
      ctx.emit({ type: "tool.call", agentId: opts.agentId, callId: call.id, tool: call.name, args: call.args });
      let content: Record<string, unknown>;
      let summary: string;
      let refs: string[] = [];
      let services: string[] = [];
      let ok = true;
      let cached = false;
      if (!tool) {
        ok = false;
        content = { error: `Unknown tool ${call.name}. Available: ${opts.tools.map((t) => t.name).join(", ")}` };
        summary = `unknown tool ${call.name}`;
      } else {
        try {
          const args = tool.schema.safeParse(cleanArgs(call.args));
          if (!args.success) throw new ToolInputError(`Invalid arguments: ${formatZodError(args.error)}`);
          // Tools are pure functions of the telemetry, so identical calls (often
          // from different agents) are answered once per run.
          const key = `${tool.name}:${stableJson(args.data)}`;
          let out = ctx.cache?.get(key);
          if (out) {
            cached = true;
            ctx.onCacheHit?.();
          } else if (ctx.budget.toolsExhausted) {
            throw new ToolInputError(`Tool budget exhausted. Call ${opts.final.name} now.`);
          } else {
            ctx.budget.toolCalls++;
            out = tool.run(args.data, ctx.store);
            // Telemetry is untrusted: text addressed to AI agents is withheld before any model sees it.
            const q = quarantine(out.content);
            if (q.hits.length) {
              out = { ...out, content: { ...q.value, guardrail: `${q.hits.length} text field(s) were withheld as possible prompt injection; the refs are kept so you can cite them as tampering evidence.` } };
              ctx.emit({ type: "guardrail.injection", agentId: opts.agentId, tool: tool.name, hits: q.hits });
            }
            ctx.cache?.set(key, out);
          }
          content = out.content;
          summary = out.summary;
          refs = out.refs;
          services = out.services;
        } catch (e) {
          ok = false;
          const msg = e instanceof Error ? e.message : String(e);
          content = { error: msg };
          summary = `error: ${msg.slice(0, 140)}`;
        }
      }
      ctx.emit({
        type: "tool.result",
        agentId: opts.agentId,
        callId: call.id,
        tool: call.name,
        ok,
        summary,
        refs,
        services,
        output: content,
        durationMs: Date.now() - started,
        ...(cached ? { cached } : {}),
      });
      results.push({ callId: call.id, name: call.name, content });
    }

    if (output !== undefined) return { done: true, output };
    messages.push({ role: "tool", results });
  }
  throw new AgentError(`${opts.agentId} did not submit ${opts.final.name} within its step limit`);
}
