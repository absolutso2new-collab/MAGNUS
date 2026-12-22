import { presetKeyNames, presetModelEnvNames } from '../../config/provider-presets.js';
import { redact } from '../../core/redact.js';

type Env = Record<string, string | undefined>;

/** Secrets that travel to the agent process in the init message only, never in the environment. */
export const SECRET_NAMES: readonly string[] = [...presetKeyNames(), 'MAGNUS_GEMINI_PROXY'];

const SECRET_NAME = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|PROXY|AUTH|CRED/i;

/** The only variables the agent process gets from its parent: what Windows and Node need to run. */
const RUNTIME_VARS = new Set(
  [
    'PATH',
    'PATHEXT',
    'SYSTEMROOT',
    'WINDIR',
    'COMSPEC',
    'TEMP',
    'TMP',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'PROGRAMDATA',
    'PROGRAMFILES',
    'PROGRAMFILES(X86)',
    'HOMEDRIVE',
    'HOMEPATH',
    'USERNAME',
    'COMPUTERNAME',
    'OS',
    'PROCESSOR_ARCHITECTURE',
    'NUMBER_OF_PROCESSORS',
  ].map((n) => n.toUpperCase()),
);

/** Environment of the agent process: an allowlist, so no key, token or proxy variable of the parent is inherited. */
export function buildChildEnv(parent: Env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(parent)) {
    if (value === undefined) continue;
    if (RUNTIME_VARS.has(name.toUpperCase()) && !SECRET_NAME.test(name)) out[name] = value;
  }
  return out;
}

/** Non-secret settings (MAGNUS_*, OLLAMA_*, model names) that go to the agent in the init message. */
export function pickConfigEnv(parent: Env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(parent)) {
    if (value === undefined || SECRET_NAME.test(name)) continue;
    if (/^(MAGNUS_|OLLAMA_)/.test(name) || MODEL_ENV.includes(name)) out[name] = value;
  }
  return out;
}

/** The environment for Ollama when the owner presses "Запустить" (R3): what Windows needs plus its own OLLAMA_* settings; no secrets. */
export function ollamaStartEnv(parent: Env): Record<string, string> {
  const out = buildChildEnv(parent);
  for (const [name, value] of Object.entries(parent)) if (value !== undefined && /^OLLAMA_/.test(name) && !SECRET_NAME.test(name)) out[name] = value;
  return out;
}

const MODEL_ENV = presetModelEnvNames();

const MAX_CHILD_OUTPUT = 2000;

/** Output of the agent process (stdout/stderr) is scrubbed before it reaches any log. */
export function redactChildOutput(text: string, secrets: readonly (string | undefined)[]): string {
  const clean = redact(text, secrets);
  return clean.length > MAX_CHILD_OUTPUT ? `${clean.slice(0, MAX_CHILD_OUTPUT)}…[truncated]` : clean;
}
