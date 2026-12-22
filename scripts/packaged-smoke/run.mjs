// Starts the PACKAGED app (release\win-unpacked) and checks it, without installing anything. Run: npm run dist:dir && npm run dist:smoke
//
// Safe by construction (same ideas as scripts\ui-shot):
//  - it works on a TEMPORARY copy of the package with its own userData folder: nothing of the owner is read or written;
//  - in the copy app.asar is unpacked, the Windows keyring module is replaced by an empty in-memory one (the real keyring is never
//    reachable), and app.asar is packed again, so the app still runs from an archive as the installed one does;
//  - no key is set in the environment, the cloud is off, MAGNUS_DEVTOOLS is NOT set (the start is a normal one);
//  - it refuses to start while any Magnus runs, and it checks afterwards that none of its processes is left.
// Phase 1: a normal start, checks of the window, CSP, preload, the agent and where the data goes. Phase 2: a start with a forbidden
// switch, which the launch guard must refuse with exit code 1.
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const require = createRequire(import.meta.url);
const asar = require('@electron/asar');
const source = path.join(root, 'release', 'win-unpacked');

const processes = () => {
  const out = execFileSync(
    'powershell',
    ['-NoProfile', '-Command', "Get-CimInstance Win32_Process | Where-Object { $_.Name -in 'Magnus.exe','electron.exe' } | Select-Object ProcessId,Name,ExecutablePath,CommandLine | ConvertTo-Json -Compress"],
    { encoding: 'utf8' },
  ).trim();
  if (out === '') return [];
  const parsed = JSON.parse(out);
  return Array.isArray(parsed) ? parsed : [parsed];
};

// 1. no Magnus of the owner may run (the single-instance lock, the hotkey and the window would be in the way)
const rootLower = root.toLowerCase();
const running = processes().filter((p) => {
  const c = (p.CommandLine ?? '').toLowerCase();
  return p.Name === 'Magnus.exe' || c.includes('roaming\\magnus') || (c.includes(rootLower) && !c.includes('--type='));
});
if (running.length > 0) {
  console.error(`REFUSED: Magnus is running (pid ${running.map((p) => p.ProcessId).join(', ')}). Close it and run again. Nothing was started.`);
  process.exit(3);
}
if (!existsSync(path.join(source, 'Magnus.exe')) || !existsSync(path.join(source, 'resources', 'app.asar'))) {
  console.error('REFUSED: release\\win-unpacked is missing. Run npm run dist:dir first.');
  process.exit(3);
}

// 2. the temporary copy with the repacked archive
const temp = mkdtempSync(path.join(tmpdir(), 'magnus-packaged-smoke-'));
const appDir = path.join(temp, 'app');
cpSync(source, appDir, { recursive: true });
const resources = path.join(appDir, 'resources');
const extracted = path.join(temp, 'extracted');
asar.extractAll(path.join(resources, 'app.asar'), extracted);
rmSync(path.join(resources, 'app.asar'), { force: true });
rmSync(path.join(resources, 'app.asar.unpacked'), { recursive: true, force: true });
// the fake keyring (CommonJS: the agent imports it as a named export)
writeFileSync(
  path.join(extracted, 'node_modules', '@napi-rs', 'keyring', 'index.js'),
  'const store = new Map();\nclass Entry {\n  constructor(service, name) { this.k = service + "/" + name; }\n  getPassword() { return store.get(this.k) ?? null; }\n  setPassword(v) { store.set(this.k, v); }\n  deletePassword() { return store.delete(this.k); }\n}\nexports.Entry = Entry;\n',
);
cpSync(path.join(here, 'harness.cjs'), path.join(extracted, 'packaged-smoke-main.cjs'));
const pkgFile = path.join(extracted, 'package.json');
const pkg = JSON.parse(readFileSync(pkgFile, 'utf8'));
pkg.main = 'packaged-smoke-main.cjs';
writeFileSync(pkgFile, JSON.stringify(pkg));
await asar.createPackageWithOptions(extracted, path.join(resources, 'app.asar'), { unpack: '*.node' });
rmSync(extracted, { recursive: true, force: true });
// the archive of this temporary copy was repacked (the harness and the fake keyring are inside), so its hash no longer matches the one the build embedded:
// the integrity check is switched off in THIS COPY only. RunAsNode off and OnlyLoadAppFromAsar on stay as built, and dist:verify checks all three in the real exe.
const { flipFuses, FuseVersion, FuseV1Options } = require('@electron/fuses');
await flipFuses(path.join(appDir, 'Magnus.exe'), { version: FuseVersion.V1, resetAdHocDarwinSignature: false, [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: false });

const keep = ['PATH', 'SystemRoot', 'windir', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'COMSPEC', 'PATHEXT', 'ProgramData', 'ProgramFiles', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS'];
const baseEnv = Object.fromEntries(keep.filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]]));
const outDir = path.join(temp, 'out');
mkdirSync(outDir);

async function launch(phase, extraArgs, timeoutMs) {
  const userData = path.join(temp, `userdata-${phase}`);
  mkdirSync(userData);
  const child = spawn(path.join(appDir, 'Magnus.exe'), extraArgs, { env: { ...baseEnv, SMOKE_OUT: outDir, SMOKE_USERDATA: userData, SMOKE_PHASE: phase }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  const code = await new Promise((resolve) => {
    const timer = setTimeout(() => {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F']);
      resolve('timeout');
    }, timeoutMs);
    child.on('exit', (c) => {
      clearTimeout(timer);
      resolve(c);
    });
  });
  return { code, userData, log: log.trim().split('\n').slice(-6) };
}

const readReport = (phase) => {
  const f = path.join(outDir, `report-${phase}.json`);
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : undefined;
};
const failures = [];

// 3. phase 1: a normal start
const normal = await launch('run', [], 90_000);
const normalReport = readReport('run');
if (normal.code !== 0) failures.push(`normal start: exit code ${normal.code}`);
if (!normalReport) failures.push('normal start: no report');
else failures.push(...normalReport.failures.map((f) => `normal start: ${f}`));

// 4. phase 2: a forbidden switch must stop the start (the launch guard of the real main process)
const guarded = await launch('guard', ['--remote-debugging-port=9'], 30_000);
if (guarded.code !== 1) failures.push(`launch guard: exit code ${guarded.code}, expected 1`);
let guardLog = '';
const guardLogDir = path.join(guarded.userData, 'logs');
if (existsSync(guardLogDir)) for (const f of readdirSync(guardLogDir)) guardLog += readFileSync(path.join(guardLogDir, f), 'utf8');
if (!/launch refused/.test(guardLog)) failures.push('launch guard: no "launch refused" line in the log');
if (/remote-debugging-port=9/.test(guardLog) && /"found":\[[^\]]*9/.test(guardLog)) failures.push('launch guard: the value of the switch is in the log');

// 5. nothing of ours may be left
await new Promise((r) => setTimeout(r, 1500));
const ours = () => processes().filter((p) => (p.ExecutablePath ?? '').toLowerCase().startsWith(appDir.toLowerCase()));
let left = ours();
if (left.length > 0) {
  for (const p of left) spawnSync('taskkill', ['/PID', String(p.ProcessId), '/T', '/F']);
  await new Promise((r) => setTimeout(r, 1000));
  left = ours();
}
if (left.length > 0) failures.push(`${left.length} process(es) left after the run`);
const summary = { normal: { exitCode: normal.code, facts: normalReport?.facts, output: normal.log }, guard: { exitCode: guarded.code, log: guardLog.split('\n').filter((l) => /launch refused/.test(l)).map((l) => l.slice(0, 300)) }, failures };
try {
  rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
} catch {
  // a locked file is cleaned by the system temp cleanup
}
console.log(JSON.stringify(summary, null, 2));
process.exit(failures.length === 0 ? 0 : 1);
