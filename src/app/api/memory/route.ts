import { connection } from "next/server";
import { serverMemory } from "@/lib/server/memory";

/** What the incident memory currently holds (without fingerprints). */
export async function GET() {
  await connection();
  try {
    const cases = await serverMemory().list();
    return Response.json({
      total: cases.length,
      cases: cases.slice(0, 50).map((c) => ({
        id: c.id,
        title: c.title,
        incidentAt: c.incidentAt,
        source: c.source,
        diagnosis: c.diagnosis,
        remediation: c.remediation,
        verification: c.verification,
      })),
    });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Failed to read memory" }, { status: 500 });
  }
}
