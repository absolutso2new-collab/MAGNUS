import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createConsentService } from '../src/app/main/consent-service.js';
import { readAgentSecrets, secretsToScrub } from '../src/app/main/secrets.js';
import { unusableProviders } from '../src/app/main/provider-availability.js';
import { openSettingsStore, type SettingsStore } from '../src/app/main/settings-store.js';
import { loadConfig } from '../src/config/providers.js';
import { classifyError, COOLDOWN } from '../src/core/error-classifier.js';
import { createProviderRouter } from '../src/core/router.js';
import { createEnvKeyStore } from '../src/security/key-store.js';
import { clampRunOrder, CLOUD_IDS } from '../src/security/provider-order.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

// P5: the owner's consent for DeepSeek and OpenRouter, the order, the router and the private mode with four cloud providers.

const DS = 'sk-ds-FAKEKEY-1234567890abcdef';
const OR = 'sk-or-v1-FAKEKEY-1234567890abcd';
const GEM = 'AIzaSyFAKEKEYFORTESTS1234567890';
const GROQ = 'gsk_FAKEKEYFORTESTS1234567890';

let p: TmpProject;
let settings: SettingsStore;
const audit = vi.fn();

beforeEach(async () => {
  p = makeTmpProject();
  audit.mockClear();
  settings = await openSettingsStore({ url: `file:${join(p.root, 'state.db').split(String.fromCharCode(92)).join('/')}`, actionLog: { append: vi.fn() } });
});
afterEach(async () => {
  await settings.close();
  try {
    p.cleanup();
  } catch {
    // libsql keeps the file handle until garbage collection on Windows
  }
});

const consentService = (onChange = vi.fn()) => createConsentService({ settings, actionLog: { append: audit }, onChange });

describe('the consent', () => {
  it('is off for DeepSeek and OpenRouter until the owner gives it; Gemini and Groq need none', async () => {
    const c = consentService();
    await c.load();
    expect(c.state()).toEqual({ deepseek: false, openrouter: false });
    expect(c.allowed('deepseek')).toBe(false);
    expect(c.allowed('openrouter')).toBe(false);
    expect(c.allowed('gemini')).toBe(true);
    expect(c.allowed('groq')).toBe(true);
    expect(c.allowed('ollama')).toBe(true);
    expect(c.allowed('nonsense')).toBe(false);
  });

  it('is given and taken back one provider at a time, is stored, survives a restart, is audited and tells the app', async () => {
    const onChange = vi.fn();
    const c = consentService(onChange);
    await c.load();
    expect(await c.set('deepseek', true)).toEqual({ deepseek: true, openrouter: false });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(audit.mock.calls[0]![0]).toMatchObject({ tool: 'setting:provider_consent_deepseek', args: { value: true }, decision: 'auto' });
    const again = consentService();
    await again.load();
    expect(again.allowed('deepseek')).toBe(true);
    expect(again.allowed('openrouter')).toBe(false);
    expect(await again.set('deepseek', false)).toEqual({ deepseek: false, openrouter: false });
  });

  it('only a provider that needs it can be changed; the rest is refused and nothing is written', async () => {
    const c = consentService();
    await c.load();
    for (const id of ['gemini', 'groq', 'ollama', 'x', '', '__proto__', 'constructor']) await expect(c.set(id, true), id).rejects.toThrow(/Неизвестный провайдер|не требует/);
    await expect(c.set('deepseek', 'yes' as never)).rejects.toThrow();
    expect(await settings.getRaw('provider_consent')).toBeUndefined();
    expect(audit).not.toHaveBeenCalled();
  });

  it('a damaged stored value means "no consent" (the safe side)', async () => {
    for (const bad of ['not json', '[]', '{"deepseek":"true"}', '{"deepseek":1}', 'null', '{"__proto__":{"deepseek":true}}']) {
      await settings.setRaw('provider_consent', bad);
      const c = consentService();
      await c.load();
      expect(c.allowed('deepseek'), bad).toBe(false);
    }
    await settings.setRaw('provider_consent', '{"deepseek":true,"gemini":true,"junk":true}');
    const c = consentService();
    await c.load();
    expect(c.state()).toEqual({ deepseek: true, openrouter: false });
  });

  it('a write that fails leaves the consent as it was', async () => {
    const c = consentService();
    await c.load();
    await settings.close();
    await expect(c.set('deepseek', true)).rejects.toBeTruthy();
    expect(c.allowed('deepseek')).toBe(false);
    settings = await openSettingsStore({ url: `file:${join(p.root, 'state.db').split(String.fromCharCode(92)).join('/')}`, actionLog: { append: vi.fn() } });
  });
});

describe('the key is not given to the agent without the consent', () => {
  const keys = createEnvKeyStore({ GEMINI_API_KEY: GEM, GROQ_API_KEY: GROQ, DEEPSEEK_API_KEY: DS, OPENROUTER_API_KEY: OR });
  const log = { warn: vi.fn() };

  it('withheld: DeepSeek and OpenRouter keys stay in main; Gemini and Groq go as before', () => {
    const s = readAgentSecrets(keys, log, { withhold: (name) => name === 'DEEPSEEK_API_KEY' || name === 'OPENROUTER_API_KEY' });
    expect(s).toEqual({ GEMINI_API_KEY: GEM, GROQ_API_KEY: GROQ });
    expect(JSON.stringify(s)).not.toContain(DS);
    expect(JSON.stringify(s)).not.toContain(OR);
  });

  it('with the consent of one, only that key goes', () => {
    const s = readAgentSecrets(keys, log, { withhold: (name) => name === 'OPENROUTER_API_KEY' });
    expect(s['DEEPSEEK_API_KEY']).toBe(DS);
    expect(s['OPENROUTER_API_KEY']).toBeUndefined();
  });

  it('without a rule nothing is withheld (the list for the log scrubbers holds every key the app knows)', () => {
    const all = readAgentSecrets(keys, log);
    expect(secretsToScrub(all)).toEqual(expect.arrayContaining([GEM, GROQ, DS, OR]));
  });
});

describe('what the owner sees as the reason why a provider is not in use', () => {
  const cfgOf = (env: Record<string, string>) => loadConfig({ ...env }, 'C:\\proj');
  const consent = (...ids: string[]) => (id: string) => ids.includes(id);

  it('a key that is set but not consented says "нужно согласие", not "нет ключа"', () => {
    // main withholds the key, so the agent-side config sees none; the window must still say what is missing
    const cfg = cfgOf({});
    const rows = unusableProviders({ cfg, rawSecrets: { DEEPSEEK_API_KEY: DS }, consent: consent() });
    expect(rows.find((r) => r.id === 'deepseek')).toEqual({ id: 'deepseek', reason: 'нужно согласие на отправку данных' });
    expect(rows.find((r) => r.id === 'openrouter')).toEqual({ id: 'openrouter', reason: 'нет ключа' });
  });

  it('with the consent and the key a provider is not in the list; OpenRouter without a model says so', () => {
    const cfg = cfgOf({ DEEPSEEK_API_KEY: DS, OPENROUTER_API_KEY: OR });
    const rows = unusableProviders({ cfg, rawSecrets: { DEEPSEEK_API_KEY: DS, OPENROUTER_API_KEY: OR }, consent: consent('deepseek', 'openrouter') });
    expect(rows.find((r) => r.id === 'deepseek')).toBeUndefined();
    expect(rows.find((r) => r.id === 'openrouter')).toEqual({ id: 'openrouter', reason: 'не выбрана модель' });
  });

  it('Gemini and Groq without a key say "нет ключа" as before', () => {
    const rows = unusableProviders({ cfg: cfgOf({}), rawSecrets: {}, consent: consent() });
    expect(rows.filter((r) => ['gemini', 'groq'].includes(r.id))).toEqual([
      { id: 'gemini', reason: 'нет ключа' },
      { id: 'groq', reason: 'нет ключа' },
    ]);
  });
});

describe('the order and the router with four cloud providers', () => {
  const ALL = { GEMINI_API_KEY: GEM, GROQ_API_KEY: GROQ, DEEPSEEK_API_KEY: DS, OPENROUTER_API_KEY: OR, OPENROUTER_MODEL: 'a/b' };
  const cfg = () => loadConfig(ALL, 'C:\\proj');

  it('the default order has all four, then Ollama; they are known to the order of the owner', () => {
    expect(cfg().providers.map((p) => p.id)).toEqual(['gemini', 'groq', 'deepseek', 'openrouter', 'ollama']);
    expect([...CLOUD_IDS]).toEqual(['gemini', 'groq', 'deepseek', 'openrouter']);
    expect(clampRunOrder(['openrouter', 'deepseek', 'gemini', 'ollama', 'evil'], ['gemini', 'deepseek', 'openrouter'])).toEqual(['openrouter', 'deepseek', 'gemini']);
  });

  const router = (cloudEnabled = true) => createProviderRouter({ providers: cfg().providers, cloudEnabled, now: () => 0 });

  it('a private request gets only Ollama, whatever the order and whichever providers have keys', () => {
    const r = router();
    expect(r.available({ private: true }).map((p) => p.id)).toEqual(['ollama']);
    r.setOrder(['openrouter', 'deepseek', 'groq', 'gemini']);
    expect(r.available({ private: true }).map((p) => p.id)).toEqual(['ollama']);
  });

  it('with "Облако" off only Ollama is used, for every request', () => {
    const r = router(false);
    r.setOrder(['deepseek', 'openrouter']);
    expect(r.available({}).map((p) => p.id)).toEqual(['ollama']);
    expect(r.available({ private: false }).map((p) => p.id)).toEqual(['ollama']);
  });

  it('a request that may go to the cloud uses the owner\'s order, and Ollama is always last', () => {
    const r = router();
    r.setOrder(['openrouter', 'deepseek']);
    expect(r.available({}).map((p) => p.id)).toEqual(['openrouter', 'deepseek', 'ollama']);
  });

  it('a provider that failed pauses; the others go on', () => {
    const r = router();
    r.report('deepseek', { status: 402, message: 'Insufficient Balance' });
    expect(r.available({}).map((p) => p.id)).toEqual(['gemini', 'groq', 'openrouter', 'ollama']);
    r.report('openrouter', { status: 429, message: 'rate' });
    expect(r.available({}).map((p) => p.id)).toEqual(['gemini', 'groq', 'ollama']);
  });
});

describe('"402": no money or a spent key limit', () => {
  it('puts the provider on a pause and has its own reason', () => {
    const d = classifyError({ status: 402, message: 'Insufficient Balance' });
    expect(d).toMatchObject({ kind: 'payment', action: 'cooldown' });
    expect(d.cooldownMs).toBe(COOLDOWN.paymentMs);
  });
  it('a hint to wait (Retry-After) shortens the pause, but not beyond the common upper bound', () => {
    expect(classifyError({ status: 402, retryAfterSeconds: 90 }).cooldownMs).toBe(90_000);
    expect(classifyError({ status: 402, retryAfterSeconds: 999_999 }).cooldownMs).toBe(COOLDOWN.rateLimitMaxMs);
  });
});
