import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createLimitsService, LimitsInvalidError } from '../src/app/main/limits-service.js';

let stored: Map<string, string>;
let journal: any[];
let warn: ReturnType<typeof vi.fn<(msg: string, fields?: Record<string, unknown>) => void>>;

const LIST = [
  { id: 'gemini', kind: 'cloud' as const, model: 'g-model' },
  { id: 'groq', kind: 'cloud' as const, model: 'q-model' },
  { id: 'ollama', kind: 'local' as const, model: 'o-model' },
];
const NO_PROXY = { gemini: 'Прокси не задан: Gemini может отвечать ошибкой локации' };

function setup(env: Record<string, string | undefined> = {}, list = LIST, extra?: Parameters<ReturnType<typeof createLimitsService>['setProviderList']>[1]) {
  const changes: any[] = [];
  warn = vi.fn<(msg: string, fields?: Record<string, unknown>) => void>();
  const svc = createLimitsService({
    store: { getRaw: async (k) => stored.get(k), setRaw: async (k, v) => void stored.set(k, v) },
    env,
    actionLog: { append: (e) => void journal.push(e) },
    onChange: (p) => void changes.push(p),
    now: () => 1_000_000,
    log: { info: vi.fn(), warn, error: vi.fn() },
  });
  svc.setProviderList(list, extra);
  return { svc, changes };
}
const row = (svc: ReturnType<typeof setup>['svc'], id: string) => svc.panel().providers.find((p) => p.id === id)!;
const good = { order: ['groq', 'gemini', 'ollama'], disabled: [] as string[] };

beforeEach(() => {
  stored = new Map();
  journal = [];
});

describe('provider order: first start and default', () => {
  it('nothing saved: the environment order, every usable cloud provider on, nothing sent to the agent', async () => {
    const { svc } = setup();
    await svc.load();
    expect(svc.panel().providers.map((p) => [p.id, p.enabled])).toEqual([['gemini', true], ['groq', true], ['ollama', true]]);
    expect(svc.runOrder()).toBeUndefined();
  });

  it('a damaged saved value reads as the default (and says so in the log)', async () => {
    stored.set('provider_order', JSON.stringify({ order: ['ollama', 'gemini'], disabled: [] }));
    const { svc } = setup();
    await svc.load();
    expect(svc.runOrder()).toBeUndefined();
    expect(svc.panel().providers.map((p) => p.id)).toEqual(['gemini', 'groq', 'ollama']);
    expect(warn).toHaveBeenCalled();
  });

  it('if the store cannot be read, the default is used', async () => {
    const svc = createLimitsService({
      store: { getRaw: async () => { throw new Error('closed'); }, setRaw: async () => undefined },
      env: {},
      actionLog: { append: () => undefined },
      onChange: () => undefined,
      now: () => 0,
      log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    svc.setProviderList(LIST);
    await svc.load();
    expect(svc.runOrder()).toBeUndefined();
  });
});

describe('provider order: saving', () => {
  it('a valid order is saved, journaled with before and after, pushed to the window and survives a restart', async () => {
    const a = setup();
    await a.svc.load();
    await a.svc.setProviderOrder({ order: ['groq', 'gemini', 'ollama'], disabled: ['gemini'] }, 'user');
    expect(JSON.parse(stored.get('provider_order')!)).toEqual({ order: ['groq', 'gemini', 'ollama'], disabled: ['gemini'] });
    expect(journal.at(-1)).toMatchObject({
      tool: 'setting:provider_order',
      decision: 'auto',
      result: 'changed',
      args: { source: 'user', before: { order: ['gemini', 'groq', 'ollama'], disabled: [] }, after: { order: ['groq', 'gemini', 'ollama'], disabled: ['gemini'] } },
    });
    expect(a.changes.at(-1).providers.map((p: any) => [p.id, p.enabled])).toEqual([['groq', true], ['gemini', false], ['ollama', true]]);
    expect(a.svc.runOrder()).toEqual(['groq']);

    const b = setup();
    await b.svc.load();
    expect(b.svc.runOrder()).toEqual(['groq']);
    expect(b.svc.panel().providers.map((p) => p.id)).toEqual(['groq', 'gemini', 'ollama']);
  });

  it('the order for the agent follows the saved order and drops the disabled providers', async () => {
    const { svc } = setup();
    await svc.load();
    await svc.setProviderOrder(good, 'user');
    expect(svc.runOrder()).toEqual(['groq', 'gemini']);
    await svc.setProviderOrder({ order: ['gemini', 'groq', 'ollama'], disabled: ['gemini', 'groq'] }, 'user');
    expect(svc.runOrder()).toEqual([]);
  });

  it('refused: Ollama not last, unknown provider, duplicate. Nothing saved, the refusal is journaled', async () => {
    const { svc } = setup();
    await svc.load();
    for (const bad of [
      { order: ['ollama', 'gemini', 'groq'], disabled: [] },
      { order: ['gemini', 'openai', 'ollama'], disabled: [] },
      { order: ['gemini', 'gemini', 'ollama'], disabled: [] },
      { order: good.order, disabled: ['ollama'] },
      'garbage',
    ]) {
      await expect(svc.setProviderOrder(bad, 'user'), JSON.stringify(bad)).rejects.toBeInstanceOf(LimitsInvalidError);
      expect(journal.at(-1)).toMatchObject({ tool: 'setting:provider_order', decision: 'denied' });
    }
    expect(stored.has('provider_order')).toBe(false);
    expect(svc.runOrder()).toBeUndefined();
  });

  it('the same order again is not journaled or written again', async () => {
    const { svc } = setup();
    await svc.load();
    await svc.setProviderOrder(good, 'user');
    expect(journal.filter((e) => e.tool === 'setting:provider_order')).toHaveLength(1);
    await svc.setProviderOrder({ order: good.order, disabled: [] }, 'user');
    expect(journal.filter((e) => e.tool === 'setting:provider_order')).toHaveLength(1);
  });

  it('a first save equal to the default is still remembered: a provider that appears later stays OFF', async () => {
    const a = setup({}, [LIST[0]!, LIST[2]!], { unusable: [{ id: 'groq', reason: 'нет ключа' }] });
    await a.svc.load();
    await a.svc.setProviderOrder({ order: ['gemini', 'ollama'], disabled: [] }, 'user');
    expect(stored.has('provider_order')).toBe(true);
    const b = setup(); // the groq key appeared
    await b.svc.load();
    expect(row(b.svc, 'groq').enabled).toBe(false);
    expect(b.svc.runOrder()).toEqual(['gemini']);
  });

  it('the panel cannot set a cooldown (only the agent report does)', async () => {
    const { svc } = setup();
    expect(Object.keys(svc).filter((k) => /cooldown/i.test(k))).toEqual([]);
  });
});

describe('provider order: what is available', () => {
  it('a provider without a key is shown grey with the reason and cannot be put in the order', async () => {
    const { svc } = setup({}, [LIST[0]!, LIST[2]!], { unusable: [{ id: 'groq', reason: 'нет ключа' }] });
    await svc.load();
    expect(row(svc, 'groq')).toMatchObject({ blocked: 'нет ключа' });
    expect(row(svc, 'groq').enabled).not.toBe(true);
    await expect(svc.setProviderOrder(good, 'user')).rejects.toBeInstanceOf(LimitsInvalidError);
    await svc.setProviderOrder({ order: ['gemini', 'ollama'], disabled: [] }, 'user');
    expect(svc.runOrder()).toEqual(['gemini']);
  });

  it('a provider the environment does not allow is shown grey with the reason and cannot be put in the order', async () => {
    const { svc } = setup({ MAGNUS_PROVIDER_ORDER: 'groq,ollama' }, [LIST[1]!, LIST[2]!], { unusable: [{ id: 'gemini', reason: 'не разрешён окружением' }] });
    await svc.load();
    expect(row(svc, 'gemini')).toMatchObject({ blocked: 'не разрешён окружением' });
    await expect(svc.setProviderOrder({ order: ['gemini', 'groq', 'ollama'], disabled: [] }, 'user')).rejects.toBeInstanceOf(LimitsInvalidError);
  });

  it('no proxy for Gemini is only a warning: Gemini can still be switched on and used', async () => {
    const { svc } = setup({}, LIST, { warnings: NO_PROXY });
    await svc.load();
    expect(row(svc, 'gemini').warning).toMatch(/ошибкой локации/);
    expect(row(svc, 'gemini').blocked).toBeUndefined();
    await svc.setProviderOrder({ order: ['gemini', 'groq', 'ollama'], disabled: ['groq'] }, 'user');
    expect(svc.runOrder()).toEqual(['gemini']);
  });

  it('MAGNUS_CLOUD=off: every cloud provider is locked with the reason, the order cannot be saved, Ollama stays', async () => {
    const { svc } = setup({ MAGNUS_CLOUD: 'off' });
    await svc.load();
    for (const id of ['gemini', 'groq']) expect(row(svc, id).blocked, id).toMatch(/MAGNUS_CLOUD/);
    expect(row(svc, 'ollama').blocked).toBeUndefined();
    await expect(svc.setProviderOrder(good, 'user')).rejects.toBeInstanceOf(LimitsInvalidError);
    await expect(svc.setProviderOrder({ order: ['ollama'], disabled: [] }, 'user')).rejects.toBeInstanceOf(LimitsInvalidError);
    expect(stored.has('provider_order')).toBe(false);
  });

  it('MAGNUS_CLOUD=off also covers an order saved earlier: nothing cloud goes to the agent', async () => {
    stored.set('provider_order', JSON.stringify(good));
    const { svc } = setup({ MAGNUS_CLOUD: 'off' });
    await svc.load();
    expect(svc.runOrder()).toEqual([]);
  });

  it('a provider that lost its key after saving is dropped; a new one appears at the end, switched OFF', async () => {
    stored.set('provider_order', JSON.stringify({ order: ['groq', 'ollama'], disabled: [] }));
    const { svc } = setup(); // both usable now: gemini is new
    await svc.load();
    expect(svc.panel().providers.map((p) => [p.id, p.enabled])).toEqual([['groq', true], ['gemini', false], ['ollama', true]]);
    expect(svc.runOrder()).toEqual(['groq']);

    stored.set('provider_order', JSON.stringify(good));
    const lost = setup({}, [LIST[0]!, LIST[2]!], { unusable: [{ id: 'groq', reason: 'нет ключа' }] });
    await lost.svc.load();
    expect(lost.svc.runOrder()).toEqual(['gemini']);
  });
});

describe('provider order: the panel keeps showing the model and the cooldown', () => {
  it('model and cooldown as before, read only', async () => {
    const { svc } = setup();
    await svc.load();
    svc.reportProviders([{ id: 'groq', available: false, kind: 'rate_limit', retryInMs: 30_000 }]);
    expect(row(svc, 'groq')).toMatchObject({ model: 'q-model', available: false, cooldownKind: 'rate_limit', retryInMs: 30_000 });
    expect(row(svc, 'gemini')).toMatchObject({ model: 'g-model', available: true });
  });
});
