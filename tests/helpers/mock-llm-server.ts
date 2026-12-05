/**
 * Dev-only: an OpenAI-compatible HTTP endpoint backed by ScriptedProvider, so
 * the full server path (route -> SSE -> OpenAI-compatible adapter -> agents)
 * can be exercised end-to-end without a real API key.
 *
 *   npx tsx tests/helpers/mock-llm-server.ts   (listens on :3999)
 */
import { createServer } from "node:http";
import type { ChatMessage, ToolSpec } from "../../src/lib/llm/types";
import { ScriptedProvider } from "./scripted-llm";

const provider = new ScriptedProvider();

interface OAIMsg {
  role: string;
  content: string | null;
  tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>;
  tool_call_id?: string;
}

createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const j = JSON.parse(body || "{}") as { messages: OAIMsg[]; tools?: Array<{ function: ToolSpec }>; tool_choice?: unknown };
  const messages: ChatMessage[] = [];
  for (const m of j.messages.slice(1)) {
    if (m.role === "user") messages.push({ role: "user", text: m.content ?? "" });
    else if (m.role === "assistant") messages.push({ role: "assistant", toolCalls: (m.tool_calls ?? []).map((c) => ({ id: c.id, name: c.function.name, args: JSON.parse(c.function.arguments) })) });
    else if (m.role === "tool") messages.push({ role: "tool", results: [{ callId: m.tool_call_id ?? "", name: "t", content: JSON.parse(m.content ?? "{}") }] });
  }
  const choice = j.tool_choice as { function?: { name: string } } | string | undefined;
  await new Promise((r) => setTimeout(r, 250));
  try {
    const out = await provider.generate({
      system: "",
      messages,
      tools: (j.tools ?? []).map((t) => t.function),
      toolChoice: typeof choice === "object" && choice?.function ? { name: choice.function.name } : "auto",
    });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        model: "mock-scripted",
        choices: [{ message: { content: "Checking the most suspicious signals first.", tool_calls: out.toolCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } })) }, finish_reason: "tool_calls" }],
        usage: { prompt_tokens: 900, completion_tokens: 120 },
      }),
    );
  } catch (e) {
    res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: String(e) } }));
  }
}).listen(3999, () => console.log("mock LLM on :3999"));
