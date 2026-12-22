import { presetKeyNames } from '../../../config/provider-presets.js';
import { SECRET_NAMES } from '../child-env.js';

type Env = Record<string, string | undefined>;

/** Variables of the app that a program started by the agent never gets, by name. */
const MAGNUS_ONLY = /^(MAGNUS_|ELECTRON_|VITE_|NODE_OPTIONS$)/i;

/**
 * The environment of everything the agent starts: the owner's own variables are there, the keys of Magnus are not,
 * neither by name nor by value (a key copied under another name is found by its value).
 */
export function buildShellEnv(parent: Env, opts: { secretNames?: readonly string[]; secretValues: readonly (string | undefined)[] }): Record<string, string> {
  const names = new Set([...SECRET_NAMES, ...presetKeyNames(), ...(opts.secretNames ?? [])].map((n) => n.toUpperCase()));
  const values = opts.secretValues.filter((v): v is string => typeof v === 'string' && v.length >= 6);
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(parent)) {
    if (value === undefined || names.has(name.toUpperCase()) || MAGNUS_ONLY.test(name)) continue;
    if (values.some((v) => value.includes(v))) continue;
    out[name] = value;
  }
  return out;
}
