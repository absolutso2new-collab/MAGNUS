import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createModelChoiceService } from '../src/app/main/model-choice-service.js';
import { registerIpc } from '../src/app/main/ipc.js';
import { openSettingsStore, type SettingsStore } from '../src/app/main/settings-store.js';
import { CH, INVOKE_CHANNELS } from '../src/app/shared/channels.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

let p: TmpProject;
let settings: SettingsStore;
const audit = vi.fn();
const url = () => `file:${join(p.root, 'state.db').split(String.fromCharCode(92)).join('/')}`;

beforeEach(async () => {
  p = makeTmpProject();
  audit.mockClear();
  settings = await openSettingsStore({ url: url(), actionLog: { append: vi.fn() } });
});
afterEach(async () => {
  await settings.close();
  try {
    p.cleanup();
  } catch {
    // libsql keeps the file handle until garbage collection on Windows
  }
});

const service = (lists: Record<string, string[]> = {}) => createModelChoiceService({ settings, actionLog: { append: audit }, lists: () => lists });

describe('the owner removes a model from the list', () => {
  it('a model can be hidden and then comes back with "restore"; the state tells which are hidden', async () => {
    const c = service();
    await c.load();
    expect((await c.state()).hidden).toEqual({});
    expect((await c.hide('groq', 'llama-3.1-8b-instant')).hidden).toEqual({ groq: ['llama-3.1-8b-instant'] });
    expect((await c.hide('groq', 'openai/gpt-oss-20b')).hidden).toEqual({ groq: ['llama-3.1-8b-instant', 'openai/gpt-oss-20b'] });
    expect((await c.hide('groq', 'openai/gpt-oss-20b')).hidden).toEqual({ groq: ['llama-3.1-8b-instant', 'openai/gpt-oss-20b'] });
    expect((await c.hide('groq', null)).hidden).toEqual({});
  });

  it('the model in use is not hidden: the one chosen, or the default when nothing is chosen', async () => {
    const c = service();
    await c.load();
    await expect(c.hide('groq', 'openai/gpt-oss-120b')).rejects.toThrow(/уже используется/);
    await c.set('groq', 'llama-3.3-70b-versatile');
    await expect(c.hide('groq', 'llama-3.3-70b-versatile')).rejects.toThrow(/уже используется/);
    expect((await c.hide('groq', 'openai/gpt-oss-120b')).hidden).toEqual({ groq: ['openai/gpt-oss-120b'] });
    expect((await c.state()).chosen).toEqual({ groq: 'llama-3.3-70b-versatile' });
  });

  it('a hidden model cannot be chosen by a message that skips the window', async () => {
    const c = service();
    await c.load();
    await c.hide('groq', 'llama-3.1-8b-instant');
    await expect(c.set('groq', 'llama-3.1-8b-instant')).rejects.toThrow(/убрана из списка/);
    await c.hide('groq', null);
    expect((await c.set('groq', 'llama-3.1-8b-instant')).chosen).toEqual({ groq: 'llama-3.1-8b-instant' });
  });

  it('only a provider with a choice and a plain name; nothing is written for a refused call', async () => {
    const c = service();
    await c.load();
    for (const provider of ['ollama', 'nope', '__proto__']) await expect(c.hide(provider, 'x'), provider).rejects.toBeTruthy();
    for (const bad of ['', 'a b', 'x'.repeat(101), '<x>', 'a\nb']) await expect(c.hide('groq', bad), JSON.stringify(bad)).rejects.toBeTruthy();
    expect((await c.state()).hidden).toEqual({});
    expect(audit).not.toHaveBeenCalled();
  });

  it('is kept in the settings: the next start reads it; a damaged value means nothing is hidden', async () => {
    const a = service();
    await a.load();
    await a.hide('gemini', 'gemini-3.5-flash-lite');
    const b = service();
    await b.load();
    expect((await b.state()).hidden).toEqual({ gemini: ['gemini-3.5-flash-lite'] });
    await settings.setRaw('provider_models_hidden', '{not json');
    const c = service();
    await c.load();
    expect((await c.state()).hidden).toEqual({});
    await settings.setRaw('provider_models_hidden', JSON.stringify({ groq: [5, 'a b', 'ok-model'], nope: ['x'], __proto__: ['y'] }));
    const d = service();
    await d.load();
    expect((await d.state()).hidden).toEqual({ groq: ['ok-model'] });
  });

  it('writes a line to the action log with the names only', async () => {
    const c = service();
    await c.load();
    await c.hide('groq', 'llama-3.1-8b-instant');
    await c.hide('groq', null);
    expect(audit.mock.calls.map((x) => (x[0] as { tool: string; args: unknown }))).toEqual([
      expect.objectContaining({ tool: 'setting:provider_models_hidden_groq', args: { hide: 'llama-3.1-8b-instant' } }),
      expect.objectContaining({ tool: 'setting:provider_models_hidden_groq', args: { restore: true } }),
    ]);
  });
});

describe('the channel', () => {
  const WIN = { id: 'win' };
  const good = { sender: WIN, senderFrame: { url: 'magnus://app/index.html', parent: null } };
  const evil = { sender: { id: 'x' }, senderFrame: { url: 'magnus://app/index.html', parent: null } };

  it('is in the closed list, strict, and only for the chat window', async () => {
    expect(INVOKE_CHANNELS as readonly string[]).toContain(CH.modelsHide);
    const handlers = new Map<string, (e: any, payload: unknown) => Promise<any>>();
    const models = { state: vi.fn(), set: vi.fn(), hide: vi.fn(async () => ({ chosen: {}, lists: {}, known: {}, hidden: {} })) };
    registerIpc({
      ipcMain: { handle: (ch: string, fn: any) => void handlers.set(ch, fn) },
      trust: { getWebContents: () => WIN, origins: ['magnus://app'] },
      log: { error: vi.fn() },
      chat: {} as never, openExternal: vi.fn(), settings: {} as never, approvalWindow: { show: vi.fn() }, permissions: {} as never, limits: {} as never, kill: {} as never,
      connections: {} as never, logs: {} as never, access: {} as never, accessWindow: { show: vi.fn() }, memory: {} as never, consent: {} as never, usage: {} as never,
      models: models as never,
    } as never);
    const h = handlers.get(CH.modelsHide)!;
    expect((await h(good, { provider: 'groq', model: 'a' })).ok).toBe(true);
    expect(models.hide).toHaveBeenCalledWith('groq', 'a');
    expect((await h(good, { provider: 'groq', model: null })).ok).toBe(true);
    for (const payload of [{}, { provider: 'groq' }, { provider: 'groq', model: 5 }, { provider: 'groq', model: 'x'.repeat(101) }, { provider: 'groq', model: 'a', extra: 1 }]) {
      expect((await h(good, payload)).ok, JSON.stringify(payload)).toBe(false);
    }
    models.hide.mockClear();
    expect(await h(evil, { provider: 'groq', model: 'a' })).toEqual({ ok: false, error: 'forbidden' });
    expect(models.hide).not.toHaveBeenCalled();
  });
});
