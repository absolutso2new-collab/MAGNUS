import { createHash } from 'node:crypto';
import path from 'node:path';
import { forbiddenNameIn } from './zones.js';

/**
 * What a cloud model must not get: files that hold secrets by their name, and secret-looking values inside any text.
 * A safety net, not a guarantee: patterns do not catch everything. Used for everything that may reach a cloud model.
 */
export const SECRET_HIDDEN = '[секрет скрыт]';

const SECRET_NAMES = [
  /^credentials?(\.[a-z0-9]+)*$/,
  /^secrets?(\.[a-z0-9]+)*$/,
  /^wallet(\.[a-z0-9]+)*$/,
  /^seed(\.(txt|json|phrase|bak|dat))?$/,
  /^(mnemonic|recovery-?phrase)(\.[a-z0-9]+)*$/,
  // F15: files that hold secrets by what they are
  /^[\w.-]+\.env$/,
  /^web\.config$/,
  /^appsettings(\.[\w-]+)*\.json$/,
  /^wp-config\.php$/,
  /^\.htpasswd$/,
  /^unattend\.xml$/,
  /^[\w. -]+\.rdp$/,
  /^consolehost_history\.txt$/,
  /^\.(bash|zsh|psql|mysql|python)_history$/,
  /^\.pgpass$/,
  /^cookies(\.sqlite)?$/,
  /^local state$/,
  /^tdata$/,
];

/** True for a path whose name says it holds secrets. `.git` is forbidden for the file tools but is not a secret by itself. */
export function isSecretFile(p: string): boolean {
  const named = forbiddenNameIn(path.resolve(p));
  if (named !== undefined && named !== '".git"') return true;
  const base = path.win32.basename(p).toLowerCase();
  return SECRET_NAMES.some((re) => re.test(base));
}

const WHOLE: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{10,}/gi,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bAIza[0-9A-Za-z_-]{20,}/g,
  /\bgsk_[A-Za-z0-9]{16,}/g,
  /\b(?:ghp|gho|ghs|ghu|github_pat)_[A-Za-z0-9_]{20,}/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /\bbot\d{6,}:[0-9A-Za-z_-]{20,}/g,
  /\b\d{6,}:[0-9A-Za-z_-]{30,}/g,
];
/** "password: value", "API_KEY=value", "пароль = value": the name stays, the value goes. */
const ASSIGNED = /((?:[A-Za-z0-9_-]*(?:password|passwd|pwd|secret|token|api[_ -]?key|access[_ -]?key|private[_ -]?key|client[_ -]?secret)[A-Za-z0-9_-]*|пароль|токен|секрет|ключ)["']?\s*[:=]\s*["']?)([^\s"',;]{6,})/gi;
/**
 * F15: the same for names that are one WORD of a longer name: DB_PASS, AUTH, COOKIE, SESSION, CREDENTIALS, CONNECTION_STRING.
 * The word must stand alone between _ or - (or the edge), so "author", "bypass", "compass" and "Authentic" stay.
 */
const ASSIGNED_WORD = /((?<![A-Za-z0-9])(?:[A-Za-z0-9]+[_-])*(?:pass|auth|cookie|session|credentials?|authorization|connection[_-]?string)(?:[_-][A-Za-z0-9]+)*["']?\s*[:=]\s*["']?)([^\s"',;]{6,})/gi;
/** F15: a connection string holds the whole login inside it: the value goes to the end of the line. */
const CONN_STRING = /((?<![A-Za-z0-9])(?:[A-Za-z0-9]+[_-])*connection[_-]?string(?:[_-][A-Za-z0-9]+)*["']?\s*[:=]\s*["']?)([^\r\n"']{6,})/gi;
/** F15: an upper-case name with KEY as a part: STRIPE_KEY=..., AWS_KEY_ID=... (a lower-case "key" is far too common a word). */
const ASSIGNED_KEY = /((?<![A-Za-z0-9])(?:[A-Z0-9]+_)*KEY(?:_[A-Z0-9]+)*["']?\s*[:=]\s*["']?)([^\s"',;]{6,})/g;
/** F15: the output of "gci env:" and similar tables: a secret name, two or more spaces, the value. */
const TABLE_ROW = /^(\s*[A-Za-z0-9_.-]*(?:password|passwd|pwd|secret|token|api[_-]?key|pass|auth|credential|cookie)[A-Za-z0-9_.-]*)(\s{2,})(\S{4,})\s*$/gim;
/** F15: XML values. */
const XML_TAG = /(<([A-Za-z0-9_.-]*(?:password|passwd|pwd|secret|token|api-?key|pass|auth|credential|connection-?string)[A-Za-z0-9_.-]*)>)([^<]{3,})(<\/)/gi;
const XML_ADD = /(\bkey\s*=\s*"[^"]*(?:password|passwd|pwd|secret|token|api-?key|pass|auth|credential|connection-?string)[^"]*"\s+value\s*=\s*")([^"]+)(")/gi;
/** F15: secrets in the arguments of a command. */
const ARG_FORMS: readonly RegExp[] = [
  /(\bmysql\w*\b[^\n]*?\s-p)(\S{3,})/gi,
  /(\s-u\s+[^\s:]+:)([^\s]{3,})/g,
  /(--?password[= ]\s*)(\S{3,})/gi,
  /(\bAuthorization:\s*(?:Basic|Bearer|Token)\s+)(\S{6,})/gi,
];
/** F15: a long hex value right after a word that says it is a secret. Hex without such a word (a commit id) stays. */
const KEYWORD_HEX = /(\b(?:key|secret|token|password|passwd)\b[^\n]{0,24}?[\s:="']+)([0-9a-fA-F]{40,})/gi;
const URL_LOGIN = /(?<=[a-z][a-z0-9+.-]*:\/\/)[^\s:@/]+:[^\s@/]+(?=@)/gi;
/** A long run with small letters, capitals and digits together. Plain hex (commit ids, hashes) does not count. */
const LONG_RUN = /[A-Za-z0-9+/_-]{32,}={0,2}/g;
const TOKENISH = /[A-Za-z0-9_\-+/=.:~!@#$%^&*]{8,}/g;

export const hashSecret = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

export function filterSecrets(text: string, opts: { known?: readonly (string | undefined)[]; knownHashes?: ReadonlySet<string> } = {}): string {
  let out = text;
  for (const s of opts.known ?? []) if (s && s.length >= 6) out = out.split(s).join(SECRET_HIDDEN);
  if (opts.knownHashes && opts.knownHashes.size > 0) {
    out = out.replace(TOKENISH, (t) => (opts.knownHashes!.has(hashSecret(t)) ? SECRET_HIDDEN : t));
  }
  for (const re of WHOLE) out = out.replace(re, SECRET_HIDDEN);
  out = out.replace(URL_LOGIN, SECRET_HIDDEN);
  out = out.replace(ASSIGNED, (_m, name: string) => `${name}${SECRET_HIDDEN}`);
  out = out.replace(CONN_STRING, (_m, name: string) => `${name}${SECRET_HIDDEN}`);
  out = out.replace(ASSIGNED_WORD, (_m, name: string) => `${name}${SECRET_HIDDEN}`);
  out = out.replace(ASSIGNED_KEY, (_m, name: string) => `${name}${SECRET_HIDDEN}`);
  out = out.replace(TABLE_ROW, (_m, name: string, gap: string) => `${name}${gap}${SECRET_HIDDEN}`);
  out = out.replace(XML_TAG, (_m, open: string, _n: string, _v: string, close: string) => `${open}${SECRET_HIDDEN}${close}`);
  out = out.replace(XML_ADD, (_m, head: string, _v: string, tail: string) => `${head}${SECRET_HIDDEN}${tail}`);
  for (const re of ARG_FORMS) out = out.replace(re, (_m, head: string) => `${head}${SECRET_HIDDEN}`);
  out = out.replace(KEYWORD_HEX, (_m, head: string) => `${head}${SECRET_HIDDEN}`);
  return out.replace(LONG_RUN, (m) => (/[a-z]/.test(m) && /[A-Z]/.test(m) && /\d/.test(m) ? SECRET_HIDDEN : m));
}

/** True if the text contains something shaped like a key or a token of the well-known families (no "long run" guess: ordinary ids pass). */
export function looksLikeKey(text: string): boolean {
  return WHOLE.some((re) => new RegExp(re.source, re.flags.replace('g', '')).test(text));
}
