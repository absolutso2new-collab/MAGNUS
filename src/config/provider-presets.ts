/**
 * The registry of the cloud providers: the single place that says who they are, which secret and which
 * model setting belong to each, and the one host each may be called on (the host guard uses it).
 * Plain data and no Node imports: the app window (renderer) may use it too.
 * The base address of a provider is fixed here; nothing in the app accepts an address typed by the owner.
 */

export interface ProviderPreset {
  /** Lower-case id used in the order, the router, the log and the window. */
  id: string;
  label: string;
  /** Name of the secret in the environment and in the keyring (service "magnus"). */
  keyName: string;
  /** Name of the environment variable that picks the model. */
  modelEnv: string;
  /** "" = there is no default: the provider cannot be used until the owner chooses a model. */
  defaultModel: string;
  /** The only host this provider is called on (https). */
  host: string;
  /** The fixed base address (https, on `host`). */
  baseUrl: string;
  /**
   * The owner must say "I understand where my data goes" before the key is given to the agent (DeepSeek, OpenRouter).
   * Gemini and Groq were there before this rule and keep working as they did.
   */
  needsConsent: boolean;
}

export const CLOUD_PRESETS: readonly ProviderPreset[] = [
  { id: 'gemini', label: 'Gemini', keyName: 'GEMINI_API_KEY', modelEnv: 'GEMINI_MODEL', defaultModel: 'gemini-flash-lite-latest', host: 'generativelanguage.googleapis.com', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', needsConsent: false },
  { id: 'groq', label: 'Groq', keyName: 'GROQ_API_KEY', modelEnv: 'GROQ_MODEL', defaultModel: 'openai/gpt-oss-120b', host: 'api.groq.com', baseUrl: 'https://api.groq.com/openai/v1', needsConsent: false },
  // names and addresses: the documentation of DeepSeek and OpenRouter, read 2026-10-28 (see docs/STAGE4-PLAN.md)
  { id: 'deepseek', label: 'DeepSeek', keyName: 'DEEPSEEK_API_KEY', modelEnv: 'DEEPSEEK_MODEL', defaultModel: 'deepseek-flash', host: 'api.deepseek.com', baseUrl: 'https://api.deepseek.com', needsConsent: true },
  { id: 'openrouter', label: 'OpenRouter', keyName: 'OPENROUTER_API_KEY', modelEnv: 'OPENROUTER_MODEL', defaultModel: '', host: 'openrouter.ai', baseUrl: 'https://openrouter.ai/api/v1', needsConsent: true },
];

export const CLOUD_PROVIDER_IDS: readonly string[] = CLOUD_PRESETS.map((p) => p.id);

export const presetById = (id: string): ProviderPreset | undefined => CLOUD_PRESETS.find((p) => p.id === id);
export const presetKeyNames = (): string[] => CLOUD_PRESETS.map((p) => p.keyName);
export const presetModelEnvNames = (): string[] => CLOUD_PRESETS.map((p) => p.modelEnv);
