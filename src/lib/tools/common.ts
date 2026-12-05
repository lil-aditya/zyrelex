import type { TelemetryStore } from "../telemetry/store";
import { ToolInputError } from "./types";

export function timeWindow(store: TelemetryStore, start?: string, end?: string): { from: number; to: number } {
  const from = store.parseTime(start) ?? store.start;
  const to = store.parseTime(end) ?? store.end;
  if (start && store.parseTime(start) === undefined) throw new ToolInputError(`Could not parse start time "${start}". Use HH:MM (UTC).`);
  if (end && store.parseTime(end) === undefined) throw new ToolInputError(`Could not parse end time "${end}". Use HH:MM (UTC).`);
  if (to < from) throw new ToolInputError(`end (${end}) is before start (${start}).`);
  return { from, to };
}

export function requireService(store: TelemetryStore, id: string): string {
  const s = id.trim().toLowerCase();
  if (store.services.has(s)) return s;
  const close = [...store.services.keys()].filter((k) => k.includes(s) || s.includes(k.replace(/-svc$/, "")));
  throw new ToolInputError(
    `Unknown service "${id}".` + (close.length ? ` Did you mean: ${close.join(", ")}?` : ` Known services: ${[...store.services.keys()].join(", ")}`),
  );
}

/** Collapse ids / numbers so similar log lines group together. */
export function signature(message: string): string {
  return message
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<uuid>")
    .replace(/\b(?:ord|ch|req|usr|pk_live)_[\w*]+/g, "<id>")
    .replace(/sku-\d+/g, "sku-<n>")
    .replace(/\b[0-9a-f]{10,}\b/gi, "<hex>")
    .replace(/\d+(\.\d+)?/g, "<n>")
    .slice(0, 180);
}

export function truncate(text: string, max = 220): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
