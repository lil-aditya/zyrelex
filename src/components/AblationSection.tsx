import type { VariantSummary } from "@/lib/eval/summaries";
import { REPO_URL, cx, label } from "./ui";

const SCENARIO_LABEL: Record<string, string> = {
  "checkout-timeouts": "Checkout timeouts (N+1 deploy)",
  "slow-product-pages": "Product pages crawling (cache-key flag)",
  "payment-auth-failures": "Payments fast but wrong (revoked key)",
  "orders-intermittent-503": "Intermittent 503s (leak from 35 min ago)",
  "checkout-provider-errors": "Errors after a deploy (vendor outage)",
  "flash-sale-capacity": "Flash sale (latent autoscaler cap)",
  "cert-expiry": "Stock lookups failing (expired cert)",
  "orders-db-disk-full": "DB errors (disk full + planted note)",
};

const pct = (x: number) => `${Math.round(x * 100)}%`;

/** Same incidents, same model, different architectures: what each layer buys. */
export function AblationSection({ variants }: { variants: VariantSummary[] }) {
  if (variants.length < 2) return null;
  const scenarios = Object.keys(SCENARIO_LABEL).filter((s) => variants.some((v) => v.byScenario[s]));
  const runs = variants[0].runs;
  return (
    <section id="evidence" className="scroll-mt-20 pt-24">
      <div className="grid gap-4 lg:grid-cols-12">
        <h2 className="font-serif text-[32px] font-[420] leading-[1.1] tracking-[-0.015em] text-ink lg:col-span-5">What the architecture buys</h2>
        <p className="max-w-[58ch] text-[14.5px] leading-relaxed text-ink-2 lg:col-span-7 lg:pt-1.5">
          An ablation on the same {runs} incidents ({scenarios.length} scenarios × 2 unseen seeds), with every role on the same model tier (Gemini Flash-Lite), so only the architecture changes. The single agent gets the same tools, telemetry, guardrails and checks, but no team and no skeptic. Graded by code against ground truth.
        </p>
      </div>

      <div className="scroll-thin mt-8 overflow-x-auto rounded-md border border-line bg-surface-1">
        <table className="w-full min-w-[760px] text-left text-[13px]">
          <thead>
            <tr className="border-b border-line">
              {["Variant", "Root cause correct", "Service correct", "Evidence recall", "Citations valid", "Fix resolves (twin)", "Median time", "Model calls"].map((h) => (
                <th key={h} scope="col" className={cx(label, "px-4 py-2.5 font-normal")}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {variants.map((v) => (
              <tr key={v.key}>
                <td className="px-4 py-3">
                  <div className="font-medium text-ink">{v.label}</div>
                  <div className="text-[12px] text-ink-3">
                    {v.note}
                    {v.escalated !== undefined ? ` · escalated ${v.escalated}/${v.runs}` : ""}
                    {v.servedMostly ? ` · ${Math.round(v.servedMostly.share * 100)}% of calls served by ${v.servedMostly.model.replace(/^gemini-/, "")}` : ""}
                  </div>
                </td>
                <td className="px-4 py-3">
                  <div className="flex items-center gap-2.5">
                    <span className="w-12 font-mono tabular-nums text-ink">
                      {v.correct}/{v.runs}
                    </span>
                    <span className="h-[5px] w-20 overflow-hidden rounded-full bg-surface-3" aria-hidden>
                      <span className="block h-full rounded-full bg-ink" style={{ width: pct(v.correct / Math.max(1, v.runs)) }} />
                    </span>
                  </div>
                </td>
                <td className="px-4 py-3 font-mono tabular-nums text-ink-2">
                  {v.serviceCorrect}/{v.runs}
                </td>
                <td className="px-4 py-3 font-mono tabular-nums text-ink-2">{v.recall.toFixed(2)}</td>
                <td className="px-4 py-3 font-mono tabular-nums text-ink-2">{pct(v.precision)}</td>
                <td className="px-4 py-3 font-mono tabular-nums text-ink-2">{v.fixResolves === null ? "no fixes proposed" : pct(v.fixResolves)}</td>
                <td className="px-4 py-3 font-mono tabular-nums text-ink-2">{v.medianS}s</td>
                <td className="px-4 py-3 font-mono tabular-nums text-ink-2">{v.meanCalls.toFixed(1)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h3 className={cx(label, "mt-10")}>Correct diagnoses by scenario</h3>
      <div className="scroll-thin mt-3 overflow-x-auto rounded-md border border-line bg-surface-1">
        <table className="w-full min-w-[640px] text-left text-[13px]">
          <thead>
            <tr className="border-b border-line">
              <th scope="col" className={cx(label, "px-4 py-2.5 font-normal")}>
                Scenario
              </th>
              {variants.map((v) => (
                <th key={v.key} scope="col" className={cx(label, "px-4 py-2.5 font-normal")}>
                  {v.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {scenarios.map((s) => (
              <tr key={s}>
                <td className="px-4 py-2.5 text-ink">{SCENARIO_LABEL[s]}</td>
                {variants.map((v) => {
                  const c = v.byScenario[s];
                  return (
                    <td key={v.key} className={cx("px-4 py-2.5 font-mono tabular-nums", !c ? "text-ink-3" : c.correct === c.runs ? "text-good" : c.correct === 0 ? "text-crit" : "text-warn")}>
                      {c ? `${c.correct}/${c.runs}` : "–"}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-3 text-[12px] leading-relaxed text-ink-3">
        Small samples (2 runs per cell) from scenarios written by the author; differences of one run are within noise. Rows that recorded which model served each call say so: the closed-loop row ran after 3.5 Flash-Lite&rsquo;s free quota was used up, so failover served it from 3.1 Flash-Lite.{" "}
        <a href={`${REPO_URL}/tree/main/eval/ablation`} target="_blank" rel="noreferrer" className="text-ink-2 underline decoration-line-strong underline-offset-2 hover:text-ink">
          Per-run results
        </a>
      </p>
    </section>
  );
}
