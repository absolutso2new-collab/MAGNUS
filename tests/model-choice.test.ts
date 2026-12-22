import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConnectionError, createConnectionsService } from '../src/app/main/connections-service.js';
import { createModelChoiceService } from '../src/app/main/model-choice-service.js';
import { registerIpc } from '../src/app/main/ipc.js';
import { openSettingsStore, type SettingsStore } from '../src/app/main/settings-store.js';
import { CH, INVOKE_CHANNELS } from '../src/app/shared/channels.js';
import type { ProbeResult } from '../src/app/shared/connections.js';
import { loadConfig } from '../src/config/providers.js';
import { createEnvKeyStore, type KeyStore } from '../src/security/key-store.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

// P8: the choice of the model of DeepSeek and OpenRouter, the gates of the live checks, the channels.

const KEY = 'sk-live-FAKEKEY-1234567890abcdef';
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

const choice = (lists: Record<string, string[]> = {}, onChange = vi.fn()) => createModelChoiceService({ settings, actionLog: { append: audit }, lists: () => lists, onChange });

describe('the choice of the model', () => {
  it('DeepSeek: a known model can be chosen at once, a model from the list of the last check too; OpenRouter only from the list', async () => {
    const c = choice({ deepseek: ['deepseek-flash', 'deepseek-v4-pro', 'x-new'], openrouter: ['openai/model-a'] });
    await c.load();
    expect(await c.set('deepseek', 'deepseek-v4-pro')).toMatchObject({ chosen: { deepseek: 'deepseek-v4-pro' } });
    expect(await c.set('deepseek', 'x-new')).toMatchObject({ chosen: { deepseek: 'x-new' } });
    expect(await c.set('openrouter', 'openai/model-a')).toMatchObject({ chosen: { deepseek: 'x-new', openrouter: 'openai/model-a' } });
    expect(audit.mock.calls.map((c) => (c[0] as { tool: string }).tool)).toEqual(['setting:provider_model_deepseek', 'setting:provider_model_deepseek', 'setting:provider_model_openrouter']);
  });

  it('a model that is not in the list of the last check is refused (OpenRouter has no model to start with, so "Проверить" comes first)', async () => {
    const c = choice({});
    await c.load();
    await expect(c.set('openrouter', 'openai/model-a')).rejects.toThrow(/Сначала нажмите «Проверить»/);
    await expect(c.set('deepseek', 'made-up-model')).rejects.toThrow(/Сначала нажмите «Проверить»/);
    expect((await c.state()).chosen).toEqual({});
    expect(audit).not.toHaveBeenCalled();
  });

  it('only Gemini, Groq, DeepSeek and OpenRouter; a name with anything but plain characters is refused even if a list had it', async () => {
    const c = choice({ deepseek: ['deepseek-flash'], groq: ['x'] });
    await c.load();
    for (const provider of ['ollama', 'nope', '__proto__', 'constructor']) await expect(c.set(provider, 'x'), provider).rejects.toThrow(/Неизвестный провайдер|не выбирается/);
    for (const bad of ['', ' ', 'a b', 'x'.repeat(101), '<x>', 'a\nb', '../x']) await expect(c.set('deepseek', bad), JSON.stringify(bad)).rejects.toBeTruthy();
    expect(await settings.getRaw('provider_models')).toBeUndefined();
  });

  it('Gemini and Groq: only a name from the checked list is accepted, the model goes to the agent as GEMINI_MODEL / GROQ_MODEL, and null brings the default back', async () => {
    const c = choice();
    await c.load();
    await expect(c.set('groq', 'made-up-model')).rejects.toThrow(/Проверить/);
    await expect(c.set('gemini', 'gemini-9-ultra')).rejects.toThrow(/Проверить/);
    await c.set('groq', 'openai/gpt-oss-120b');
    await c.set('groq', 'llama-3.3-70b-versatile');
    await c.set('gemini', 'gemini-3.5-flash-lite');
    expect(c.env()).toMatchObject({ GROQ_MODEL: 'llama-3.3-70b-versatile', GEMINI_MODEL: 'gemini-3.5-flash-lite' });
    expect(c.chosen('groq')).toBe('llama-3.3-70b-versatile');
    const known = (await c.state()).known;
    expect(known['groq']).toContain('openai/gpt-oss-120b');
    expect(known['gemini']).toContain('gemini-flash-lite-latest');
    await c.set('groq', null);
    expect(c.env()['GROQ_MODEL']).toBeUndefined();
  });

  it('null removes the choice; it is stored and survives a restart; a damaged value reads as "nothing chosen"', async () => {
    const c = choice({ deepseek: ['deepseek-flash'] });
    await c.load();
    await c.set('deepseek', 'deepseek-flash');
    await c.set('deepseek', null);
    expect((await c.state()).chosen).toEqual({});
    await c.set('deepseek', 'deepseek-flash');
    const again = choice();
    await again.load();
    expect((await again.state()).chosen).toEqual({ deepseek: 'deepseek-flash' });
    for (const bad of ['not json', '[]', '{"deepseek":5}', '{"deepseek":"a b"}', '{"groq":"a b"}', '{"ollama":"x"}']) {
      await settings.setRaw('provider_models', bad);
      const d = choice();
      await d.load();
      expect((await d.state()).chosen, bad).toEqual({});
    }
  });

  it('what the agent gets: the model names as settings (the environment, if set, stays stronger and is applied by the caller)', async () => {
    const c = choice({ deepseek: ['deepseek-flash'], openrouter: ['a/b'] });
    await c.load();
    await c.set('deepseek', 'deepseek-flash');
    await c.set('openrouter', 'a/b');
    expect(c.env()).toEqual({ DEEPSEEK_MODEL: 'deepseek-flash', OPENROUTER_MODEL: 'a/b' });
  });

  it('tells the app after a change, and a write that fails leaves the choice as it was', async () => {
    const onChange = vi.fn();
    const c = choice({ deepseek: ['deepseek-flash'] }, onChange);
    await c.load();
    await c.set('deepseek', 'deepseek-flash');
    expect(onChange).toHaveBeenCalledTimes(1);
    await settings.close();
    await expect(c.set('deepseek', null)).rejects.toBeTruthy();
    expect((await c.state()).chosen).toEqual({ deepseek: 'deepseek-flash' });
    settings = await openSettingsStore({ url: url(), actionLog: { append: vi.fn() } });
  });
});

describe('the config checks the name of the model', () => {
  it('a model name with unusual characters leaves the provider out (it never reaches a request)', () => {
    const env = { DEEPSEEK_API_KEY: KEY, MAGNUS_PROVIDER_ORDER: 'deepseek' };
    expect(loadConfig({ ...env, DEEPSEEK_MODEL: 'deepseek-v4-pro' }, 'C:\\p').providers.map((x) => x.model)).toContain('deepseek-v4-pro');
    for (const bad of ['a b', '<script>', 'x\ny', 'x'.repeat(101)]) {
      const cfg = loadConfig({ ...env, DEEPSEEK_MODEL: bad }, 'C:\\p');
      expect(cfg.providers.map((x) => x.id), bad).toEqual(['ollama']);
      expect(cfg.skipped, bad).toEqual([{ id: 'deepseek', reason: 'no DEEPSEEK_MODEL' }]);
    }
  });
});

describe('the live checks and their gates', () => {
  function setup(o: { consent?: boolean; keys?: Record<string, string> } = {}) {
    const consent = o.consent ?? true;
    const store = (data: Record<string, string>): KeyStore => ({ get: (n) => data[n], set: () => undefined, delete: () => undefined });
    const ok: ProbeResult = { target: 'deepseek', verdict: 'ok', ms: 100, reason: 'Ответ получен', viaProxy: false, models: ['deepseek-flash', 'x-new'] };
    const run = vi.fn(async () => ok);
    const tool = vi.fn(async () => ({ target: 'deepseek' as const, verdict: 'ok' as const, ms: 50, reason: 'ok' }));
    const lists: Record<string, string[]> = {};
    const svc = createConnectionsService({
      env: createEnvKeyStore({}),
      keyring: store({}),
      actionLog: { append: vi.fn() },
      scrub: vi.fn(),
      chatPhase: () => 'idle',
      agent: { kill: vi.fn() },
      onChange: () => undefined,
      probe: { allowed: () => undefined, run, tool },
      readSecrets: () => ({ ...(consent ? o.keys ?? { DEEPSEEK_API_KEY: KEY } : {}) }),
      consent: (id) => consent && id !== 'none',
      onModels: (target, models) => void (lists[target] = models),
      chosenModel: (target) => (target === 'deepseek' ? undefined : undefined),
      log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    return { svc, run, tool, lists };
  }

  it('without the owner\'s consent nothing is sent: the check is refused with a text that says what to do', async () => {
    const t = setup({ consent: false });
    await expect(t.svc.probe('deepseek')).rejects.toThrow(/согласие на отправку данных/);
    await expect(t.svc.probeTool('deepseek')).rejects.toThrow(/согласие на отправку данных/);
    expect(t.run).not.toHaveBeenCalled();
    expect(t.tool).not.toHaveBeenCalled();
  });

  it('without a key it says so', async () => {
    const t = setup({ keys: {} });
    await expect(t.svc.probe('deepseek')).rejects.toBeInstanceOf(ConnectionError);
    await expect(t.svc.probe('deepseek')).rejects.toThrow(/Сначала задайте ключ DeepSeek/);
    expect(t.run).not.toHaveBeenCalled();
  });

  it('a good check hands the list of models over for the choice', async () => {
    const t = setup();
    const r = await t.svc.probe('deepseek');
    expect(r.verdict).toBe('ok');
    expect(t.lists['deepseek']).toEqual(['deepseek-flash', 'x-new']);
  });

  it('the tool test runs once at a time, for a known target, and returns its verdict without the key', async () => {
    const t = setup();
    const r = await t.svc.probeTool('deepseek');
    expect(r).toMatchObject({ verdict: 'ok' });
    expect(JSON.stringify(r)).not.toContain(KEY);
    expect(t.tool).toHaveBeenCalledTimes(1);
    await expect((t.svc.probeTool as unknown as (x: string) => Promise<unknown>)('gemini')).rejects.toBeTruthy();
  });
});

describe('the channels', () => {
  const WIN = { id: 'win' };
  const good = { sender: WIN, senderFrame: { url: 'magnus://app/index.html', parent: null } };
  const evil = { sender: { id: 'x' }, senderFrame: { url: 'magnus://app/index.html', parent: null } };
  function ipc() {
    const handlers = new Map<string, (e: any, payload: unknown) => Promise<any>>();
    const models = { state: vi.fn(async () => ({ chosen: {}, lists: {}, known: {} })), set: vi.fn(async () => ({ chosen: { deepseek: 'deepseek-flash' }, lists: {}, known: {} })) };
    const connections = { panel: vi.fn(), set: vi.fn(), remove: vi.fn(), probe: vi.fn(async () => ({ target: 'deepseek', verdict: 'ok', reason: 'x', viaProxy: false })), probeTool: vi.fn(async () => ({ target: 'deepseek', verdict: 'ok', reason: 'x' })) };
    registerIpc({
      ipcMain: { handle: (ch: string, fn: any) => void handlers.set(ch, fn) },
      trust: { getWebContents: () => WIN, origins: ['magnus://app'] },
      log: { error: vi.fn() },
      chat: {} as never, openExternal: vi.fn(), settings: {} as never, approvalWindow: { show: vi.fn() }, permissions: {} as never, limits: {} as never, kill: {} as never,
      connections: connections as never, logs: {} as never, access: {} as never, accessWindow: { show: vi.fn() }, memory: {} as never, consent: {} as never, usage: {} as never,
      models: models as never,
    } as never);
    return { handlers, models, connections };
  }

  it('are in the closed list', () => {
    for (const ch of [CH.modelsGet, CH.modelsSet, CH.connectionsProbeTool]) expect(INVOKE_CHANNELS as readonly string[]).toContain(ch);
  });

  it('the model: read and set through the service; strict payload; other senders refused', async () => {
    const { handlers, models } = ipc();
    expect((await handlers.get(CH.modelsGet)!(good, {})).ok).toBe(true);
    expect((await handlers.get(CH.modelsSet)!(good, { provider: 'deepseek', model: 'deepseek-flash' })).ok).toBe(true);
    expect(models.set).toHaveBeenCalledWith('deepseek', 'deepseek-flash');
    expect((await handlers.get(CH.modelsSet)!(good, { provider: 'deepseek', model: null })).ok).toBe(true);
    for (const payload of [{}, { provider: 'deepseek' }, { provider: 'deepseek', model: 5 }, { provider: 'deepseek', model: 'x'.repeat(101) }, { provider: 'deepseek', model: 'a', extra: 1 }]) {
      expect((await handlers.get(CH.modelsSet)!(good, payload)).ok, JSON.stringify(payload)).toBe(false);
    }
    models.set.mockClear();
    expect(await handlers.get(CH.modelsSet)!(evil, { provider: 'deepseek', model: 'a' })).toEqual({ ok: false, error: 'forbidden' });
    expect(models.set).not.toHaveBeenCalled();
  });

  it('the tool test and the new check targets: strict, and only for the chat window', async () => {
    const { handlers, connections } = ipc();
    expect((await handlers.get(CH.connectionsProbeTool)!(good, { target: 'deepseek' })).ok).toBe(true);
    expect(connections.probeTool).toHaveBeenCalledWith('deepseek');
    for (const payload of [{}, { target: 'gemini' }, { target: 'groq' }, { target: 'ollama' }, { target: 'deepseek', x: 1 }]) {
      expect((await handlers.get(CH.connectionsProbeTool)!(good, payload)).ok, JSON.stringify(payload)).toBe(false);
    }
    expect((await handlers.get(CH.connectionsProbe)!(good, { target: 'openrouter' })).ok).toBe(true);
    expect(connections.probe).toHaveBeenCalledWith('openrouter');
    expect(await handlers.get(CH.connectionsProbeTool)!(evil, { target: 'deepseek' })).toEqual({ ok: false, error: 'forbidden' });
  });
});
