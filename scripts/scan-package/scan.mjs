// R1: scans the built package (release\win-unpacked: app.asar and the resources next to it) for keys, tokens, addresses with a
// password, personal paths, and the names of the computer that built it (user, computer, git name and e-mail, read here at run time).
// Reads files only. Run: npm run dist:scan [-- --dir <folder>] [--extra <term> ...]. Exit code 1 if anything is found.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { hostname, userInfo } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanTerms, findDataFiles, isOurs, isTextFile, scanText } from './rules.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const require = createRequire(import.meta.url);

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};
const dir = path.resolve(root, flag('--dir') ?? path.join('release', 'win-unpacked'));
const extra = args.flatMap((a, i) => (args[i - 1] === '--extra' ? [a] : []));

const git = (key) => {
  try {
    return execFileSync('git', ['config', '--get', key], { encoding: 'utf8', cwd: root }).trim();
  } catch {
    return undefined;
  }
};
const terms = cleanTerms([userInfo().username, hostname(), git('user.name'), git('user.email'), git('user.email')?.split('@')[0], ...extra]);

if (!existsSync(dir)) {
  console.error(`REFUSED: ${dir} is missing. Build first (npm run dist:dir or npm run dist).`);
  process.exit(3);
}

const findings = [];
const MAX_TEXT = 8 * 1024 * 1024;

const asar = require('@electron/asar');
const asarFile = path.join(dir, 'resources', 'app.asar');
let asarEntries = [];
if (existsSync(asarFile)) {
  asarEntries = asar.listPackage(asarFile).map((e) => e.replaceAll('\\', '/').replace(/^\/+/, ''));
  findings.push(...findDataFiles(asarEntries));
  for (const rel of asarEntries) {
    if (!isTextFile(rel)) continue;
    let buf;
    try {
      buf = asar.extractFile(asarFile, rel);
    } catch {
      continue;
    }
    if (buf.length > MAX_TEXT) continue;
    findings.push(...scanText(`app.asar/${rel}`, buf.toString('utf8'), { terms, strict: isOurs(rel) }));
  }
}

function walk(d, rel = '') {
  for (const name of readdirSync(d)) {
    const full = path.join(d, name);
    const r = rel === '' ? name : `${rel}/${name}`;
    if (r === 'resources/app.asar') continue;
    const st = statSync(full);
    if (st.isDirectory()) {
      walk(full, r);
      continue;
    }
    findings.push(...findDataFiles([r]));
    if (!isTextFile(r) || st.size > MAX_TEXT) continue;
    findings.push(...scanText(r, readFileSync(full, 'utf8'), { terms, strict: true }));
  }
}
const unpackedModules = path.join(dir, 'resources', 'app.asar.unpacked');
walk(dir);
void unpackedModules;

const summary = {
  scanned: dir,
  asarEntries: asarEntries.length,
  termsChecked: terms.length,
  findings: findings.slice(0, 200),
  found: findings.length,
};
console.log(JSON.stringify(summary, null, 2));
process.exit(findings.length === 0 ? 0 : 1);
