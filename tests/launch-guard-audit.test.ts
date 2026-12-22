import { describe, expect, it, vi } from 'vitest';
import { assertSafeLaunch, devServerUrlOf, findForbiddenLaunchArgs, isDevMode } from '../src/app/main/launch-guard.js';

// Audit L2: the guard looked only at "--name"; Chromium on Windows also takes "-name" and "/name", and the list of
// bad switches was incomplete. Audit L3: any ELECTRON_RENDERER_URL turned on the dev mode.

const EXE = ['C:/MAGNUS/node_modules/electron/dist/electron.exe', '.'];
const PLAIN: Record<string, string | undefined> = { PATH: 'C:/Windows' };

describe('L2: every switch is refused in a plain run, whatever its prefix', () => {
  const names = ['remote-debugging-port=9222', 'ignore-certificate-errors', 'proxy-server=http://x:1', 'host-resolver-rules=MAP * 1.2.3.4', 'user-data-dir=C:/x', 'load-extension=C:/e', 'allow-file-access-from-files', 'inspect=9229', 'no-sandbox', 'some-unknown-switch'];
  for (const n of names) {
    for (const prefix of ['--', '-', '/']) {
      it(`${prefix}${n}`, () => {
        const found = findForbiddenLaunchArgs([...EXE, `${prefix}${n}`], PLAIN);
        expect(found).toEqual([`--${n.split('=')[0]}`]);
      });
    }
  }
  it('values are never reported', () => {
    expect(JSON.stringify(findForbiddenLaunchArgs([...EXE, '-remote-debugging-port=9222'], PLAIN))).not.toContain('9222');
  });
  it('ordinary arguments are fine: the program, the app folder, a path, a bare "--"', () => {
    expect(findForbiddenLaunchArgs([...EXE, 'C:/Users/me/a.txt', 'C:/x/y', '--'], PLAIN)).toEqual([]);
  });
  it('the guard does not run in dev mode', () => {
    const exit = vi.fn();
    expect(assertSafeLaunch({ argv: [...EXE, '--some-unknown-switch'], env: { ELECTRON_RENDERER_URL: 'http://localhost:5173' }, log: { error: vi.fn() }, exit })).toBe(true);
    expect(exit).not.toHaveBeenCalled();
  });
});

describe('L3: only a local dev server URL turns on the dev mode', () => {
  for (const ok of ['http://localhost:5173', 'http://127.0.0.1:5173', 'http://[::1]:5173', 'http://localhost:5173/']) {
    it(`accepts ${ok}`, () => {
      expect(devServerUrlOf({ ELECTRON_RENDERER_URL: ok })).toBeDefined();
      expect(isDevMode({ ELECTRON_RENDERER_URL: ok })).toBe(true);
    });
  }
  for (const bad of ['https://evil.example/x', 'http://evil.example:5173', 'http://localhost.evil.example:5173', 'http://user:pw@localhost:5173', 'file:///C:/x/index.html', 'javascript:alert(1)', 'magnus://app', 'localhost:5173', 'http://127.0.0.1.evil.example']) {
    it(`does not accept ${bad}`, () => {
      expect(devServerUrlOf({ ELECTRON_RENDERER_URL: bad })).toBeUndefined();
      expect(isDevMode({ ELECTRON_RENDERER_URL: bad })).toBe(false);
    });
    it(`a plain run with ELECTRON_RENDERER_URL=${bad} is refused`, () => {
      const exit = vi.fn();
      expect(assertSafeLaunch({ argv: EXE, env: { ELECTRON_RENDERER_URL: bad }, log: { error: vi.fn() }, exit })).toBe(false);
      expect(exit).toHaveBeenCalledWith(1);
    });
  }
  it('an empty value is the same as not set', () => {
    expect(devServerUrlOf({ ELECTRON_RENDERER_URL: '' })).toBeUndefined();
    expect(findForbiddenLaunchArgs(EXE, { ELECTRON_RENDERER_URL: '' })).toEqual([]);
  });
  it('MAGNUS_DEVTOOLS=1 still turns it on', () => {
    expect(isDevMode({ MAGNUS_DEVTOOLS: '1' })).toBe(true);
  });
});
