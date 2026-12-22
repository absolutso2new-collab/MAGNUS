/**
 * The single place where providers, paths and limits are configured.
 * Everything comes from environment variables with safe defaults. The result holds no secrets
 * except the plain list `secrets`, which exists only to be handed to the log scrubbers.
 */
import path from 'node:path';
import { isOff } from './env-flags.js';
import { CLOUD_PRESETS } from './provider-presets.js';
import { ceilingFromEnv } from '../security/limits.js';
import type { Permissions } from '../security/permissions.js';

type Env = Record<string, string | undefined>;

export interface ConfiguredProvider {
  id: string;
  kind: 'cloud' | 'local';
  model: string;
}

export interface MagnusConfig {
  projectRoot: string;
  sandboxDir: string;
  docsDir: string;
  logsDir: string;
  backupDir: string;
  storageUrl: string;
  cloudEnabled: boolean;
  providers: ConfiguredProvider[];
  skipped: { id: string; reason: string }[];
  /** tools: "json" = our structured protocol of actions (default), "native" = the tool calling of Ollama itself. */
  ollama: { host: string; model: string; numCtx: number; think: boolean; tools: 'json' | 'native' };
  permissions: Permissions;
  approvalTtlMs: number;
  sweepIntervalMs: number;
  maxSteps: number;
  maxTokens: number;
  maxRunMs: number;
  secrets: string[];
}

/** The model names of the providers that need consent are plain names (letters, digits and . _ : / ~ -). */
const MODEL_NAME_RE = /^[A-Za-z0-9._:/~-]{1,100}$/;
const CLOUD_NEEDS_CONSENT = new Set(CLOUD_PRESETS.filter((p) => p.needsConsent).map((p) => p.id));

const CLOUD: Record<string, { keyEnv: string; modelEnv: string; defaultModel: string }> = Object.fromEntries(
  CLOUD_PRESETS.map((p) => [p.id, { keyEnv: p.keyName, modelEnv: p.modelEnv, defaultModel: p.defaultModel }]),
);

/** Provisional order: the owner decides the real one after the connectivity check (MAGNUS_PROVIDER_ORDER). */
const DEFAULT_ORDER = ['gemini', 'groq', 'deepseek', 'openrouter', 'ollama'];
const LOCAL_ID = 'ollama';
export const LEGACY_FALLBACK_MODEL = 'reecdev/qwen3.5-lowvram:9b';

const isOn = (v: string | undefined) => v !== undefined && ['1', 'true', 'on', 'yes'].includes(v.trim().toLowerCase());

function normalizeHost(raw: string | undefined): string {
  let h = (raw ?? 'http://127.0.0.1:11434').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(h)) h = `http://${h}`;
  return h.replace('//0.0.0.0', '//127.0.0.1');
}

/** The "local" model must be on this computer: a private request never leaves it. */
function assertLoopbackHost(host: string): void {
  let hostname: string;
  try {
    const u = new URL(host);
    hostname = u.hostname;
    if (u.username !== '' || u.password !== '') throw new Error('credentials');
  } catch {
    throw new Error('OLLAMA_HOST is not a valid address (expected http://127.0.0.1:11434)');
  }
  const local = hostname === 'localhost' || hostname === '[::1]' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname);
  if (!local) throw new Error('OLLAMA_HOST must point to this computer (localhost, 127.x.x.x or ::1): a private request must never leave it');
}

function parseNumCtx(raw: string | undefined): number {
  if (raw === undefined || raw === '') return 20_480;
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || n < 1024 || n > 131_072) {
    throw new Error(`OLLAMA_NUM_CTX must be an integer from 1024 to 131072, got "${raw}"`);
  }
  return n;
}

function parseOllamaTools(raw: string | undefined): 'json' | 'native' {
  const v = (raw ?? 'json').trim().toLowerCase();
  if (v === 'json' || v === 'native') return v;
  throw new Error(`OLLAMA_TOOLS must be "json" or "native", got "${raw}"`);
}

export function loadConfig(env: Env, projectRoot: string): MagnusConfig {
  const order = [
    ...new Set(
      (env.MAGNUS_PROVIDER_ORDER ?? DEFAULT_ORDER.join(','))
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
  for (const id of order) {
    if (id !== LOCAL_ID && !Object.hasOwn(CLOUD, id)) {
      throw new Error(`Unknown provider "${id}" in MAGNUS_PROVIDER_ORDER (known: ${[...Object.keys(CLOUD), LOCAL_ID].join(', ')})`);
    }
  }
  // the local model is always present and always last (the guaranteed fallback), wherever the variable puts it
  order.splice(0, order.length, ...order.filter((id) => id !== LOCAL_ID), LOCAL_ID);

  const ollama = {
    host: ((h) => (assertLoopbackHost(h), h))(normalizeHost(env.OLLAMA_HOST)),
    // The application always passes OLLAMA_MODEL (empty = no model, R1): a fresh install connects nothing by itself. The fallback
    // name is only for callers that give no value at all (tests, `mastra dev`).
    model: env.OLLAMA_MODEL ?? LEGACY_FALLBACK_MODEL,
    numCtx: parseNumCtx(env.OLLAMA_NUM_CTX),
    think: isOn(env.MAGNUS_THINK),
    tools: parseOllamaTools(env.OLLAMA_TOOLS),
  };

  const providers: ConfiguredProvider[] = [];
  const skipped: { id: string; reason: string }[] = [];
  const secrets: string[] = [];
  for (const id of order) {
    if (id === LOCAL_ID) {
      if (ollama.model === '') skipped.push({ id, reason: 'no OLLAMA_MODEL' });
      else providers.push({ id, kind: 'local', model: ollama.model });
      continue;
    }
    const meta = CLOUD[id]!;
    const key = env[meta.keyEnv];
    if (!key) {
      skipped.push({ id, reason: `no ${meta.keyEnv}` });
      continue;
    }
    secrets.push(key);
    const model = env[meta.modelEnv] || meta.defaultModel;
    // no default model, or a name with unusual characters (it would go into a request): the provider is left out
    if (model === '' || (CLOUD_NEEDS_CONSENT.has(id) && !MODEL_NAME_RE.test(model))) {
      skipped.push({ id, reason: `no ${meta.modelEnv}` }); // no default model: the owner has to choose one
      continue;
    }
    providers.push({ id, kind: 'cloud', model });
  }
  if (env.TELEGRAM_BOT_TOKEN) secrets.push(env.TELEGRAM_BOT_TOKEN);

  const ceiling = ceilingFromEnv(env); // throws if MAGNUS_MAX_STEPS is outside 15..25

  const logsDir = path.join(projectRoot, 'logs');
  return {
    projectRoot,
    sandboxDir: path.join(projectRoot, 'sandbox'),
    docsDir: path.join(projectRoot, 'docs'),
    logsDir,
    backupDir: path.join(logsDir, 'backups'),
    storageUrl: `file:${path.join(projectRoot, '.mastra', 'mastra.db').replace(/\\/g, '/')}`,
    cloudEnabled: !isOff(env.MAGNUS_CLOUD),
    providers,
    skipped,
    ollama,
    permissions: { readFiles: !isOff(env.MAGNUS_ALLOW_READ), writeFiles: !isOff(env.MAGNUS_ALLOW_WRITE) },
    approvalTtlMs: 5 * 60_000,
    sweepIntervalMs: 60_000,
    maxSteps: ceiling.steps,
    maxTokens: ceiling.tokens,
    maxRunMs: ceiling.totalMs,
    secrets,
  };
}
