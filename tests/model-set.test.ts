import { describe, expect, it } from 'vitest';
import { applyModelSet, MODEL_SET_PRESETS, modelSetLabel, modelSetSchema, setMembers, unavailableInSet, type ModelSet } from '../src/app/shared/model-set.js';
import { createProviderRouter } from '../src/core/router.js';

const set = (kind: ModelSet['kind'], extra: Partial<ModelSet> = {}): ModelSet => ({ kind, ...extra });

describe('what each choice allows', () => {
  it.each([
    ['auto', null, true],
    ['groq', ['groq'], false],
    ['gemini', ['gemini'], false],
    ['groq+gemini', ['groq', 'gemini'], false],
    ['groq+gemini+local', ['groq', 'gemini'], true],
    ['local', [], true],
  ] as const)('%s', (kind, cloud, local) => {
    expect(setMembers(set(kind))).toEqual({ cloud, local });
  });

  it('a manual choice is exactly what was ticked', () => {
    expect(setMembers(set('manual', { ids: ['deepseek', 'groq'], local: false }))).toEqual({ cloud: ['deepseek', 'groq'], local: false });
    expect(setMembers(set('manual', { ids: [], local: true }))).toEqual({ cloud: [], local: true });
  });

  it('has the six presets of the task, in this order, plus the manual one', () => {
    expect(MODEL_SET_PRESETS.map((p) => p.kind)).toEqual(['auto', 'groq', 'gemini', 'groq+gemini', 'groq+gemini+local', 'local', 'manual']);
    expect(MODEL_SET_PRESETS.map((p) => p.label)).toEqual(['Авто (по порядку из Настроек)', 'Только Groq', 'Только Gemini', 'Groq + Gemini', 'Groq + Gemini + Локальная', 'Только локальная', 'Выбрать вручную…']);
  });
});

describe('the schema', () => {
  it('accepts a known choice and refuses anything else', () => {
    expect(modelSetSchema.safeParse({ kind: 'groq' }).success).toBe(true);
    expect(modelSetSchema.safeParse({ kind: 'manual', ids: ['groq'], local: false }).success).toBe(true);
    for (const bad of [{ kind: 'everything' }, { kind: 'manual' }, { kind: 'manual', ids: [], local: false }, { kind: 'groq', extra: 1 }, { kind: 'manual', ids: ['a'.repeat(40)], local: true }, null, 'groq']) {
      expect(modelSetSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe('the order inside the set comes from the Settings', () => {
  const usable = ['gemini', 'groq', 'deepseek'];
  it('auto keeps the owner order and allows the local model', () => {
    expect(applyModelSet(set('auto'), ['groq', 'gemini'], usable, false)).toEqual({ providerOrder: ['groq', 'gemini'], allowLocal: true });
    expect(applyModelSet(set('auto'), undefined, usable, false)).toEqual({ providerOrder: undefined, allowLocal: true });
  });

  it('only the chosen ones stay, in the order of the Settings, not in the order of the choice', () => {
    expect(applyModelSet(set('groq+gemini'), ['gemini', 'deepseek', 'groq'], usable, false)).toEqual({ providerOrder: ['gemini', 'groq'], allowLocal: false });
    expect(applyModelSet(set('groq'), ['gemini', 'groq'], usable, false)).toEqual({ providerOrder: ['groq'], allowLocal: false });
  });

  it('with nothing saved in the Settings the usable ones are taken', () => {
    expect(applyModelSet(set('groq+gemini'), undefined, usable, false)).toEqual({ providerOrder: ['gemini', 'groq'], allowLocal: false });
  });

  it('a chosen model that the owner switched off in the Settings does not come back', () => {
    expect(applyModelSet(set('groq+gemini'), ['gemini'], usable, false)).toEqual({ providerOrder: ['gemini'], allowLocal: false });
  });

  it('"only local" has no cloud model and keeps the local one', () => {
    expect(applyModelSet(set('local'), ['groq', 'gemini'], usable, false)).toEqual({ providerOrder: [], allowLocal: true });
  });

  it('"Приватно" wins over any choice: no cloud, the local model is always allowed', () => {
    for (const s of [set('auto'), set('groq'), set('groq+gemini+local'), set('manual', { ids: ['deepseek'], local: false })]) {
      expect(applyModelSet(s, ['groq'], usable, true)).toEqual({ providerOrder: [], allowLocal: true });
    }
  });

  it('a model that is not usable (no key, no consent) is never added by a choice', () => {
    expect(applyModelSet(set('manual', { ids: ['deepseek', 'openrouter'], local: false }), undefined, ['gemini', 'deepseek'], false)).toEqual({ providerOrder: ['deepseek'], allowLocal: false });
  });
});

describe('the grey ones with the reason', () => {
  const rows = [
    { id: 'groq', kind: 'cloud' as const, model: 'm', available: true, enabled: true },
    { id: 'gemini', kind: 'cloud' as const, model: 'm', available: false, cooldownKind: 'rate_limit', retryInMs: 120_000, enabled: true },
    { id: 'deepseek', kind: 'cloud' as const, model: 'm', available: true, blocked: 'нет ключа' },
    { id: 'ollama', kind: 'local' as const, model: 'm', available: true },
  ];
  it('says which members of the choice cannot answer now and why', () => {
    expect(unavailableInSet(set('groq+gemini+local'), rows).map((x) => x.id)).toEqual(['gemini']);
    expect(unavailableInSet(set('groq+gemini+local'), rows)[0]!.reason).toMatch(/лимит/i);
    expect(unavailableInSet(set('manual', { ids: ['deepseek'], local: false }), rows)[0]).toMatchObject({ id: 'deepseek', reason: 'нет ключа' });
    expect(unavailableInSet(set('local'), rows)).toEqual([]);
  });
  it('a member that is not in the list at all is "нет в списке"', () => {
    expect(unavailableInSet(set('manual', { ids: ['openrouter'], local: false }), rows)[0]).toMatchObject({ id: 'openrouter' });
  });
  it('the label of a choice is plain words', () => {
    expect(modelSetLabel(set('groq+gemini'))).toBe('Groq + Gemini');
    expect(modelSetLabel(set('manual', { ids: ['groq', 'deepseek'], local: true }))).toBe('Вручную: Groq, DeepSeek, Локальная');
  });
});

describe('the router keeps the local model out when the choice does not allow it', () => {
  const providers = [
    { id: 'groq', kind: 'cloud' as const },
    { id: 'gemini', kind: 'cloud' as const },
    { id: 'ollama', kind: 'local' as const },
  ];
  const make = () => createProviderRouter({ providers, cloudEnabled: true, now: () => 0 });

  it('by default the local model is last', () => {
    expect(make().available().map((p) => p.id)).toEqual(['groq', 'gemini', 'ollama']);
  });

  it('with local not allowed it is not in the list, also when every cloud model fails', () => {
    const r = make();
    r.setLocalAllowed(false);
    expect(r.available().map((p) => p.id)).toEqual(['groq', 'gemini']);
    r.report('groq', Object.assign(new Error('x'), { statusCode: 429 }));
    r.report('gemini', Object.assign(new Error('x'), { statusCode: 429 }));
    expect(r.available().map((p) => p.id)).not.toContain('ollama');
  });

  it('a private request always gets the local model, whatever the choice says', () => {
    const r = make();
    r.setLocalAllowed(false);
    expect(r.available({ private: true }).map((p) => p.id)).toEqual(['ollama']);
  });

  it('the choice can be changed back', () => {
    const r = make();
    r.setLocalAllowed(false);
    r.setLocalAllowed(true);
    expect(r.available().map((p) => p.id)).toContain('ollama');
  });
});
