import { LLMClient, sharedLimiter, type LLMHooks, type LLMTarget } from "./client";
import { GeminiProvider } from "./gemini";
import { OpenAICompatibleProvider } from "./openai-compatible";
import type { LLMProvider, ModelRole } from "./types";

/**
 * Builds the role -> target chains from environment variables (or a
 * bring-your-own Gemini key supplied by the visitor for a single run).
 *
 *   GEMINI_API_KEY            server key (free tier works)
 *   GEMINI_MODEL_SMART        commander / skeptic / scribe   (default gemini-2.5-flash)
 *   GEMINI_MODEL_FAST         specialists                     (default gemini-2.5-flash-lite)
 *   GEMINI_FALLBACK_MODELS    extra Gemini models tried after the above (comma separated)
 *   GEMINI_THINKING_BUDGET    optional thinking budget (tokens)
 *   OPENAI_COMPAT_BASE_URL / OPENAI_COMPAT_API_KEY / OPENAI_COMPAT_MODEL
 *                             optional fallback (Groq, OpenRouter, OpenAI, Ollama…)
 *   LLM_RPM                   requests/minute per model target (default 10)
 *   LLM_MAX_CONCURRENCY       concurrent requests per target (default 3)
 */

const env = (k: string) => {
  const v = process.env[k];
  return v && v.trim() ? v.trim() : undefined;
};

export const DEFAULT_SMART = "gemini-2.5-flash";
export const DEFAULT_FAST = "gemini-2.5-flash-lite";
const DEFAULT_FALLBACKS = ["gemini-flash-latest", "gemini-flash-lite-latest"];

export interface ProviderConfig {
  byokKey?: string;
}

function geminiModels(role: ModelRole): string[] {
  const primary = role === "smart" ? env("GEMINI_MODEL_SMART") ?? DEFAULT_SMART : env("GEMINI_MODEL_FAST") ?? DEFAULT_FAST;
  const secondary = role === "smart" ? env("GEMINI_MODEL_FAST") ?? DEFAULT_FAST : env("GEMINI_MODEL_SMART") ?? DEFAULT_SMART;
  const extra = env("GEMINI_FALLBACK_MODELS")?.split(",").map((s) => s.trim()).filter(Boolean) ?? DEFAULT_FALLBACKS;
  return [...new Set([primary, ...extra, secondary])];
}

function buildChain(role: ModelRole, cfg: ProviderConfig): LLMProvider[] {
  const out: LLMProvider[] = [];
  const geminiKey = cfg.byokKey ?? env("GEMINI_API_KEY") ?? env("GOOGLE_API_KEY");
  const thinking = env("GEMINI_THINKING_BUDGET");
  if (geminiKey) {
    for (const model of geminiModels(role)) {
      out.push(new GeminiProvider({ apiKey: geminiKey, model, thinkingBudget: thinking !== undefined ? Number(thinking) : undefined }));
    }
  }
  // A visitor's own key never falls back onto the server's paid/limited keys.
  if (!cfg.byokKey) {
    const base = env("OPENAI_COMPAT_BASE_URL");
    const key = env("OPENAI_COMPAT_API_KEY");
    const model = role === "fast" ? env("OPENAI_COMPAT_MODEL_FAST") ?? env("OPENAI_COMPAT_MODEL") : env("OPENAI_COMPAT_MODEL");
    if (base && key && model) out.push(new OpenAICompatibleProvider({ baseUrl: base, apiKey: key, model, label: env("OPENAI_COMPAT_LABEL") ?? "openai-compatible" }));
  }
  return out;
}

export function buildLLMClient(cfg: ProviderConfig, opts: { hooks?: LLMHooks; deadline?: number } = {}): LLMClient {
  const rpm = Number(env("LLM_RPM") ?? 10);
  const conc = Number(env("LLM_MAX_CONCURRENCY") ?? 3);
  const toTargets = (providers: LLMProvider[]): LLMTarget[] =>
    providers.map((p) => ({ provider: p, limiter: sharedLimiter(p.key, rpm, conc) }));
  return new LLMClient(
    { fast: toTargets(buildChain("fast", cfg)), smart: toTargets(buildChain("smart", cfg)) },
    { hooks: opts.hooks, deadline: opts.deadline },
  );
}

export function serverLLMConfigured(): boolean {
  return Boolean(env("GEMINI_API_KEY") ?? env("GOOGLE_API_KEY") ?? (env("OPENAI_COMPAT_BASE_URL") && env("OPENAI_COMPAT_API_KEY")));
}

export function describeServerModels() {
  return {
    gemini: Boolean(env("GEMINI_API_KEY") ?? env("GOOGLE_API_KEY")),
    smart: geminiModels("smart"),
    fast: geminiModels("fast"),
    fallback: env("OPENAI_COMPAT_BASE_URL") && env("OPENAI_COMPAT_MODEL") ? `${env("OPENAI_COMPAT_LABEL") ?? "openai-compatible"}/${env("OPENAI_COMPAT_MODEL")}` : null,
    rpmPerModel: Number(env("LLM_RPM") ?? 10),
  };
}
