import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Reproducible mutation check (audit F23). Usage: node scripts/mutate/run.mjs scripts/mutate/stage11.json [id ...]
// Each entry: { id, file, find, replace, tests: [..] }. The file is changed, the listed tests must FAIL (mutation killed),
// the file is always restored. Exit code 1 if any mutation survived or could not be applied.
// Line endings of "find" and "replace" follow the file (LF or CRLF).

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const specFile = process.argv[2];
if (!specFile) {
  console.error('usage: node scripts/mutate/run.mjs <spec.json> [id ...]');
  process.exit(2);
}
const only = new Set(process.argv.slice(3));
const specs = JSON.parse(readFileSync(path.resolve(root, specFile), 'utf8')).filter((m) => only.size === 0 || only.has(m.id));
const vitest = path.join(root, 'node_modules', 'vitest', 'vitest.mjs');
const CRLF = String.fromCharCode(13, 10);
const LF = String.fromCharCode(10);
const toEol = (text, eol) => text.split(CRLF).join(LF).split(LF).join(eol);

let bad = 0;
for (const m of specs) {
  const file = path.resolve(root, m.file);
  const original = readFileSync(file, 'utf8');
  const eol = original.includes(CRLF) ? CRLF : LF;
  const find = toEol(m.find, eol);
  const replacement = toEol(m.replace, eol);
  const count = original.split(find).length - 1;
  if (count !== 1) {
    console.log(`${m.id}: NOT APPLIED (found ${count} times)`);
    bad++;
    continue;
  }
  try {
    writeFileSync(file, original.replace(find, () => replacement));
    const r = spawnSync(process.execPath, [vitest, 'run', ...m.tests], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const killed = r.status !== 0;
    console.log(`${m.id}: ${killed ? 'KILLED' : 'SURVIVED'}`);
    if (!killed) bad++;
  } finally {
    writeFileSync(file, original);
  }
}
process.exit(bad === 0 ? 0 : 1);
