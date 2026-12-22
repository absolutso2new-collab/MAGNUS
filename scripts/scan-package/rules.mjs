// R1: rules to find anything of the owner (or of the build computer) in the built package. Pure: text in, findings out.
// Nothing about the owner is written in this file: the names to look for (user name, computer name, git name and e-mail) are
// read from the computer that builds, at run time, by scan.mjs.

const KEY_PATTERNS = [
  ['Google API key', /AIza[0-9A-Za-z_-]{35}/],
  ['Groq key', /gsk_[A-Za-z0-9]{20,}/],
  ['secret key "sk-"', /\bsk-[A-Za-z0-9][A-Za-z0-9_-]{24,}/],
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{30,}/],
  ['Slack token', /\bxox[baprs]-[A-Za-z0-9-]{10,}/],
  ['AWS key', /\bAKIA[0-9A-Z]{16}\b/],
  ['Telegram bot token', /\b\d{8,10}:AA[A-Za-z0-9_-]{33}\b/],
  ['private key block', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
];

/** An address with a login and a password in it (a proxy of somebody): scheme://user:pass@host */
const CREDENTIAL_URL = /\b[a-z][a-z0-9+.-]{1,12}:\/\/([^\s:@/'"`]+):([^\s@/'"`]+)@[^\s/'"`]+/gi;
const PLACEHOLDER_WORD = /^(login|user|username|name|логин|password|pass|pwd|пароль|secret|x{3,}|\*+|<.*>|\{.*\}|\$.*)$/i;

/** C:\Users\<name>\ or C:/Users/<name>/ with a real-looking name. */
const USER_PATH = /[A-Za-z]:[\\/]{1,2}Users[\\/]{1,2}([^\\/\s"'`<>|*?:]+)/g;
const PLACEHOLDER_USER = /^(public|default|default user|all users|user|users|name|username|имя|имя_пользователя|you|friend|owner|%username%|\$env|\$\{.*|<.*|\{.*|\.\.\.|x|\*|john|jane|example|test)$/i;

/** The folder of the project on the machine of the owner. The default working folder of the agent is a different name and is fine. */
const PROJECT_PATH = /[A-Za-z]:[\\/]{1,2}MAGNUS(?![A-Za-z0-9_-])/;

/**
 * @param {string} rel path inside the package
 * @param {string} text
 * @param {{ terms: string[]; strict: boolean }} ctx strict = our own files (all rules); not strict = third-party code (keys and private keys only)
 * @returns {{ file: string; rule: string; line: number }[]}
 */
export function scanText(rel, text, ctx) {
  const found = [];
  const lines = text.split('\n');
  const add = (rule, i) => found.push({ file: rel, rule, line: i + 1 });
  lines.forEach((line, i) => {
    if (line.length > 20000) line = line.slice(0, 20000);
    for (const [name, re] of KEY_PATTERNS) if (re.test(line)) add(`key: ${name}`, i);
    if (!ctx.strict) return;
    for (const m of line.matchAll(CREDENTIAL_URL)) if (!(PLACEHOLDER_WORD.test(m[1]) && PLACEHOLDER_WORD.test(m[2]))) add('address with a login and a password', i);
    for (const m of line.matchAll(USER_PATH)) if (!PLACEHOLDER_USER.test(m[1])) add(`personal path (user folder "${m[1].slice(0, 2)}…")`, i);
    if (PROJECT_PATH.test(line)) add('project folder of the build computer', i);
    const low = line.toLowerCase();
    for (const t of ctx.terms) if (t.length >= 4 && low.includes(t.toLowerCase())) add(`name of the build computer or its user ("${t.slice(0, 2)}…")`, i);
  });
  return found;
}

/** Files whose NAME already says that they are somebody's data. */
const DATA_FILE = /(^|\/)(state\.db|actions\.jsonl|agent-runs\.db|[^/]*\.(db|sqlite|jsonl|log|key|pem|pfx|kdbx|env)|\.env(\..*)?|credentials[^/]*|secrets[^/]*|elevate-(pending|ready)\.json|claude-code-settings\.json)$/i;

/** @param {string[]} entries paths inside the package, any slashes */
export function findDataFiles(entries) {
  const found = [];
  for (const e of entries) {
    const n = e.replaceAll('\\', '/').replace(/^\/+/, '');
    if (n === '' || n.startsWith('node_modules/') || n.includes('/node_modules/')) continue;
    if (DATA_FILE.test(n)) found.push({ file: n, rule: 'a data or key file', line: 0 });
  }
  return found;
}

/** Third-party code is looked at for keys only; our own files and the archive root get every rule. */
export const isOurs = (rel) => {
  const n = rel.replaceAll('\\', '/').replace(/^\/+/, '');
  return !(n.startsWith('node_modules/') || n.includes('/node_modules/'));
};

/** Text files only: by the extension. */
export const isTextFile = (rel) => /\.(js|cjs|mjs|json|html|css|txt|md|yml|yaml|ps1|svg|map|d\.ts|nsh|xml|config|ini|toml)$/i.test(rel);

/** Names read from the build computer: they must not be in the package. Short or common ones are dropped. */
export function cleanTerms(candidates) {
  const COMMON = new Set(['user', 'users', 'admin', 'administrator', 'test', 'root', 'default', 'public', 'windows', 'system', 'owner', 'build', 'runner', 'magnus', 'computer', 'desktop', 'laptop']);
  return [...new Set(candidates.map((t) => String(t ?? '').trim()).filter((t) => t.length >= 4 && !COMMON.has(t.toLowerCase())))];
}
