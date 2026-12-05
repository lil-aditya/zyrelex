import { listScenarios } from "@/lib/sim/scenarios";

export async function GET() {
  return Response.json({ scenarios: listScenarios() });
}
