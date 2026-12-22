import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openSettingsStore, type SettingsStore } from '../src/app/main/settings-store.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

let p: TmpProject;
let store: SettingsStore;
let log: { append: ReturnType<typeof vi.fn> };
const url = () => `file:${join(p.root, 'data', 'state.db').replace(/\\/g, '/')}`;
const open = () => openSettingsStore({ url: url(), actionLog: log as never });

beforeEach(async () => {
  p = makeTmpProject();
  log = { append: vi.fn() };
  store = await open();
});
afterEach(async () => {
  await store.close();
  try {
    p.cleanup();
  } catch {
    // libsql keeps the file handle until garbage collection on Windows
  }
});

describe('raw values (used for the permissions)', () => {
  it('returns undefined for a missing key and the stored text otherwise, also after a restart', async () => {
    expect(await store.getRaw('perm_write')).toBeUndefined();
    await store.setRaw('perm_write', 'true');
    await store.close();
    store = await open();
    expect(await store.getRaw('perm_write')).toBe('true');
  });
});

describe('private mode setting', () => {
  it('is ON at the first start (nothing stored yet)', async () => {
    expect(await store.getPrivate()).toBe(true);
  });

  it('remembers the last state, also after a restart', async () => {
    await store.setPrivate(false);
    expect(await store.getPrivate()).toBe(false);
    await store.close();
    store = await open();
    expect(await store.getPrivate()).toBe(false);
    await store.setPrivate(true);
    await store.close();
    store = await open();
    expect(await store.getPrivate()).toBe(true);
  });

  it('a damaged stored value means ON (the safe side)', async () => {
    await store.setRaw('private_mode', 'maybe');
    expect(await store.getPrivate()).toBe(true);
    await store.setRaw('private_mode', '');
    expect(await store.getPrivate()).toBe(true);
    await store.setRaw('private_mode', 'False');
    expect(await store.getPrivate()).toBe(true);
  });

  it('if the store cannot be read, the answer is ON', async () => {
    await store.close();
    expect(await store.getPrivate()).toBe(true);
  });

  it('only a real boolean can be saved', async () => {
    await expect(store.setPrivate('false' as never)).rejects.toThrow();
    await expect(store.setPrivate(0 as never)).rejects.toThrow();
    expect(await store.getPrivate()).toBe(true);
  });

  it('every real change goes to the actions journal, an unchanged value does not', async () => {
    await store.setPrivate(false);
    expect(log.append).toHaveBeenCalledWith(expect.objectContaining({ tool: 'setting:private_mode', args: { value: false } }));
    log.append.mockClear();
    await store.setPrivate(false);
    expect(log.append).not.toHaveBeenCalled();
    await store.setPrivate(true);
    expect(log.append).toHaveBeenCalledWith(expect.objectContaining({ tool: 'setting:private_mode', args: { value: true } }));
  });

  it('the first change from the default (ON) to OFF is journaled too', async () => {
    await store.setPrivate(false);
    expect(log.append).toHaveBeenCalledTimes(1);
  });
});
