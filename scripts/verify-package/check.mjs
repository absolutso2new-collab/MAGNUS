// Checks the built package without installing it. Run: npm run dist:dir (or npm run dist) and then npm run dist:verify
//  - the content of app.asar: no tests, docs, .git, keys, databases, logs, sources (rules.mjs);
//  - the native modules are outside the archive (app.asar.unpacked);
//  - the fuses of Magnus.exe, all eight (fuses.mjs): RunAsNode, NODE_OPTIONS and --inspect off, archive integrity on, only the archive is loaded;
//  - Magnus.exe has the name, the version of package.json and the icon of assets\icon.ico (exe-info.ps1).
// Reads files only. Starts one PowerShell to read the properties of the exe. Nothing is installed or run from the package.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findFuseProblems } from './fuses.mjs';
import { findForbiddenEntries } from './rules.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const require = createRequire(import.meta.url);
const unpacked = path.join(root, 'release', 'win-unpacked');
const asarFile = path.join(unpacked, 'resources', 'app.asar');
const exe = path.join(unpacked, 'Magnus.exe');
const problems = [];

if (!existsSync(asarFile) || !existsSync(exe)) {
  console.error('REFUSED: release\\win-unpacked is missing. Run npm run dist:dir first.');
  process.exit(3);
}

const asar = require('@electron/asar');
const entries = asar.listPackage(asarFile);
problems.push(...findForbiddenEntries(entries));

// the fuses of the exe: the program cannot be turned into a plain Node by an environment variable, and only the signed-by-hash archive is loaded
const { getCurrentFuseWire } = require('@electron/fuses');
try {
  const wire = await getCurrentFuseWire(exe);
  problems.push(...findFuseProblems(wire));
} catch (e) {
  problems.push(`could not read the fuses of the exe: ${String(e?.message ?? e).slice(0, 200)}`);
}

const unpackedModules = path.join(unpacked, 'resources', 'app.asar.unpacked', 'node_modules');
for (const rel of [path.join('@libsql', 'win32-x64-msvc'), path.join('@napi-rs', 'keyring-win32-x64-msvc')]) {
  if (!existsSync(path.join(unpackedModules, rel))) problems.push(`native module is not unpacked: ${rel}`);
}

const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const info = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(here, 'exe-info.ps1'), '-Exe', exe, '-Icon', path.join(root, 'assets', 'icon.ico'), '-ElectronExe', path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe')], { encoding: 'utf8' });
let exeInfo;
try {
  exeInfo = JSON.parse(info.stdout);
} catch {
  problems.push(`could not read the properties of the exe: ${(info.stderr || info.stdout).slice(0, 300)}`);
}
if (exeInfo) {
  if (exeInfo.productName !== 'Magnus') problems.push(`exe product name is "${exeInfo.productName}", expected Magnus`);
  if (!String(exeInfo.fileVersion).startsWith(pkg.version)) problems.push(`exe version is "${exeInfo.fileVersion}", expected ${pkg.version}`);
  if (!(exeInfo.iconDiffFromAssets <= 25)) problems.push(`the icon of the exe differs from assets\icon.ico (mean difference ${exeInfo.iconDiffFromAssets} of 255)`);
  if (exeInfo.iconDiffFromElectron !== undefined && !(exeInfo.iconDiffFromElectron > 25)) problems.push('the icon of the exe is the default icon of Electron');
}

console.log(JSON.stringify({ entries: entries.length, exe: exeInfo, problems }, null, 2));
process.exit(problems.length === 0 ? 0 : 1);
