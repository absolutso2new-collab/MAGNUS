import { describe, expect, it, vi } from 'vitest';
import { assertSafeLaunch, findForbiddenLaunchArgs } from '../src/app/main/launch-guard.js';

// Audit 2, N12: NODE_OPTIONS that load files or certificates are refused, and ELECTRON_RUN_AS_NODE is refused even in the dev mode.

const EXE = ['electron.exe', '.'];
const PLAIN: Record<string, string | undefined> = { PATH: 'C:\\Windows' };
const launch = (env: Record<string, string | undefined>) => {
  const exit = vi.fn();
  const ok = assertSafeLaunch({ argv: EXE, env, log: { error: vi.fn() }, exit });
  return { ok, exit };
};

describe('NODE_OPTIONS that load files or certificates', () => {
  for (const opt of ['--env-file=C:\\x\\.env', '--env-file=a.env', '--env-file a.env', '--env-file-if-exists=a.env', '--openssl-config=o.cnf', '--use-openssl-ca', '--max-old-space-size=4096 --env-file=x']) {
    it(`${opt} is refused in a plain run`, () => {
      expect(findForbiddenLaunchArgs(EXE, { ...PLAIN, NODE_OPTIONS: opt })).toContain('NODE_OPTIONS');
    });
  }
  it('a harmless memory option is still fine', () => {
    expect(findForbiddenLaunchArgs(EXE, { ...PLAIN, NODE_OPTIONS: '--max-old-space-size=4096' })).toEqual([]);
  });
});

describe('ELECTRON_EXTRA_LAUNCH_ARGS', () => {
  it('is refused in a plain run whatever its value', () => {
    expect(findForbiddenLaunchArgs(EXE, { ...PLAIN, ELECTRON_EXTRA_LAUNCH_ARGS: '--no-sandbox' })).toContain('ELECTRON_EXTRA_LAUNCH_ARGS');
    expect(findForbiddenLaunchArgs(EXE, { ...PLAIN, ELECTRON_EXTRA_LAUNCH_ARGS: 'x' })).toContain('ELECTRON_EXTRA_LAUNCH_ARGS');
  });
  for (const dev of [{ MAGNUS_DEVTOOLS: '1' }, { ELECTRON_RENDERER_URL: 'http://localhost:5173' }]) {
    it(`is refused even with ${Object.keys(dev)[0]}`, () => {
      const r = launch({ ...dev, ELECTRON_EXTRA_LAUNCH_ARGS: '--remote-debugging-port=9223' });
      expect(r.ok).toBe(false);
      expect(r.exit).toHaveBeenCalledWith(1);
    });
  }
  it('an empty value counts as not set', () => {
    expect(findForbiddenLaunchArgs(EXE, { ...PLAIN, ELECTRON_EXTRA_LAUNCH_ARGS: '' })).toEqual([]);
  });
});

describe('ELECTRON_RUN_AS_NODE in the dev mode', () => {
  for (const dev of [{ MAGNUS_DEVTOOLS: '1' }, { ELECTRON_RENDERER_URL: 'http://localhost:5173' }]) {
    it(`is refused with ${Object.keys(dev)[0]}`, () => {
      const r = launch({ ...dev, ELECTRON_RUN_AS_NODE: '1' });
      expect(r.ok).toBe(false);
      expect(r.exit).toHaveBeenCalledWith(1);
    });
    it(`the dev mode ${Object.keys(dev)[0]} alone still starts`, () => {
      expect(launch(dev).ok).toBe(true);
    });
  }
});
