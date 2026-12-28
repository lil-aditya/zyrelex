import { z } from "zod";
import { reviewCase } from "@/lib/server/memory";
import { checkRateLimit } from "@/lib/server/run-store";

const Body = z.object({
  caseId: z.string().regex(/^INC-[\w-]{4,40}$/),
  verdict: z.enum(["confirmed", "rejected"]),
});

/** On-call review of a remembered diagnosis: confirmed cases are flagged to future runs, rejected ones are never recalled. */
export async function POST(req: Request) {
  let body: z.infer<typeof Body>;
  try {
    body = Body.parse(await req.json());
  } catch {
    return Response.json({ error: "Invalid review" }, { status: 400 });
  }
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  if (!(await checkRateLimit(`review:${ip}`, 30, 600)).ok) return Response.json({ error: "Too many requests" }, { status: 429 });
  await reviewCase(body.caseId, body.verdict);
  return Response.json({ ok: true, caseId: body.caseId, verdict: body.verdict });
}
