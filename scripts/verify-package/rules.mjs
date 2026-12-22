// Rules for the content of app.asar (pure, tested by tests/verify-package-rules.test.ts). Returns a list of problems; empty = clean.

const TOP_ALLOWED = new Set(['package.json', 'out', 'assets', 'node_modules']);
const SECRET_FILE = /(^|\/)(\.env(\..*)?|[^/]*\.(key|pem|db|sqlite|db-wal|db-shm))$/i;
const GIT_DIR = /(^|\/)\.git(\/|$)/i;
const REQUIRED = [
  ['out/main/index.js', 'main process (out/main/index.js)'],
  ['out/main/agent.js', 'agent (out/main/agent.js)'],
  ['out/preload/index.cjs', 'preload (out/preload/index.cjs)'],
  ['out/renderer/index.html', 'renderer (out/renderer/index.html)'],
  ['assets/icon.ico', 'icon (assets/icon.ico)'],
];

/** @param {string[]} entries paths inside the archive, any slashes */
export function findForbiddenEntries(entries) {
  const problems = [];
  const norm = entries.map((e) => e.replaceAll('\\', '/').replace(/^\/+/, '').toLowerCase());
  const seenTop = new Set();
  for (const e of norm) {
    if (e === '') continue;
    const top = e.split('/')[0];
    if (!TOP_ALLOWED.has(top) && !seenTop.has(top)) {
      seenTop.add(top);
      problems.push(`not allowed at the top of the package: ${top}`);
    }
    if (SECRET_FILE.test(e)) problems.push(`key, database or environment file in the package: ${e}`);
    if (GIT_DIR.test(e)) problems.push(`git folder in the package: ${e}`);
  }
  const set = new Set(norm);
  for (const [file, label] of REQUIRED) if (!set.has(file)) problems.push(`missing: ${label}`);
  return problems;
}
