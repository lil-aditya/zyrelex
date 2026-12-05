/**
 * Connectivity check for the configured LLM: lists Gemini models available
 * to the key and makes one tiny forced function call through the same
 * client the agents use.   npm run check:llm
 */
import { z } from "zod";
import { buildLLMClient, describeServerModels } from "../src/lib/llm/config";
import { zodToToolSpec } from "../src/lib/llm/schema";

try {
  process.loadEnvFile(".env.local");
} catch {
  /* rely on the environment */
}

async function main() {
  console.log("config:", JSON.stringify(describeServerModels()));
  const key = process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY;
  if (key) {
    const res = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200", { headers: { "x-goog-api-key": key } });
    const j = (await res.json()) as { models?: Array<{ name: string; supportedGenerationMethods?: string[] }>; error?: { message: string } };
    if (!res.ok) console.log("ListModels failed:", res.status, j.error?.message);
    else
      console.log(
        "flash models available:",
        (j.models ?? [])
          .filter((m) => /flash/.test(m.name) && m.supportedGenerationMethods?.includes("generateContent"))
          .map((m) => m.name.replace("models/", ""))
          .join(", "),
      );
  }
  const llm = buildLLMClient({}, { hooks: { onRetry: (i) => console.log("retry", i.model, i.kind, i.delayMs), onFailover: (i) => console.log("failover", i.from, "->", i.to, i.reason.slice(0, 120)) } });
  const spec = zodToToolSpec("submit_answer", "Submit the answer", z.object({ answer: z.string(), confidence: z.number().min(0).max(1) }));
  for (const role of ["fast", "smart"] as const) {
    const t = Date.now();
    const r = await llm.generate(role, { system: "You are terse.", messages: [{ role: "user", text: "What is 17*3? Submit it." }], tools: [spec], toolChoice: { name: "submit_answer" } }, "check");
    console.log(`${role}: ${r.provider}/${r.model} in ${Date.now() - t}ms ->`, JSON.stringify(r.toolCalls[0]?.args), `tokens ${r.usage.inputTokens}/${r.usage.outputTokens}`);
  }
}

main().catch((e) => {
  console.error("LLM check failed:", e instanceof Error ? e.message : e);
  process.exit(1);
});
