import { z } from "zod";
import { buildLLMClient, serverLLMConfigured } from "@/lib/llm/config";
import { askWarRoom } from "@/lib/orchestrator/ask";
import { checkRateLimit } from "@/lib/server/run-store";
import { getScenario, runScenario } from "@/lib/sim/scenarios";

export const maxDuration = 60;

const Body = z.object({
  scenarioId: z.string().min(1).max(80),
  seed: z.number().int().min(0).max(1_000_000),
  question: z.string().trim().min(3).max(400),
  context: z.string().max(6000),
  apiKey: z.string().min(20).max(200).optional(),
});

/** Ask a follow-up question about a finished investigation of a simulated incident. */
export async function POST(req: Request) {
  let body: z.infer<typeof Body>;
  try {
    body = Body.parse(await req.json());
  } catch {
    return Response.json({ error: "Ask a question of 3 to 400 characters." }, { status: 400 });
  }
  if (!getScenario(body.scenarioId)) return Response.json({ error: "Unknown scenario" }, { status: 400 });
  if (!body.apiKey && !serverLLMConfigured()) return Response.json({ error: "No LLM key available; add your own in Settings." }, { status: 503 });
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  if (!(await checkRateLimit(`ask:${ip}`, 12, 600)).ok) return Response.json({ error: "Too many questions from your address; try again in a few minutes." }, { status: 429 });
  if (!body.apiKey && !(await checkRateLimit("server-ask-daily", Number(process.env.MAX_SERVER_ASKS_PER_DAY ?? 100), 86_400)).ok)
    return Response.json({ error: "Today's shared quota for questions is used up; add your own Gemini key in Settings." }, { status: 429 });
  try {
    const result = await askWarRoom({
      bundle: runScenario(body.scenarioId, body.seed).bundle,
      question: body.question,
      context: body.context,
      llm: (hooks, deadline) => buildLLMClient({ byokKey: body.apiKey }, { hooks, deadline }),
      signal: req.signal,
    });
    return Response.json(result);
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message.slice(0, 300) : "The war room couldn't answer" }, { status: 502 });
  }
}
