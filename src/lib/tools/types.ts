import type { z } from "zod";
import type { TelemetryStore } from "../telemetry/store";

export interface ToolOutput {
  /** JSON-serialisable payload returned to the model. */
  content: Record<string, unknown>;
  /** Evidence refs surfaced by this call (for the UI and citation checks). */
  refs: string[];
  /** One-line human summary for the activity feed. */
  summary: string;
  /** Services this call looked at (topology highlighting). */
  services: string[];
}

export interface ToolDef<S extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  schema: S;
  run(args: z.infer<S>, store: TelemetryStore): ToolOutput;
}

export class ToolInputError extends Error {}

/** Builds a ToolDef with the argument type inferred from the schema. */
export function defineTool<S extends z.ZodType>(def: ToolDef<S>): ToolDef<S> {
  return def;
}
