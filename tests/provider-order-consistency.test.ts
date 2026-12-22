import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createLimitsService } from '../src/app/main/limits-service.js';
import { loadConfig } from '../src/config/providers.js';
import { createProviderRouter } from '../src/core/router.js';

const KEYS = { GEMINI_API_KEY: 'AIzaSyA1234567890abcdefghijklmnopqrstuv', GROQ_API_KEY: 'gsk_abcdefghijklmnopqrstuvwxyz0123' };

/** The order the router uses and the order the panel shows, built from the same environment. */
async function both(env: Record<string, string>, saved?: unknown) {
  const cfg = loadConfig({ ...KEYS, ...env }, path.resolve('C:/work/magnus'));
  const router = createProviderRouter({ providers: cfg.providers, cloudEnabled: true, now: () => 0 });
  const store = new Map<string, string>(saved === undefined ? [] : [['provider_order', JSON.stringify(saved)]]);
  const svc = createLimitsService({
    store: { getRaw: async (k) => store.get(k), setRaw: async (k, v) => void store.set(k, v) },
    env,
    actionLog: { append: () => undefined },
    onChange: () => undefined,
    now: () => 0,
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  });
  svc.setProviderList(cfg.providers.map((p) => ({ id: p.id, kind: p.kind, model: p.model })));
  await svc.load();
  const order = svc.runOrder();
  router.setOrder(order);
  return { router: router.available().map((p) => p.id), panel: svc.panel().providers.map((p) => p.id) };
}

describe('MAGNUS_PROVIDER_ORDER with Ollama not last: the router and the panel show the same order, Ollama last', () => {
  for (const order of ['ollama,groq,gemini', 'groq,ollama,gemini', 'ollama,gemini,groq', 'gemini,groq,ollama', 'ollama']) {
    it(order, async () => {
      const r = await both({ MAGNUS_PROVIDER_ORDER: order });
      expect(r.panel).toEqual(r.router);
      expect(r.router.at(-1)).toBe('ollama');
      expect(r.router.filter((i) => i === 'ollama')).toHaveLength(1);
    });
  }

  it('the cloud part keeps the order of the variable', async () => {
    const r = await both({ MAGNUS_PROVIDER_ORDER: 'ollama,groq,gemini' });
    expect(r.router).toEqual(['groq', 'gemini', 'ollama']);
  });

  it('also after the owner saved an order', async () => {
    const r = await both({ MAGNUS_PROVIDER_ORDER: 'ollama,groq,gemini' }, { order: ['gemini', 'groq', 'ollama'], disabled: ['groq'] });
    expect(r.router).toEqual(['gemini', 'ollama']);
    expect(r.panel).toEqual(['gemini', 'groq', 'ollama']); // the panel lists the disabled provider too; the router skips it
  });
});
