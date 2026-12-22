import { z } from 'zod';
import { parseProxyUrl } from '../../core/proxy.js';

/** The three values of the "Подключения" window. */
export const CONNECTION_IDS = ['gemini_key', 'groq_key', 'deepseek_key', 'openrouter_key', 'gemini_proxy'] as const;
export type ConnectionId = (typeof CONNECTION_IDS)[number];

/** Name of each value in the environment and in the keyring (service "magnus"). */
export const CONNECTION_SECRET_NAME: Readonly<Record<ConnectionId, string>> = {
  gemini_key: 'GEMINI_API_KEY',
  groq_key: 'GROQ_API_KEY',
  deepseek_key: 'DEEPSEEK_API_KEY',
  openrouter_key: 'OPENROUTER_API_KEY',
  gemini_proxy: 'MAGNUS_GEMINI_PROXY',
};

export const CONNECTION_LABEL: Readonly<Record<ConnectionId, string>> = {
  gemini_key: 'Ключ Gemini',
  groq_key: 'Ключ Groq',
  deepseek_key: 'Ключ DeepSeek',
  openrouter_key: 'Ключ OpenRouter',
  gemini_proxy: 'Прокси для Gemini',
};

export const MAX_SECRET_CHARS = 2000;
const MIN_KEY_CHARS = 8;

/** Strict: only these fields. The value is checked again in main (checkConnectionValue). */
export const connectionSetSchema = z.strictObject({ id: z.enum(CONNECTION_IDS), value: z.string().max(MAX_SECRET_CHARS) });
export const connectionRemoveSchema = z.strictObject({ id: z.enum(CONNECTION_IDS) });
export const PROBE_TARGETS = ['gemini', 'groq', 'deepseek', 'openrouter'] as const;
export type ProbeTarget = (typeof PROBE_TARGETS)[number];
export const connectionProbeSchema = z.strictObject({ target: z.enum(PROBE_TARGETS) });
/** The one safe tool-call test exists for the two providers that were added in stage 4. */
export const connectionProbeToolSchema = z.strictObject({ target: z.enum(['deepseek', 'openrouter']) });
/** The choice of the model: a provider and a name, or null to remove the choice. The rules (the list of the provider) are checked in main. */
export const modelSetSchema = z.strictObject({ provider: z.string().max(32), model: z.string().max(100).nullable() });

/** Spaces of any kind, line breaks, control and invisible format characters. */
const FORBIDDEN_CHARS = /[\s\p{Z}\p{Cc}\p{Cf}]/u;

/**
 * The rules for a new value. Returns a message for the owner, or undefined when the value is fine.
 * The message never contains the value (or a part of it).
 */
export function checkConnectionValue(id: ConnectionId, value: string): string | undefined {
  if (value === '') return 'Значение пустое';
  if (value.length > MAX_SECRET_CHARS) return `Слишком длинное значение (не больше ${MAX_SECRET_CHARS} символов)`;
  if (FORBIDDEN_CHARS.test(value)) return 'В значении не должно быть пробелов, переводов строк и управляющих символов';
  if (id === 'gemini_proxy') {
    try {
      parseProxyUrl(value);
    } catch {
      return 'Неверный адрес прокси: ожидается http://host:port или http://user:pass@host:port';
    }
    return undefined;
  }
  if (value.length < MIN_KEY_CHARS) return 'Слишком короткий ключ';
  return undefined;
}

/** What the window may show of a key: the dots and, for a key of 16 characters or more, the last 4 (a short key would give away too much). */
export function maskSecret(value: string): string {
  if (value === '') return '';
  return value.length >= 16 ? `••••${value.slice(-4)}` : '••••';
}

/** One line of the window. There is no field for the value on purpose: it never goes back to the page. */
export interface ConnectionRow {
  id: ConnectionId;
  label: string;
  set: boolean;
  /** Where the value in use comes from. The environment is stronger than the keyring. */
  source: 'env' | 'keyring' | 'none';
  /** The keyring holds a value (it may be hidden by the environment). */
  inKeyring: boolean;
  canReplace: boolean;
  canRemove: boolean;
  /** "••••" and the last 4 characters of a key in use (only "••••" for a short one). Never the key; none for the proxy and for a value that is not set. */
  mask?: string;
  /** Why the line cannot be changed, or another short hint. */
  note?: string;
}

/** none: nothing waits; after_request: the agent takes it when the current request ends; after_continue: after "Продолжить". */
export type ApplyState = 'none' | 'after_request' | 'after_continue';

export interface ConnectionsPanel {
  rows: ConnectionRow[];
  apply: ApplyState;
}

export type ProbeVerdict = 'ok' | 'slow' | 'fail';

/** The answer of a live check. No address, login, password or key in it. */
export interface ProbeResult {
  target: ProbeTarget;
  verdict: ProbeVerdict;
  /** Time of the answer; missing when there was none. */
  ms?: number;
  reason: string;
  viaProxy: boolean;
  /** DeepSeek / OpenRouter after a good check: the model names the provider lists (plain names only, at most 200). */
  models?: string[];
  /** Why there is no list, when the check was good but the list could not be had. */
  modelsNote?: string;
}
