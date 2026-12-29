"use client";

import type { ReactNode } from "react";
import type { AgentRole } from "@/lib/orchestrator/events";

/** Role identity colours: the reference categorical palette, light steps. Always paired with a text label. */
export const ROLE_META: Record<AgentRole, { label: string; color: string; blurb: string; tier: "smart" | "fast" }> = {
  investigator: { label: "Investigator", color: "#1a1916", blurb: "Works the incident alone first; the team joins only if checks fail", tier: "smart" },
  commander: { label: "Commander", color: "#6a4ce2", blurb: "Triages the page, ranks hypotheses, dispatches work", tier: "smart" },
  logs: { label: "Logs analyst", color: "#257de0", blurb: "Error signatures, first occurrences, rates", tier: "fast" },
  metrics: { label: "Metrics analyst", color: "#00b894", blurb: "Orders anomalies by onset, spots saturation", tier: "fast" },
  traces: { label: "Traces analyst", color: "#f47230", blurb: "Critical paths and where errors originate", tier: "fast" },
  changes: { label: "Change analyst", color: "#f2a600", blurb: "Deploys, flags, config and secret rotations", tier: "fast" },
  skeptic: { label: "Skeptic", color: "#ee7fac", blurb: "Tries to falsify the leading theory", tier: "smart" },
  scribe: { label: "Scribe", color: "#57544d", blurb: "Writes the postmortem", tier: "smart" },
  responder: { label: "Responder", color: "#008a17", blurb: "Proposes fixes and tests them in a digital twin", tier: "smart" },
};

export const ROLES = Object.keys(ROLE_META) as AgentRole[];

export const REPO_URL = "https://github.com/lil-aditya/zyrelex";

export function cx(...parts: Array<string | false | null | undefined>) {
  return parts.filter(Boolean).join(" ");
}

/** Small uppercase mono label used for section and field names. */
export const label = "font-mono text-[10.5px] uppercase tracking-[0.08em] text-ink-3";

export function btn(variant: "primary" | "secondary" | "ghost" | "danger" = "secondary", size: "sm" | "md" = "md") {
  return cx(
    "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[5px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40",
    size === "sm" ? "h-7 px-2.5 text-[12px]" : "h-9 px-3.5 text-[13.5px]",
    variant === "primary" && "bg-ink text-surface-1 hover:bg-[#3a3832]",
    variant === "secondary" && "border border-line-strong bg-surface-1 text-ink hover:border-ink-3 hover:bg-surface-2",
    variant === "ghost" && "text-ink-2 hover:bg-surface-2 hover:text-ink",
    variant === "danger" && "border border-crit/40 bg-surface-1 text-crit hover:bg-crit/[0.06]",
  );
}

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cx("flex h-[18px] w-[18px] items-center justify-center rounded-[4px] bg-ink", className)} aria-hidden>
      <span className="h-[6px] w-[6px] rounded-full bg-signal" />
    </span>
  );
}

export function RoleMark({ role, className }: { role: AgentRole; className?: string }) {
  return <span className={cx("inline-block h-2 w-2 shrink-0 rounded-[2px]", className)} style={{ background: ROLE_META[role].color }} aria-hidden />;
}

export function Panel({ title, meta, actions, children, className }: { title?: ReactNode; meta?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cx("rounded-md border border-line bg-surface-1", className)}>
      {title !== undefined && (
        <header className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-4 py-2">
          <h2 className="text-[13px] font-semibold text-ink">{title}</h2>
          {meta && <span className="text-[12px] text-ink-3">{meta}</span>}
          {actions && <div className="ml-auto flex items-center gap-2">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

type Tone = "neutral" | "muted" | "crit" | "good" | "warn" | "live" | "ink";
const TONES: Record<Tone, string> = {
  neutral: "border-line bg-surface-1 text-ink-2",
  muted: "border-transparent bg-surface-2 text-ink-2",
  crit: "border-crit/25 bg-crit/[0.06] text-crit",
  good: "border-good/25 bg-good/[0.06] text-good",
  warn: "border-warn/25 bg-warn/[0.07] text-warn",
  live: "border-live/25 bg-live/[0.06] text-live",
  ink: "border-ink bg-ink text-surface-1",
};

export function Tag({ children, tone = "neutral", className, title }: { children: ReactNode; tone?: Tone; className?: string; title?: string }) {
  return (
    <span title={title} className={cx("inline-flex items-center gap-1 rounded-[3px] border px-1.5 py-[3px] font-mono text-[10.5px] leading-none", TONES[tone], className)}>
      {children}
    </span>
  );
}

type StatusKind = "running" | "done" | "failed" | "completed" | "degraded" | "idle";
const STATUS: Record<StatusKind, { text: string; cls: string; dot: string }> = {
  running: { text: "Running", cls: "text-live", dot: "bg-live blink" },
  done: { text: "Done", cls: "text-ink-2", dot: "bg-good" },
  completed: { text: "Complete", cls: "text-good", dot: "bg-good" },
  degraded: { text: "Degraded", cls: "text-warn", dot: "bg-warn" },
  failed: { text: "Failed", cls: "text-crit", dot: "bg-crit" },
  idle: { text: "Idle", cls: "text-ink-3", dot: "bg-ink-3" },
};

export function Status({ status }: { status: StatusKind }) {
  const s = STATUS[status];
  return (
    <span className={cx("inline-flex items-center gap-1.5 font-mono text-[10.5px] uppercase tracking-[0.06em]", s.cls)}>
      <span className={cx("h-1.5 w-1.5 rounded-full", s.dot)} aria-hidden />
      {s.text}
    </span>
  );
}

const REF_KIND: Array<[string, string]> = [
  ["M:", "metric"],
  ["L-", "log line"],
  ["T-", "trace"],
  ["C-", "change"],
];

export function RefChip({ refId, onOpen, valid = true }: { refId: string; onOpen?: (ref: string) => void; valid?: boolean }) {
  const kind = REF_KIND.find(([p]) => refId.startsWith(p))?.[1] ?? "evidence";
  return (
    <button
      type="button"
      onClick={() => valid && onOpen?.(refId)}
      title={valid ? `Open ${kind} ${refId}` : `${refId} does not exist in the telemetry (unverifiable citation)`}
      className={cx(
        "inline-flex max-w-full items-center rounded-[3px] border px-1.5 py-[3px] font-mono text-[11px] leading-none transition-colors",
        valid ? "border-line bg-surface-2 text-ink hover:border-ink-3 hover:bg-surface-1" : "cursor-not-allowed border-crit/30 bg-crit/[0.05] text-crit line-through decoration-crit/60",
      )}
    >
      <span className="truncate">{refId}</span>
    </button>
  );
}

export function Meter({ value, tone = "ink" }: { value: number; tone?: "ink" | "muted" }) {
  const pct = Math.round(Math.max(0, Math.min(1, value)) * 100);
  return (
    <div className="flex items-center gap-2.5" role="meter" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={`confidence ${pct}%`}>
      <div className="h-[3px] flex-1 overflow-hidden rounded-full bg-surface-3">
        <div className="h-full rounded-full transition-[width] duration-500" style={{ width: `${pct}%`, background: tone === "muted" ? "var(--text-muted)" : "var(--text-primary)" }} />
      </div>
      <span className="w-9 text-right font-mono text-[11px] tabular-nums text-ink-2">{pct}%</span>
    </div>
  );
}

/** Uppercase label with a hairline running to the right edge. */
export function RuleHeading({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <h3 className={cx("flex items-center gap-3", label, className)}>
      <span className="shrink-0">{children}</span>
      <span className="h-px flex-1 bg-line" aria-hidden />
    </h3>
  );
}

export function fmtTime(ts: number, seconds = false) {
  const iso = new Date(ts).toISOString();
  return seconds ? iso.slice(11, 19) : iso.slice(11, 16);
}

export function fmtDuration(ms: number) {
  if (ms < 1000) return `${ms}ms`;
  const s = Math.round(ms / 100) / 10;
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`;
}

export function fmtNum(n: number) {
  return n >= 1000 ? `${Math.round(n / 100) / 10}k` : String(n);
}

export function shortModel(m?: string) {
  return m ? m.replace(/^gemini\//, "").replace(/^gemini-/, "") : "";
}
