import type { MagnusConfig } from '../config/providers.js';
import { DEFAULT_LIMITS } from '../security/limits.js';
import type { ModelCallInfo } from './app-log.js';
import { createObservedFetch } from './observed-fetch.js';
import type { ProviderRouter } from './router.js';

/** What the owner reads when no model can answer (nothing connected, or a private request and no local model). */
export const NO_MODEL_TEXT = 'Модель не подключена или недоступна для этого запроса. Откройте «Модели и ключи»: подключите локальную модель или добавьте ключ Groq или Gemini. Приватные запросы идут только на локальную модель.';

/** A cloud model that says "try again in N seconds" is waited for once, if N is not more than this (and under half of the first-chunk wait). */
const MAX_LIMIT_WAIT_MS = 8_000;

export interface ModelFactoryContext {
  fetch: typeof fetch;
}

export interface ModelFactories {
  gemini(model: string, ctx: ModelFactoryContext): unknown;
  groq(model: string, ctx: ModelFactoryContext): unknown;
  ollama(model: string, ctx: ModelFactoryContext): unknown;
  /** OpenAI-compatible providers of the registry (P3). */
  deepseek?(model: string, ctx: ModelFactoryContext): unknown;
  openrouter?(model: string, ctx: ModelFactoryContext): unknown;
}

/** One element of the fallback array of Mastra (ModelWithRetries). */
export interface ModelEntry {
  id: string;
  model: unknown;
  maxRetries: number;
  modelSettings: { timeout: { stepMs: number; firstChunkMs: number } };
  providerOptions?: Record<string, Record<string, unknown>>;
}

// Timeouts are objects on purpose: a bare number silently disables all timeouts in Mastra.
export interface ModelTimeouts {
  cloud: { firstChunkMs: number; stepMs: number };
  local: { firstChunkMs: number; stepMs: number };
}
export const DEFAULT_TIMEOUTS: ModelTimeouts = {
  cloud: { firstChunkMs: DEFAULT_LIMITS.cloudFirstChunkMs, stepMs: DEFAULT_LIMITS.cloudStepMs },
  local: { firstChunkMs: DEFAULT_LIMITS.localFirstChunkMs, stepMs: DEFAULT_LIMITS.localStepMs }, // the first call may load the model into VRAM
};

export function buildModelList(opts: {
  config: MagnusConfig;
  router: Pick<ProviderRouter, 'available' | 'report' | 'reportSuccess'>;
  factories: ModelFactories;
  log: { modelCall(info: ModelCallInfo): void };
  private?: boolean;
  /** The model timeouts of the current limits (default: the architecture values). */
  timeouts?: ModelTimeouts;
  fetchImpl?: typeof fetch;
  /** Per-provider base fetch (e.g. the Gemini proxy). undefined = use fetchImpl / the default. */
  baseFetchFor?: (providerId: string) => typeof fetch | undefined;
}): ModelEntry[] {
  const timeouts = opts.timeouts ?? DEFAULT_TIMEOUTS;
  const allowed = opts.router.available(opts.private === undefined ? {} : { private: opts.private });
  if (allowed.length === 0) throw new Error(NO_MODEL_TEXT);

  return allowed.map((p): ModelEntry => {
    const cfg = opts.config.providers.find((c) => c.id === p.id)!;
    const base = opts.baseFetchFor?.(p.id) ?? opts.fetchImpl;
    const observed = createObservedFetch({
      providerId: p.id,
      model: cfg.model,
      router: opts.router,
      log: opts.log,
      ...(base ? { fetchImpl: base } : {}),
      ...(p.kind === 'cloud' ? { waitOnLimit: { maxWaitMs: Math.min(MAX_LIMIT_WAIT_MS, Math.floor(timeouts.cloud.firstChunkMs / 2)), tries: 1 } } : {}),
    });
    const factory = opts.factories[p.id as keyof ModelFactories];
    if (!factory) throw new Error(`No model factory for provider "${p.id}"`);
    const model = factory(cfg.model, { fetch: observed });
    if (p.kind === 'local') {
      return {
        id: p.id,
        model,
        maxRetries: 1,
        modelSettings: { timeout: { ...timeouts.local } },
        providerOptions: { ollama: { think: opts.config.ollama.think, options: { num_ctx: opts.config.ollama.numCtx } } },
      };
    }
    return { id: p.id, model, maxRetries: 0, modelSettings: { timeout: { ...timeouts.cloud } } };
  });
}
