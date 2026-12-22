// Screenshots of the real app window for the UI work. Run: npm run app:build && npm run app:ui-shot
//
// Safe by construction:
//  - the app runs from a TEMPORARY copy (its own data, logs, sandbox, userData): nothing of the owner is read or written;
//  - the Windows keyring is replaced by an empty in-memory one, no key is set in the environment, the cloud is off;
//  - MAGNUS_DEVTOOLS=1 is set inside the harness, never in your shell;
//  - it refuses to start while the owner's Magnus runs, and it checks afterwards that none of its processes is left.
// The capture code lives here only; src\ has none.
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
// where the pictures go: ui-shots (default) or, for the redesign, docs\ui-before / docs\ui-after (only these two are accepted)
const target = process.argv[2] ?? 'ui-shots';
// ui-after2 (the voice settings pictures) takes a second word: before or after (docs\ui-after2\before, docs\ui-after2\after)
const variant = process.argv[3];
if (!['ui-shots', 'ui-before', 'ui-after', 'ui-after2', 'ui-layout', 'ui-before3', 'ui-after3', 'ui-before3b', 'ui-after3b', 'ui-before7b', 'ui-after7b'].includes(target)) {
  console.error('REFUSED: the folder must be ui-shots, ui-before, ui-after, ui-after2, ui-layout, ui-before3, ui-after3, ui-before3b, ui-after3b, ui-before7b or ui-after7b');
  process.exit(3);
}
if (target === 'ui-after2' && !['before', 'after'].includes(variant ?? '')) {
  console.error('REFUSED: ui-after2 needs a second word: before or after');
  process.exit(3);
}
const shotsDir = target === 'ui-shots' ? path.join(root, 'ui-shots') : target === 'ui-after2' ? path.join(root, 'docs', 'ui-after2', variant) : path.join(root, 'docs', target);
const require = createRequire(import.meta.url);

const electronProcesses = () => {
  const out = execFileSync(
    'powershell',
    ['-NoProfile', '-Command', "Get-CimInstance Win32_Process -Filter \"Name='electron.exe'\" | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress"],
    { encoding: 'utf8' },
  ).trim();
  if (out === '') return [];
  const parsed = JSON.parse(out);
  return Array.isArray(parsed) ? parsed : [parsed];
};

// 1. the owner's Magnus must not be running (its hotkey and window would be in the way)
const rootLower = root.toLowerCase();
const owners = electronProcesses().filter((p) => {
  const c = (p.CommandLine ?? '').toLowerCase();
  return c.includes('roaming\\magnus') || (c.includes(rootLower) && !c.includes('--type='));
});
if (owners.length > 0) {
  console.error(`REFUSED: Magnus is running (pid ${owners.map((p) => p.ProcessId).join(', ')}). Close it and run again. Nothing was started.`);
  process.exit(3);
}

const electronExe = require('electron');
if (!existsSync(path.join(root, 'out', 'main', 'index.js'))) {
  console.error('REFUSED: out\\ is missing. Run npm run app:build first.');
  process.exit(3);
}

// 2. the temporary copy of the app
const temp = mkdtempSync(path.join(tmpdir(), 'magnus-ui-shot-'));
const junction = (target, link) => symlinkSync(target, link, 'junction');
const realModules = path.join(root, 'node_modules');
mkdirSync(path.join(temp, 'node_modules'), { recursive: true });
for (const entry of readdirSync(realModules, { withFileTypes: true })) {
  if (entry.name === '.bin' || entry.name === '.package-lock.json' || entry.name === '.cache') continue;
  const from = path.join(realModules, entry.name);
  if (entry.name.startsWith('@') && entry.isDirectory()) {
    mkdirSync(path.join(temp, 'node_modules', entry.name));
    for (const sub of readdirSync(from)) {
      if (entry.name === '@napi-rs' && sub.startsWith('keyring')) continue; // the real keyring is never reachable from the copy
      junction(path.join(from, sub), path.join(temp, 'node_modules', entry.name, sub));
    }
  } else {
    junction(from, path.join(temp, 'node_modules', entry.name));
  }
}
const fakeKeyring = path.join(temp, 'node_modules', '@napi-rs', 'keyring');
mkdirSync(fakeKeyring, { recursive: true });
writeFileSync(path.join(fakeKeyring, 'package.json'), JSON.stringify({ name: '@napi-rs/keyring', version: '0.0.0', type: 'module', main: 'index.js' }));
writeFileSync(
  path.join(fakeKeyring, 'index.js'),
  'const store = new Map();\nexport class Entry {\n  constructor(service, name) { this.k = service + "/" + name; }\n  getPassword() { return store.get(this.k) ?? null; }\n  setPassword(v) { store.set(this.k, v); }\n  deletePassword() { return store.delete(this.k); }\n}\n',
);
cpSync(path.join(root, 'out'), path.join(temp, 'out'), { recursive: true });
cpSync(path.join(root, 'assets'), path.join(temp, 'assets'), { recursive: true });
for (const d of ['docs', 'sandbox', 'data', 'logs', 'userdata']) mkdirSync(path.join(temp, d));
writeFileSync(path.join(temp, 'package.json'), JSON.stringify({ name: 'magnus', version: '0.0.0', type: 'module', main: 'ui-shot-main.cjs' }));
cpSync(path.join(here, 'harness.cjs'), path.join(temp, 'ui-shot-main.cjs'));
cpSync(path.join(here, 'layout-check.cjs'), path.join(temp, 'layout-check.cjs'));

// 3. test data for the history (clearly test data)
const seed = spawnSync(process.execPath, ['--import', 'tsx', path.join(here, 'seed.mts'), path.join(temp, 'data', 'state.db')], { cwd: root, encoding: 'utf8' });
if (seed.status !== 0) {
  console.error('seed failed:', seed.stderr || seed.stdout);
  rmSync(temp, { recursive: true, force: true });
  process.exit(4);
}

// 4. run the app
rmSync(shotsDir, { recursive: true, force: true });
mkdirSync(shotsDir, { recursive: true });
const keep = ['PATH', 'SystemRoot', 'windir', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'COMSPEC', 'PATHEXT', 'ProgramData', 'ProgramFiles', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS'];
const env = Object.fromEntries(keep.filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]]));
env.UISHOT_OUT = shotsDir;
env.UISHOT_STATES = target.endsWith('3b') ? '1' : '';
env.UISHOT_MODE = target === 'ui-before7b' || target === 'ui-after7b' ? 'top7b' : target === 'ui-before3' || target === 'ui-before3b' ? 'd3-before' : target === 'ui-after3' || target === 'ui-after3b' ? 'd3-after' : target === 'ui-after2' ? `voice-${variant}` : target === 'ui-layout' ? 'layout' : target === 'ui-before' ? 'before' : 'after';
env.UISHOT_USERDATA = path.join(temp, 'userdata');
const child = spawn(electronExe, [temp], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
child.stdout.on('data', (d) => (log += d));
child.stderr.on('data', (d) => (log += d));
const exitCode = await new Promise((resolve) => {
  const timer = setTimeout(() => {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F']);
    resolve('timeout');
  }, 330_000);
  child.on('exit', (code) => {
    clearTimeout(timer);
    resolve(code);
  });
});

// 5. nothing of ours may be left
await new Promise((r) => setTimeout(r, 1500));
let left = electronProcesses().filter((p) => (p.CommandLine ?? '').toLowerCase().includes(temp.toLowerCase()));
if (left.length > 0) {
  for (const p of left) spawnSync('taskkill', ['/PID', String(p.ProcessId), '/T', '/F']);
  await new Promise((r) => setTimeout(r, 1000));
  left = electronProcesses().filter((p) => (p.CommandLine ?? '').toLowerCase().includes(temp.toLowerCase()));
}
try {
  rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
} catch {
  // a junction target is never followed by rmSync; a locked file is cleaned by the system temp cleanup
}

const reportFile = path.join(shotsDir, 'report.json');
const report = existsSync(reportFile) ? JSON.parse(readFileSync(reportFile, 'utf8')) : undefined;
console.log(JSON.stringify({ exitCode, leftoverProcesses: left.length, shots: readdirSync(shotsDir).filter((f) => f.endsWith('.png')), failures: report?.failures ?? ['no report'], appOutput: log.trim().split('\n').slice(-8) }, null, 2));
process.exit(left.length === 0 && report && report.failures.length === 0 ? 0 : 1);
