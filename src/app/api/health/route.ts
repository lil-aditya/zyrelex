import { connection } from "next/server";
import { breakerStatus } from "@/lib/llm/client";
import { describeServerModels } from "@/lib/llm/config";
import { seedCaseCount } from "@/lib/server/memory";
import { getRunStore } from "@/lib/server/run-store";

export async function GET() {
  await connection();
  return Response.json({
    ok: true,
    llm: describeServerModels(),
    circuitBreaker: breakerStatus().map((b) => ({ target: b.target.split(":").slice(0, 2).join(":"), until: new Date(b.until).toISOString(), reason: b.reason })),
    storage: getRunStore().kind,
    memory: { seedCases: seedCaseCount },
    limits: {
      runsPerIpPer10Min: Number(process.env.RUNS_PER_IP_PER_10MIN ?? 5),
      serverRunsPerDay: Number(process.env.MAX_SERVER_RUNS_PER_DAY ?? 60),
      runMaxSeconds: Number(process.env.RUN_MAX_SECONDS ?? 270),
    },
  });
}
