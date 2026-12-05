"use client";

import {
  Activity,
  BrainCircuit,
  CircleCheck,
  CircleX,
  FileText,
  GitCommitHorizontal,
  LoaderCircle,
  ScrollText,
  Scale,
  TriangleAlert,
  Waypoints,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import type { AgentRole } from "@/lib/orchestrator/events";

export const ROLE_META: Record<AgentRole, { label: string; icon: LucideIcon; color: string; blurb: string }> = {
  commander: { label: "Commander", icon: BrainCircuit, color: "#9887ef", blurb: "Triage, hypotheses, coordination" },
  logs: { label: "Logs Analyst", icon: ScrollText, color: "#338ced", blurb: "Error signatures & onset" },
  metrics: { label: "Metrics Analyst", icon: Activity, color: "#00a888", blurb: "Anomaly ordering & saturation" },
  traces: { label: "Traces Analyst", icon: Waypoints, color: "#e76624", blurb: "Latency & error origin" },
  changes: { label: "Change Analyst", icon: GitCommitHorizontal, color: "#d28e05", blurb: "Deploys, flags, config, secrets" },
  skeptic: { label: "Skeptic", icon: Scale, color: "#e24d8b", blurb: "Tries to falsify the leading theory" },
  scribe: { label: "Scribe", icon: FileText, color: "#c9ced6", blurb: "Writes the verified postmortem" },
};

export function cx(...parts: Array<string | false | null | undefined>) {
  return parts.filter(Boolean).join(" ");
}

export function Card({ children, className, title, icon: Icon, right }: { children: ReactNode; className?: string; title?: ReactNode; icon?: LucideIcon; right?: ReactNode }) {
  return (
    <section className={cx("rounded-xl border border-line bg-surface-1", className)}>
      {title !== undefined && (
        <header className="flex items-center justify-between gap-3 border-b border-line px-4 py-2.5">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-ink">
            {Icon && <Icon className="h-4 w-4 text-ink-2" aria-hidden />}
            {title}
          </h2>
          {right}
        </header>
      )}
      {children}
    </section>
  );
}

export function Badge({ children, tone = "neutral", className }: { children: ReactNode; tone?: "neutral" | "good" | "warn" | "crit" | "accent" | "serious"; className?: string }) {
  const tones = {
    neutral: "border-line bg-surface-2 text-ink-2",
    good: "border-good/40 bg-good/10 text-[#5fd36f]",
    warn: "border-warn/40 bg-warn/10 text-warn",
    serious: "border-serious/40 bg-serious/10 text-serious",
    crit: "border-crit/50 bg-crit/10 text-[#ff8a8a]",
    accent: "border-accent/40 bg-accent/10 text-[#b3bcff]",
  } as const;
  return <span className={cx("inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium leading-none", tones[tone], className)}>{children}</span>;
}

export function StatusPill({ status }: { status: "running" | "done" | "failed" | "completed" | "degraded" | "idle" }) {
  if (status === "running")
    return (
      <Badge tone="accent">
        <LoaderCircle className="h-3 w-3 animate-spin" aria-hidden /> running
      </Badge>
    );
  if (status === "done" || status === "completed")
    return (
      <Badge tone="good">
        <CircleCheck className="h-3 w-3" aria-hidden /> {status === "done" ? "done" : "completed"}
      </Badge>
    );
  if (status === "degraded")
    return (
      <Badge tone="warn">
        <TriangleAlert className="h-3 w-3" aria-hidden /> degraded
      </Badge>
    );
  if (status === "failed")
    return (
      <Badge tone="crit">
        <CircleX className="h-3 w-3" aria-hidden /> failed
      </Badge>
    );
  return <Badge>idle</Badge>;
}

export function RefChip({ refId, onOpen, valid = true }: { refId: string; onOpen?: (ref: string) => void; valid?: boolean }) {
  const kind = refId.startsWith("M:") ? "metric" : refId.startsWith("L-") ? "log" : refId.startsWith("T-") ? "trace" : refId.startsWith("C-") ? "change" : "ref";
  const tone = !valid ? "border-crit/50 text-[#ff8a8a] line-through decoration-crit/60" : "border-line text-ink-2 hover:border-accent/60 hover:text-ink";
  return (
    <button
      type="button"
      onClick={() => valid && onOpen?.(refId)}
      title={valid ? `Inspect ${kind} evidence ${refId}` : `${refId} does not exist in the telemetry (unverifiable citation)`}
      className={cx("inline-flex max-w-full items-center rounded border bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] leading-none transition-colors", tone, !valid && "cursor-not-allowed")}
    >
      <span className="truncate">{refId}</span>
    </button>
  );
}

export function ConfidenceBar({ value, tone = "accent" }: { value: number; tone?: "accent" | "good" | "crit" | "muted" }) {
  const color = tone === "good" ? "var(--good)" : tone === "crit" ? "var(--critical)" : tone === "muted" ? "var(--text-muted)" : "var(--accent)";
  const pct = Math.round(Math.max(0, Math.min(1, value)) * 100);
  return (
    <div className="flex items-center gap-2" aria-label={`confidence ${pct}%`}>
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-3">
        <div className="h-full rounded-full transition-all duration-500" style={{ width: `${pct}%`, background: color }} />
      </div>
      <span className="w-9 text-right font-mono text-[11px] text-ink-2">{pct}%</span>
    </div>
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
