import { describe, expect, it } from 'vitest';
import { createProviderRouter } from '../src/core/router.js';
import { clampRunOrder, effectiveCloudRows, resolveStoredOrder, runOrderOf, validateOrderInput } from '../src/security/provider-order.js';

const USABLE = ['gemini', 'groq'];
const good = { order: ['groq', 'gemini', 'ollama'], disabled: [] as string[] };

describe('validateOrderInput: what the owner may save', () => {
  it('accepts a full order with Ollama last, and a disabled cloud provider', () => {
    expect(validateOrderInput(good, USABLE)).toEqual({ ok: true, value: good });
    expect(validateOrderInput({ order: ['gemini', 'groq', 'ollama'], disabled: ['groq'] }, USABLE)).toMatchObject({ ok: true });
  });

  it('Ollama must be last, present and only once', () => {
    for (const order of [['ollama', 'gemini', 'groq'], ['gemini', 'ollama', 'groq'], ['gemini', 'groq'], ['gemini', 'groq', 'ollama', 'ollama']]) {
      expect(validateOrderInput({ order, disabled: [] }, USABLE), JSON.stringify(order)).toMatchObject({ ok: false });
    }
  });

  it('Ollama cannot be switched off', () => {
    expect(validateOrderInput({ order: ['gemini', 'groq', 'ollama'], disabled: ['ollama'] }, USABLE)).toMatchObject({ ok: false });
  });

  it('unknown providers and duplicates are refused', () => {
    expect(validateOrderInput({ order: ['gemini', 'openai', 'ollama'], disabled: [] }, USABLE)).toMatchObject({ ok: false });
    expect(validateOrderInput({ order: ['gemini', 'gemini', 'groq', 'ollama'], disabled: [] }, USABLE)).toMatchObject({ ok: false });
    expect(validateOrderInput({ order: good.order, disabled: ['groq', 'groq'] }, USABLE)).toMatchObject({ ok: false });
    expect(validateOrderInput({ order: good.order, disabled: ['openai'] }, USABLE)).toMatchObject({ ok: false });
  });

  it('a provider that is not usable (no key, or the environment does not allow it) cannot be in the order', () => {
    const r = validateOrderInput({ order: ['gemini', 'groq', 'ollama'], disabled: [] }, ['gemini']);
    expect(r).toMatchObject({ ok: false });
    expect((r as { error: string }).error).toContain('groq');
  });

  it('a usable provider missing from the order is refused (a stale screen cannot drop it silently)', () => {
    expect(validateOrderInput({ order: ['gemini', 'ollama'], disabled: [] }, USABLE)).toMatchObject({ ok: false });
  });

  it('wrong shapes are refused', () => {
    for (const bad of [null, undefined, 'x', 5, [], { order: 'gemini', disabled: [] }, { order: good.order }, { ...good, extra: 1 }, { order: [1, 'ollama'], disabled: [] }, { order: good.order, disabled: 'groq' }]) {
      expect(validateOrderInput(bad, USABLE), JSON.stringify(bad)).toMatchObject({ ok: false });
    }
  });

  it('with no usable cloud provider only Ollama is accepted', () => {
    expect(validateOrderInput({ order: ['ollama'], disabled: [] }, [])).toMatchObject({ ok: true });
  });
});

describe('resolveStoredOrder: what was saved earlier', () => {
  it('nothing saved: not damaged, no stored value (the default is used)', () => {
    expect(resolveStoredOrder(undefined, USABLE)).toEqual({ stored: undefined, damaged: false });
  });

  it('a good saved value is returned as it is', () => {
    expect(resolveStoredOrder(JSON.stringify(good), USABLE)).toEqual({ stored: good, damaged: false });
  });

  it('damaged values read as "nothing saved" and are reported', () => {
    const bad = [
      'garbage',
      'null',
      '[]',
      '{}',
      JSON.stringify({ order: ['ollama', 'gemini'], disabled: [] }),
      JSON.stringify({ order: ['gemini', 'gemini', 'ollama'], disabled: [] }),
      JSON.stringify({ order: ['gemini', 'openai', 'ollama'], disabled: [] }),
      JSON.stringify({ order: ['gemini', 'groq'], disabled: [] }),
      JSON.stringify({ order: good.order, disabled: ['ollama'] }),
      JSON.stringify({ order: good.order, disabled: [3] }),
    ];
    for (const raw of bad) expect(resolveStoredOrder(raw, USABLE), raw).toEqual({ stored: undefined, damaged: true });
  });

  it('a provider that is not usable any more is dropped without calling the value damaged', () => {
    const r = resolveStoredOrder(JSON.stringify({ order: ['groq', 'gemini', 'ollama'], disabled: ['groq'] }), ['gemini']);
    expect(r).toEqual({ stored: { order: ['gemini', 'ollama'], disabled: [] }, damaged: false });
  });
});

describe('effectiveCloudRows and runOrderOf', () => {
  it('nothing saved: the usable providers in the environment order, all on, and no order is sent to the agent', () => {
    expect(effectiveCloudRows(undefined, USABLE)).toEqual([{ id: 'gemini', enabled: true }, { id: 'groq', enabled: true }]);
    expect(runOrderOf(undefined, USABLE)).toBeUndefined();
  });

  it('saved: the saved order, with the disabled ones off, and only the enabled ones go to the agent', () => {
    const stored = { order: ['groq', 'gemini', 'ollama'], disabled: ['gemini'] };
    expect(effectiveCloudRows(stored, USABLE)).toEqual([{ id: 'groq', enabled: true }, { id: 'gemini', enabled: false }]);
    expect(runOrderOf(stored, USABLE)).toEqual(['groq']);
  });

  it('a provider that appeared after saving (a new key) is added at the end and is OFF', () => {
    const stored = { order: ['groq', 'ollama'], disabled: [] };
    expect(effectiveCloudRows(stored, USABLE)).toEqual([{ id: 'groq', enabled: true }, { id: 'gemini', enabled: false }]);
    expect(runOrderOf(stored, USABLE)).toEqual(['groq']);
  });

  it('everything off: the order for the agent is empty (not "default")', () => {
    expect(runOrderOf({ order: ['gemini', 'groq', 'ollama'], disabled: ['gemini', 'groq'] }, USABLE)).toEqual([]);
  });
});

describe('clampRunOrder: the agent cuts whatever main sent to its own ceiling', () => {
  it('nothing or something that is not a list: no order (the environment order stays)', () => {
    for (const v of [undefined, null, 'groq', 5, { 0: 'groq' }]) expect(clampRunOrder(v, USABLE), String(v)).toBeUndefined();
  });

  it('keeps only allowed cloud providers, once each, in the order given', () => {
    expect(clampRunOrder(['groq', 'gemini'], USABLE)).toEqual(['groq', 'gemini']);
    expect(clampRunOrder(['groq', 'groq', 'gemini', 'groq'], USABLE)).toEqual(['groq', 'gemini']);
  });

  it('drops garbage, unknown ids, Ollama and providers the environment does not allow', () => {
    expect(clampRunOrder([1, null, {}, 'openai', 'ollama', 'groq', 'GEMINI', 'gemini'], ['groq', 'gemini'])).toEqual(['groq', 'gemini']);
    expect(clampRunOrder(['gemini', 'groq'], ['groq'])).toEqual(['groq']);
    expect(clampRunOrder(['gemini', 'groq'], [])).toEqual([]);
  });

  it('an empty list stays empty (all cloud off)', () => {
    expect(clampRunOrder([], USABLE)).toEqual([]);
  });
});

describe('router.setOrder', () => {
  const providers = [
    { id: 'gemini', kind: 'cloud' as const },
    { id: 'groq', kind: 'cloud' as const },
    { id: 'ollama', kind: 'local' as const },
  ];
  const make = (cloudEnabled = true) => {
    let t = 0;
    return { r: createProviderRouter({ providers, cloudEnabled, now: () => t }), tick: (ms: number) => void (t += ms) };
  };
  const ids = (r: ReturnType<typeof make>['r'], req = {}) => r.available(req).map((p) => p.id);

  it('without an order the config order is used', () => {
    expect(ids(make().r)).toEqual(['gemini', 'groq', 'ollama']);
  });

  it('the order replaces the config order; a provider not in it is off', () => {
    const { r } = make();
    r.setOrder(['groq', 'gemini']);
    expect(ids(r)).toEqual(['groq', 'gemini', 'ollama']);
    r.setOrder(['groq']);
    expect(ids(r)).toEqual(['groq', 'ollama']);
  });

  it('Ollama is always there and always last, whatever the order says', () => {
    const { r } = make();
    r.setOrder([]);
    expect(ids(r)).toEqual(['ollama']);
    r.setOrder(['ollama', 'groq'] as never);
    expect(ids(r).at(-1)).toBe('ollama');
    expect(ids(r).filter((i) => i === 'ollama')).toHaveLength(1);
  });

  it('setOrder(undefined) goes back to the config order', () => {
    const { r } = make();
    r.setOrder(['groq']);
    r.setOrder(undefined);
    expect(ids(r)).toEqual(['gemini', 'groq', 'ollama']);
  });

  it('private requests get Ollama only, for every order', () => {
    const { r } = make();
    for (const order of [undefined, [], ['groq'], ['groq', 'gemini'], ['gemini', 'groq']]) {
      r.setOrder(order);
      expect(ids(r, { private: true }), JSON.stringify(order)).toEqual(['ollama']);
    }
  });

  it('Cloud off gives Ollama only, for every order', () => {
    const { r } = make(false);
    for (const order of [undefined, ['groq', 'gemini']]) {
      r.setOrder(order);
      expect(ids(r)).toEqual(['ollama']);
    }
  });

  it('a pause still takes a provider out, inside the chosen order', () => {
    const { r } = make();
    r.setOrder(['groq', 'gemini']);
    r.report('groq', { status: 429 });
    expect(ids(r)).toEqual(['gemini', 'ollama']);
  });
});
