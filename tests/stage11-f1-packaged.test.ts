import { describe, expect, it, vi } from 'vitest';
import { assertSafeLaunch, devServerUrlOf, findForbiddenLaunchArgs, isDevMode } from '../src/app/main/launch-guard.js';

// Audit F1: in the installed app (app.isPackaged) the dev-mode variables must do nothing: a local page must not
// become the approval or access window. The decision is made by the packaged flag, never by the environment.

const EXE = ['C:/Users/x/AppData/Local/Programs/Magnus/Magnus.exe'];
const DEV_URL = { ELECTRON_RENDERER_URL: 'http://127.0.0.1:8123' };

describe('F1: packaged app never runs in dev mode', () => {
  it('isDevMode is false when packaged, with either variable', () => {
    expect(isDevMode(DEV_URL, true)).toBe(false);
    expect(isDevMode({ MAGNUS_DEVTOOLS: '1' }, true)).toBe(false);
  });
  it('devServerUrlOf gives nothing when packaged', () => {
    expect(devServerUrlOf(DEV_URL, true)).toBeUndefined();
  });
  it('the unpackaged dev mode still works', () => {
    expect(isDevMode(DEV_URL, false)).toBe(true);
    expect(isDevMode({ MAGNUS_DEVTOOLS: '1' }, false)).toBe(true);
    expect(devServerUrlOf(DEV_URL, false)).toBe('http://127.0.0.1:8123');
  });
  it('a packaged launch with ELECTRON_RENDERER_URL (even a local one) is refused', () => {
    const exit = vi.fn();
    const log = { error: vi.fn() };
    expect(assertSafeLaunch({ argv: EXE, env: DEV_URL, log, exit, isPackaged: true })).toBe(false);
    expect(exit).toHaveBeenCalledWith(1);
  });
  it('a packaged launch with MAGNUS_DEVTOOLS is refused', () => {
    const exit = vi.fn();
    expect(assertSafeLaunch({ argv: EXE, env: { MAGNUS_DEVTOOLS: '1' }, log: { error: vi.fn() }, exit, isPackaged: true })).toBe(false);
    expect(exit).toHaveBeenCalledWith(1);
  });
  it('a packaged launch with switches that dev mode would allow is refused', () => {
    const exit = vi.fn();
    expect(assertSafeLaunch({ argv: [...EXE, '--remote-debugging-port=9222'], env: { MAGNUS_DEVTOOLS: '1' }, log: { error: vi.fn() }, exit, isPackaged: true })).toBe(false);
  });
  it('a clean packaged launch passes', () => {
    const exit = vi.fn();
    expect(assertSafeLaunch({ argv: EXE, env: { PATH: 'C:/Windows' }, log: { error: vi.fn() }, exit, isPackaged: true })).toBe(true);
    expect(exit).not.toHaveBeenCalled();
  });
  it('names (not values) are reported', () => {
    expect(findForbiddenLaunchArgs(EXE, { ...DEV_URL, MAGNUS_DEVTOOLS: '1' }, true)).toEqual(['ELECTRON_RENDERER_URL', 'MAGNUS_DEVTOOLS']);
  });
  it('NODE_OPTIONS inspect stays refused packaged and unpackaged', () => {
    expect(findForbiddenLaunchArgs(EXE, { NODE_OPTIONS: '--inspect-brk=9229' }, true)).toContain('NODE_OPTIONS');
    expect(findForbiddenLaunchArgs(EXE, { NODE_OPTIONS: '--inspect-brk=9229' }, false)).toContain('NODE_OPTIONS');
  });
});
