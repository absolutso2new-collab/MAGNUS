import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The app never starts itself again and never starts other programs from the main or agent code.
// If it starts again after "Выход", something outside the code does it (a wrapper, a launcher, a dev server).

const ROOT = join(__dirname, '..', 'src', 'app');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.(ts|tsx)$/.test(e.name) ? [p] : [];
  });
}
/** The code without comments, so that a comment about "relaunch" does not count. */
const code = (file: string): string =>
  readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');

const files = sources(ROOT);
/** A path inside src/app with forward slashes, the same text on every system. */
const rel = (f: string): string => f.slice(ROOT.length).split('\\').join('/');

describe('the app code does not restart or start anything by itself', () => {
  it('finds the source files', () => {
    expect(files.length).toBeGreaterThan(20);
  });

  // Stage 5 (voice): ONE file may start a program: the local recogniser (whisper-cli.exe), only through execFile with a fixed
  // argument list, never a shell. Everything else still starts nothing.
  // Stage 6: the second one is the MCP launcher (spawn without a shell, and taskkill to stop the tree): see the test below.
  // Stage 8: the third one is the host of the computer tools (the terminal of the agent and programs): see the test below.
  const PROGRAM_STARTERS = ['/main/voice-adapter.ts', '/main/mcp/process.ts', '/main/computer/process-host.ts'];
  for (const [name, pattern] of [
    ['app.relaunch', /\bapp\.relaunch\b/],
    ['child_process', /child_process/],
    ['exec/spawn of a program', /\b(execSync|execFileSync|execFile|spawnSync)\s*\(|(?<![.\w])exec\s*\(/],
  ] as const) {
    it(`no ${name} (except the local recogniser)`, () => {
      const hits = files.filter((f) => pattern.test(code(f))).map(rel).filter((f) => !(name !== 'app.relaunch' && PROGRAM_STARTERS.includes(f)));
      expect(hits).toEqual([]);
    });
  }

  it('the host of the computer tools: one spawn without a shell, every other program through one execFile', () => {
    const src = code(files.find((f) => rel(f) === '/main/computer/process-host.ts')!);
    expect(src.match(/=\s*spawn\(/g)).toHaveLength(1);
    expect(src).toMatch(/shell:\s*false/);
    expect(src).not.toMatch(/shell\s*:\s*true|\bexec\s*\(|execSync|spawnSync|execFileSync/);
    expect(src.match(/execFile\(/g)).toHaveLength(1);
  });

  it('the MCP launcher and the host of the computer tools are the only places that spawn: one spawn without a shell, taskkill through execFile with fixed arguments', () => {
    const only = files.filter((f) => /(?<![.\w])spawn\s*\(/.test(code(f))).map(rel).sort();
    expect(only).toEqual(['/main/computer/process-host.ts', '/main/mcp/process.ts']);
    const src = code(files.find((f) => rel(f) === '/main/mcp/process.ts')!);
    expect(src.match(/\bspawn\(/g)).toHaveLength(1);
    expect(src).toMatch(/shell:\s*false/);
    expect(src).not.toMatch(/shell\s*:\s*true|\bexec\s*\(|execSync|spawnSync|execFileSync/);
    expect(src.match(/execFile\(/g)).toHaveLength(1);
    expect(src).toContain("'taskkill'");
  });

  // Stage 12 (the owner's order): the quick tool open_path opens a file or a folder as a double click does. One call, in one place,
  // handed to the computer service, which decides (level, permissions, the boundaries of Magnus, the owner or the mode "Авто").
  it('shell.openPath is used in one place only: the quick tools of the computer', () => {
    expect(files.filter((f) => /shell\.openPath\b/.test(code(f))).map(rel)).toEqual(['/main/index.ts']);
    expect(code(files.find((f) => rel(f) === '/main/index.ts')!).match(/shell\.openPath\b/g)).toHaveLength(1);
  });

  it('the recogniser is started only by execFile (no shell, no spawn, no exec) and only once, with the program of tools/whisper', () => {
    const src = code(files.find((f) => rel(f) === '/main/voice-adapter.ts')!);
    expect(src.match(/execFile\(/g)).toHaveLength(1);
    expect(src).not.toMatch(/shell\s*:\s*true|\bspawn(Sync)?\s*\(|\bexec(Sync)?\s*\(|execFileSync/);
    expect(src).toContain("'whisper-cli.exe'");
  });

  // Stage 5: the owner's switch "Запускать вместе с Windows" (off by default). The login item is touched in exactly one file,
  // only from the service that the owner's switch calls; nothing else in the code registers the app for the start of Windows.
  it('the login item (autostart) is touched only by the autostart service, and only in its set()', () => {
    expect(files.filter((f) => /setLoginItemSettings/.test(code(f))).map(rel)).toEqual(['/main/autostart-service.ts']);
    const svc = code(files.find((f) => rel(f) === '/main/autostart-service.ts')!);
    expect(svc.match(/setLoginItemSettings\(\{/g)).toHaveLength(1);
    expect(svc.indexOf('setLoginItemSettings({')).toBeGreaterThan(svc.indexOf('async set('));
  });

  it('the only child process is the agent: utilityProcess.fork is called in exactly one place', () => {
    const hits = files.flatMap((f) => (code(f).match(/utilityProcess\.fork\s*\(/g) ?? []).map(() => rel(f)));
    expect(hits).toEqual(['/main/index.ts']);
  });

  it('app.exit is called only with the code of a refused launch or with 1 after a failed start', () => {
    const calls = files.flatMap((f) => (code(f).match(/app\.exit\s*\([^)]*\)/g) ?? []).map((c) => `${rel(f)}: ${c.replace(/\s+/g, '')}`));
    expect(calls.sort()).toEqual(['/main/index.ts: app.exit(1)', '/main/index.ts: app.exit(code)']);
  });

  it('app.quit is called only by the tray exit (lifecycle) and by a second instance that did not get the lock', () => {
    const calls = files.flatMap((f) => (code(f).match(/\bapp\.quit\s*\(\s*\)/g) ?? []).map(() => rel(f)));
    expect(calls.sort()).toEqual(['/main/index.ts', '/main/single-instance.ts']);
  });

  it('a second instance only quits itself and shows the first window: it does not start or restart the first', () => {
    const src = code(join(ROOT, 'main', 'single-instance.ts'));
    expect(src).toMatch(/requestSingleInstanceLock/);
    expect(src).toMatch(/second-instance/);
    expect(src).not.toMatch(/relaunch|spawn|fork|exit\(/);
  });
});
