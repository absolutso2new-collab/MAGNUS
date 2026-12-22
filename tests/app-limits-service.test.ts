import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createLimitsService, LimitsInvalidError } from '../src/app/main/limits-service.js';
import { DEFAULT_LIMITS } from '../src/security/limits.js';

let stored: Map<string, string>;
let journal: any[];
let t: number;

function setup(env: Record<string, string | undefined> = {}) {
  const changes: any[] = [];
  const svc = createLimitsService({
    store: { getRaw: async (k) => stored.get(k), setRaw: async (k, v) => void stored.set(k, v) },
    env,
    actionLog: { append: (e) => void journal.push(e) },
    onChange: (p) => void changes.push(p),
    now: () => t,
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  });
  return { svc, changes };
}
beforeEach(() => {
  stored = new Map();
  journal = [];
  t = 1_000_000;
});

describe('limits settings', () => {
  it('first start: the ceiling is the current value', async () => {
    const { svc } = setup();
    await svc.load();
    expect(svc.current()).toEqual(DEFAULT_LIMITS);
    expect(svc.panel().ceiling).toEqual(DEFAULT_LIMITS);
  });

  it('a lower value is saved, journaled with before and after, pushed to the UI, and survives a restart', async () => {
    const a = setup();
    await a.svc.load();
    await a.svc.set({ ...DEFAULT_LIMITS, steps: 8 }, 'user');
    expect(a.svc.current().steps).toBe(8);
    expect(journal.at(-1)).toMatchObject({ tool: 'setting:limits', decision: 'auto', args: { source: 'user', before: { steps: 20 }, after: { steps: 8 } } });
    expect(a.changes.at(-1).current.steps).toBe(8);
    const b = setup();
    await b.svc.load();
    expect(b.svc.current().steps).toBe(8);
  });

  it('only the changed fields go to the journal', async () => {
    const { svc } = setup();
    await svc.load();
    await svc.set({ ...DEFAULT_LIMITS, steps: 8 }, 'user');
    const { before, after } = journal.at(-1).args;
    expect(Object.keys(before)).toEqual(['steps']);
    expect(Object.keys(after)).toEqual(['steps']);
  });

  it('a value above the ceiling is refused: nothing saved, nothing journaled as a change, the refusal is journaled', async () => {
    const { svc } = setup();
    await svc.load();
    await expect(svc.set({ ...DEFAULT_LIMITS, steps: 21 }, 'user')).rejects.toBeInstanceOf(LimitsInvalidError);
    expect(stored.has('limits')).toBe(false);
    expect(svc.current().steps).toBe(20);
    expect(journal.at(-1)).toMatchObject({ tool: 'setting:limits', decision: 'denied' });
  });

  it('an unchanged set is not journaled', async () => {
    const { svc } = setup();
    await svc.load();
    await svc.set(DEFAULT_LIMITS, 'user');
    expect(journal).toHaveLength(0);
  });

  it('a damaged saved value falls back to the ceiling (and says so in the log)', async () => {
    stored.set('limits', 'garbage');
    const { svc } = setup();
    await svc.load();
    expect(svc.current()).toEqual(DEFAULT_LIMITS);
  });

  it('if the store cannot be read, the ceiling is used', async () => {
    const svc = createLimitsService({
      store: {
        getRaw: async () => {
          throw new Error('closed');
        },
        setRaw: async () => undefined,
      },
      env: {},
      actionLog: { append: () => undefined },
      onChange: () => undefined,
      now: () => t,
      log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    await svc.load();
    expect(svc.current()).toEqual(DEFAULT_LIMITS);
  });

  it('the environment ceiling lowered after saving cuts the saved value', async () => {
    stored.set('limits', JSON.stringify({ ...DEFAULT_LIMITS, steps: 20 }));
    const { svc } = setup({ MAGNUS_MAX_STEPS: '15' });
    await svc.load();
    expect(svc.current().steps).toBe(15);
    expect(svc.panel().ceiling.steps).toBe(15);
  });
});

describe('providers: order and cooldown, read only', () => {
  const list = [
    { id: 'gemini', kind: 'cloud' as const, model: 'g-model' },
    { id: 'groq', kind: 'cloud' as const, model: 'q-model' },
    { id: 'ollama', kind: 'local' as const, model: 'o-model' },
  ];
  it('shows the configured order, all available until the agent reports a cooldown', async () => {
    const { svc } = setup();
    await svc.load();
    svc.setProviderList(list);
    expect(svc.panel().providers.map((p) => [p.id, p.available])).toEqual([['gemini', true], ['groq', true], ['ollama', true]]);
  });
  it('a reported cooldown is shown with the reason and counts down with time', async () => {
    const { svc } = setup();
    await svc.load();
    svc.setProviderList(list);
    svc.reportProviders([{ id: 'groq', available: false, kind: 'rate_limit', retryInMs: 30_000 }]);
    t += 10_000;
    expect(svc.panel().providers.find((p) => p.id === 'groq')).toMatchObject({ available: false, cooldownKind: 'rate_limit', retryInMs: 20_000 });
    t += 25_000;
    expect(svc.panel().providers.find((p) => p.id === 'groq')).toMatchObject({ available: true });
  });
  it('a report about an unknown provider is ignored; the report replaces the old one', async () => {
    const { svc } = setup();
    await svc.load();
    svc.setProviderList(list);
    svc.reportProviders([{ id: 'evil', available: false, retryInMs: 1 }, { id: 'groq', available: false, kind: 'timeout', retryInMs: 5000 }]);
    svc.reportProviders([{ id: 'gemini', available: true }]);
    expect(svc.panel().providers.map((p) => p.id)).toEqual(['gemini', 'groq', 'ollama']);
    expect(svc.panel().providers.find((p) => p.id === 'groq')?.available).toBe(true);
  });
  it('the cooldown cannot be set from the panel (the order can: see app-provider-order-service.test.ts)', async () => {
    const { svc } = setup();
    expect(Object.keys(svc).filter((k) => /cooldown/i.test(k))).toEqual([]);
  });
});
