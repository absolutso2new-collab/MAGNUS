import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config/providers.js';
import { buildModelList, type ModelFactories } from '../src/core/models.js';
import { createProviderRouter } from '../src/core/router.js';

const env = { GEMINI_API_KEY: 'AIzaSyA1234567890abcdefghijklmnopqrstuv', GROQ_API_KEY: 'gsk_abcdefghijklmnopqrstuvwxyz0123' };
const cfg = (extra: Record<string, string> = {}) => loadConfig({ ...env, ...extra }, 'C:/work/magnus');

function setup(extra: Record<string, string> = {}, cloudEnabledOverride?: boolean) {
  const config = cfg(extra);
  let t = 0;
  const router = createProviderRouter({ providers: config.providers, cloudEnabled: cloudEnabledOverride ?? config.cloudEnabled, now: () => t });
  const factories: ModelFactories = {
    gemini: vi.fn((model: string) => ({ fake: 'gemini', model })),
    groq: vi.fn((model: string) => ({ fake: 'groq', model })),
    ollama: vi.fn((model: string) => ({ fake: 'ollama', model })),
  };
  const log = { modelCall: vi.fn() };
  const build = (req: { private?: boolean } = {}) => buildModelList({ config, router, factories, log, ...req });
  return { build, router, factories, config };
}

describe('buildModelList: timeouts come from the limits', () => {
  const timeoutsOf = (list: ReturnType<ReturnType<typeof setup>['build']>) => Object.fromEntries(list.map((m) => [m.id, m.modelSettings.timeout]));
  it('defaults are the old constants', () => {
    expect(timeoutsOf(setup().build())).toEqual({
      gemini: { firstChunkMs: 15_000, stepMs: 60_000 },
      groq: { firstChunkMs: 15_000, stepMs: 60_000 },
      ollama: { firstChunkMs: 60_000, stepMs: 180_000 },
    });
  });
  it('lowered limits reach cloud and local models separately', () => {
    const s = setup();
    const list = buildModelList({
      config: s.config,
      router: s.router,
      factories: s.factories,
      log: { modelCall: vi.fn() },
      timeouts: { cloud: { firstChunkMs: 3_000, stepMs: 9_000 }, local: { firstChunkMs: 20_000, stepMs: 40_000 } },
    });
    expect(timeoutsOf(list)).toEqual({
      gemini: { firstChunkMs: 3_000, stepMs: 9_000 },
      groq: { firstChunkMs: 3_000, stepMs: 9_000 },
      ollama: { firstChunkMs: 20_000, stepMs: 40_000 },
    });
  });
});

describe('buildModelList', () => {
  it('follows the config order and ends with the local model', () => {
    const list = setup().build();
    expect(list.map((m) => m.id)).toEqual(['gemini', 'groq', 'ollama']);
  });

  it('private request: only the local model, cloud factories are never even called', () => {
    const { build, factories } = setup();
    const list = build({ private: true });
    expect(list.map((m) => m.id)).toEqual(['ollama']);
    expect(factories.gemini).not.toHaveBeenCalled();
    expect(factories.groq).not.toHaveBeenCalled();
  });

  it('cloud switched off: only the local model', () => {
    expect(setup({ MAGNUS_CLOUD: 'off' }).build().map((m) => m.id)).toEqual(['ollama']);
  });

  it('a provider on cooldown is left out of the next request', () => {
    const { build, router } = setup();
    router.report('gemini', { status: 403 });
    expect(build().map((m) => m.id)).toEqual(['groq', 'ollama']);
  });

  it('cloud entries do not retry on their own (the router decides), local gets one retry', () => {
    const list = setup().build();
    expect(list.find((m) => m.id === 'gemini')?.maxRetries).toBe(0);
    expect(list.find((m) => m.id === 'ollama')?.maxRetries).toBe(1);
  });

  it('every entry has first-chunk and step timeouts (objects, never a bare number)', () => {
    for (const m of setup().build()) {
      const t = (m.modelSettings as { timeout: { stepMs: number; firstChunkMs: number } }).timeout;
      expect(t.stepMs).toBeGreaterThan(0);
      expect(t.firstChunkMs).toBeGreaterThan(0);
      expect(t.firstChunkMs).toBeLessThanOrEqual(t.stepMs);
    }
  });

  it('local model gets a longer first-chunk budget than the cloud (cold model load)', () => {
    const list = setup().build();
    const first = (id: string) => (list.find((m) => m.id === id)!.modelSettings as { timeout: { firstChunkMs: number } }).timeout.firstChunkMs;
    expect(first('ollama')).toBeGreaterThan(first('gemini'));
  });

  it('num_ctx and think reach the Ollama entry through providerOptions, and only that entry', () => {
    const list = setup({ OLLAMA_NUM_CTX: '6144' }).build();
    expect(list.find((m) => m.id === 'ollama')?.providerOptions).toEqual({ ollama: { think: false, options: { num_ctx: 6144 } } });
    expect(list.find((m) => m.id === 'gemini')?.providerOptions).toBeUndefined();
  });

  it('uses the configured model names', () => {
    const { build, factories } = setup({ GEMINI_MODEL: 'gemini-x', GROQ_MODEL: 'groq-y', OLLAMA_MODEL: 'local-z' });
    build();
    expect(factories.gemini).toHaveBeenCalledWith('gemini-x', expect.anything());
    expect(factories.groq).toHaveBeenCalledWith('groq-y', expect.anything());
    expect(factories.ollama).toHaveBeenCalledWith('local-z', expect.anything());
  });

  it('with nothing available (private request but no local provider) it throws instead of going to the cloud', () => {
    const config = { ...cfg(), providers: cfg().providers.filter((p) => p.kind === 'cloud') };
    const router = createProviderRouter({ providers: config.providers, cloudEnabled: true, now: () => 0 });
    const factories = { gemini: vi.fn(), groq: vi.fn(), ollama: vi.fn() } as unknown as ModelFactories;
    expect(() => buildModelList({ config, router, factories, log: { modelCall: vi.fn() }, private: true })).toThrow(/Модель не подключена/);
    expect(factories.gemini).not.toHaveBeenCalled();
  });
});
