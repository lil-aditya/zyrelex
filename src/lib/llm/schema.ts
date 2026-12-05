import { z } from "zod";
import type { JSONSchema, ToolSpec } from "./types";

/**
 * zod -> JSON Schema for tool/function declarations.
 *
 * Gemini's function-declaration `parameters` accept an OpenAPI 3.0 subset, so
 * we whitelist the keywords both Gemini and OpenAI-compatible APIs understand.
 */
const ALLOWED = new Set(["type", "description", "enum", "items", "properties", "required", "minimum", "maximum", "minItems", "maxItems", "nullable"]);

export function sanitizeSchema(node: unknown): JSONSchema {
  if (!node || typeof node !== "object") return {};
  const src = node as Record<string, unknown>;
  const out: JSONSchema = {};
  for (const [k, v] of Object.entries(src)) {
    if (!ALLOWED.has(k)) continue;
    if (k === "properties" && v && typeof v === "object") {
      out.properties = Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([pk, pv]) => [pk, sanitizeSchema(pv)]));
    } else if (k === "items") {
      out.items = sanitizeSchema(v);
    } else if ((k === "minimum" || k === "maximum") && typeof v === "number" && Math.abs(v) > 1e12) {
      continue;
    } else {
      out[k] = v;
    }
  }
  if (out.type === "object" && !out.properties) out.properties = {};
  return out;
}

export function zodToToolSpec(name: string, description: string, schema: z.ZodType): ToolSpec {
  return { name, description, parameters: sanitizeSchema(z.toJSONSchema(schema, { io: "input", unrepresentable: "any" })) };
}

/**
 * Drop nulls the model sends for optional fields (and, for tool inputs, empty
 * strings — "service": "" means "no filter").
 */
export function cleanArgs(args: unknown, dropEmptyStrings = true): unknown {
  if (Array.isArray(args)) return args.map((a) => cleanArgs(a, dropEmptyStrings));
  if (args && typeof args === "object") {
    return Object.fromEntries(
      Object.entries(args as Record<string, unknown>)
        .filter(([, v]) => v !== null && v !== undefined && !(dropEmptyStrings && v === ""))
        .map(([k, v]) => [k, cleanArgs(v, dropEmptyStrings)]),
    );
  }
  return args;
}

export function formatZodError(err: z.ZodError): string {
  return err.issues
    .slice(0, 8)
    .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
    .join("; ");
}
