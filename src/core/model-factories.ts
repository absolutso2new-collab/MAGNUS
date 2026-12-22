import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createGroq } from '@ai-sdk/groq';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { wrapLanguageModel } from 'ai';
import { createOllama } from 'ollama-ai-provider-v2';
import { jsonActionsMiddleware } from './json-actions.js';
import type { MagnusConfig } from '../config/providers.js';
import { presetById } from '../config/provider-presets.js';
import type { KeyStore } from '../security/key-store.js';
import { makeProxyFetch } from './proxy-fetch.js';
import { createBaseFetchFor, parseProxyUrl, PROXY_KEY_NAME, proxySecrets } from './proxy.js';
import type { ModelFactories } from './models.js';

/** Real provider constructors. API keys are read from the environment here and nowhere else. */
export function createModelFactories(config: MagnusConfig, env: NodeJS.ProcessEnv = process.env): Required<ModelFactories> {
  return {
    gemini: (model, { fetch }) => createGoogleGenerativeAI({ apiKey: env.GEMINI_API_KEY, fetch })(model),
    groq: (model, { fetch }) => createGroq({ apiKey: env.GROQ_API_KEY, fetch })(model),
    // OpenAI-compatible: the address comes from the registry only, the key goes in the Authorization header and nowhere else
    deepseek: (model, { fetch }) => createOpenAICompatible({ name: 'deepseek', baseURL: presetById('deepseek')!.baseUrl, apiKey: env.DEEPSEEK_API_KEY, fetch }).chatModel(model),
    openrouter: (model, { fetch }) =>
      createOpenAICompatible({
        name: 'openrouter',
        baseURL: presetById('openrouter')!.baseUrl,
        apiKey: env.OPENROUTER_API_KEY,
        fetch,
        // every request asks for providers that do not collect data; whatever the caller put in "provider" cannot lower that
        transformRequestBody: (args) => ({ ...args, provider: { ...(args['provider'] !== null && typeof args['provider'] === 'object' ? (args['provider'] as Record<string, unknown>) : {}), data_collection: 'deny' } }),
      }).chatModel(model),
    // a small local model calls tools through our JSON protocol (checked arguments, retries, loop stop) unless OLLAMA_TOOLS=native
    ollama: (model, { fetch }) => {
      const base = createOllama({ baseURL: `${config.ollama.host}/api`, fetch })(model);
      return config.ollama.tools === 'native' ? base : wrapLanguageModel({ model: base, middleware: jsonActionsMiddleware({ maxRetries: 2 }) });
    },
  };
}

export interface GeminiProxyResolution {
  enabled: boolean;
  /** Everything to scrub from logs and error text (the address is a secret). */
  secrets: string[];
  baseFetchFor: (providerId: string) => typeof fetch | undefined;
  /** A safe-to-print reason when the proxy was configured but could not be used. Never contains the address. */
  warning?: string;
}

/** Reads the Gemini proxy address from the key store (env first, then the keyring). */
export function resolveGeminiProxy(
  keys: KeyStore,
  deps: { makeProxyFetch: (proxyUrl: string) => typeof fetch } = { makeProxyFetch },
): GeminiProxyResolution {
  const none = (warning?: string, secrets: string[] = []): GeminiProxyResolution => ({
    enabled: false,
    secrets,
    baseFetchFor: () => undefined,
    ...(warning ? { warning } : {}),
  });

  let proxyUrl: string | undefined;
  try {
    proxyUrl = keys.get(PROXY_KEY_NAME);
  } catch {
    return none('Keyring is unavailable: the Gemini proxy was not loaded');
  }
  if (!proxyUrl) return none();

  const secrets = proxySecrets(proxyUrl);
  try {
    parseProxyUrl(proxyUrl);
    const baseFetchFor = createBaseFetchFor({ proxyUrl, makeProxyFetch: deps.makeProxyFetch });
    baseFetchFor('gemini'); // build now so a bad address is reported at startup, not on the first request
    return { enabled: true, secrets, baseFetchFor };
  } catch {
    return none('The Gemini proxy address is invalid: the proxy is not used', secrets);
  }
}
