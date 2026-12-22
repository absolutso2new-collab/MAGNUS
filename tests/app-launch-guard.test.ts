import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { assertSafeLaunch, findForbiddenLaunchArgs, isDevMode } from '../src/app/main/launch-guard.js';

const EXE = ['C:\\MAGNUS\\node_modules\\electron\\dist\\electron.exe', '.'];

/** The environment of a plain `npm run app:start` (electron-vite preview): no dev signal at all. */
const PLAIN: Record<string, string | undefined> = { PATH: 'C:\\Windows' };
/** What `electron-vite dev` sets, and the explicit developer switch. */
const DEV_SERVER: Record<string, string | undefined> = { ELECTRON_RENDERER_URL: 'http://localhost:5173' };
const DEV_FLAG: Record<string, string | undefined> = { MAGNUS_DEVTOOLS: '1' };

describe('findForbiddenLaunchArgs', () => {
  for (const arg of [
    '--remote-debugging-port=9223',
    '--remote-debugging-port',
    '--remote-debugging-pipe',
    '--remote-debugging-address=0.0.0.0',
    '--remote-allow-origins=*',
    '--inspect',
    '--inspect=9229',
    '--inspect-brk',
    '--inspect-brk=9229',
    '--inspect-port=9229',
    '--debug-port=5858',
    '--js-flags=--expose-gc',
    '--no-sandbox',
    '--disable-web-security',
    '--allow-running-insecure-content',
    '--disable-site-isolation-trials',
    '--disable-gpu-sandbox',
    '--REMOTE-DEBUGGING-PORT=1',
  ]) {
    it(`rejects ${arg} in a plain run`, () => {
      expect(findForbiddenLaunchArgs([...EXE, arg], PLAIN)).not.toEqual([]);
    });
  }

  it('a forbidden argument anywhere in the list is found, with the order kept and values never reported', () => {
    const found = findForbiddenLaunchArgs([...EXE, '--inspect=9229', 'x', '--remote-debugging-port=9223'], PLAIN);
    expect(found).toEqual(['--inspect', '--remote-debugging-port']);
    expect(JSON.stringify(found)).not.toMatch(/9229|9223/);
  });

  it('rejects dangerous environment variables', () => {
    expect(findForbiddenLaunchArgs(EXE, { ...PLAIN, NODE_OPTIONS: '--inspect' })).toEqual(['NODE_OPTIONS']);
    expect(findForbiddenLaunchArgs(EXE, { ...PLAIN, ELECTRON_RUN_AS_NODE: '1' })).toEqual(['ELECTRON_RUN_AS_NODE']);
    expect(findForbiddenLaunchArgs(EXE, { ...PLAIN, NODE_OPTIONS: '' })).toEqual([]);
  });

  it('a harmless NODE_OPTIONS (memory size) does not block the start, but debugging and code-loading options do', () => {
    expect(findForbiddenLaunchArgs(EXE, { ...PLAIN, NODE_OPTIONS: '--max-old-space-size=4096' })).toEqual([]);
    for (const bad of ['--inspect-brk', '--max-old-space-size=4096 --inspect', '--require C:\evil.js', '-r evil.js', '--import file:///evil.mjs', '--loader x', '--experimental-loader x', '--debug']) {
      expect(findForbiddenLaunchArgs(EXE, { ...PLAIN, NODE_OPTIONS: bad }), bad).toEqual(['NODE_OPTIONS']);
    }
  });

  it('accepts a normal start', () => {
    expect(findForbiddenLaunchArgs(EXE, PLAIN)).toEqual([]);
    expect(findForbiddenLaunchArgs(['C:\\Program Files\\Magnus\\magnus.exe'], PLAIN)).toEqual([]);
  });

  it('does not mistake ordinary values for flags', () => {
    expect(findForbiddenLaunchArgs([...EXE, 'C:\\inspect\\notes.txt', 'remote-debugging-port'], PLAIN)).toEqual([]);
  });
});

describe('isDevMode: only an explicit developer signal counts', () => {
  it('a plain run (npm run app:start) is not dev mode', () => {
    expect(isDevMode(PLAIN)).toBe(false);
  });
  it('electron-vite dev (renderer URL) and MAGNUS_DEVTOOLS=1 are dev mode', () => {
    expect(isDevMode(DEV_SERVER)).toBe(true);
    expect(isDevMode(DEV_FLAG)).toBe(true);
  });
  for (const value of ['0', '', 'true', 'yes', ' 1', 'on']) {
    it(`MAGNUS_DEVTOOLS=${JSON.stringify(value)} is NOT dev mode (only the exact value 1)`, () => {
      expect(isDevMode({ MAGNUS_DEVTOOLS: value })).toBe(false);
    });
  }
  it('an empty renderer URL is not dev mode', () => {
    expect(isDevMode({ ELECTRON_RENDERER_URL: '' })).toBe(false);
  });
});

describe('assertSafeLaunch', () => {
  const run = (argv: string[], env: Record<string, string | undefined>) => {
    const exit = vi.fn();
    const log = { error: vi.fn() };
    assertSafeLaunch({ argv, env, log, exit });
    return { exit, log };
  };

  it('a plain run with a forbidden argument is refused: logged (names only) and the process exits with an error', () => {
    const { exit, log } = run([...EXE, '--remote-debugging-port=9223'], PLAIN);
    expect(exit).toHaveBeenCalledWith(1);
    expect(assertSafeLaunch({ argv: [...EXE, '--inspect'], env: PLAIN, log: { error: vi.fn() }, exit: vi.fn() })).toBe(false);
    expect(log.error).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(log.error.mock.calls);
    expect(logged).toContain('--remote-debugging-port');
    expect(logged).not.toContain('9223');
  });

  it('the same argument is allowed only in an explicit dev mode', () => {
    expect(run([...EXE, '--remote-debugging-port=9223'], DEV_SERVER).exit).not.toHaveBeenCalled();
    expect(run([...EXE, '--remote-debugging-port=9223'], DEV_FLAG).exit).not.toHaveBeenCalled();
  });

  it('reports a safe launch as true (main starts the app only then)', () => {
    const ok = (argv: string[], env: Record<string, string | undefined>) => assertSafeLaunch({ argv, env, log: { error: vi.fn() }, exit: vi.fn() });
    expect(ok(EXE, PLAIN)).toBe(true);
    expect(ok([...EXE, '--inspect'], DEV_FLAG)).toBe(true);
  });

  it('a normal start does nothing', () => {
    const { exit, log } = run(EXE, PLAIN);
    expect(exit).not.toHaveBeenCalled();
    expect(log.error).not.toHaveBeenCalled();
  });
});

describe('the way the app is started in this project', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> };
  const mainSource = readFileSync('src/app/main/index.ts', 'utf8');

  it('npm run app:start (the normal run) sets no dev signal and passes no forbidden argument', () => {
    const start = pkg.scripts['app:start']!;
    expect(start).not.toMatch(/MAGNUS_DEVTOOLS|ELECTRON_RENDERER_URL/);
    expect(findForbiddenLaunchArgs(start.split(/\s+/), PLAIN)).toEqual([]);
    expect(start).toContain('electron-vite preview');
    expect(start).not.toContain('electron-vite dev');
  });

  it('only app:dev starts the dev server', () => {
    const withDev = Object.entries(pkg.scripts).filter(([, v]) => /electron-vite dev/.test(v)).map(([k]) => k);
    expect(withDev).toEqual(['app:dev']);
  });

  it('the main process checks the launch before anything else is set up', () => {
    const guard = mainSource.indexOf('assertSafeLaunch(');
    expect(guard).toBeGreaterThan(-1);
    for (const later of ['ensureSingleInstance(', 'whenReady(', 'new BrowserWindow(', 'registerIpc(', 'utilityProcess.fork']) {
      expect(guard, later).toBeLessThan(mainSource.indexOf(later));
    }
  });

  it('the result of the guard really gates the start (no bypass such as "true ||")', () => {
    expect(mainSource).toMatch(/const launchIsSafe = assertSafeLaunch\(/);
    expect(mainSource).toMatch(/if \(launchIsSafe && ensureSingleInstance\(/);
    expect(mainSource).not.toMatch(/true\s*\|\|\s*assertSafeLaunch|launchIsSafe\s*=\s*true/);
  });

  it('the main process decides "dev" only through isDevMode (no second, looser check)', () => {
    expect(mainSource).not.toMatch(/process\.env\[?['"]MAGNUS_DEVTOOLS['"]\]?/);
  });
});
