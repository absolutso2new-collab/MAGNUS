import { describe, expect, it } from 'vitest';
import { CLOUD_PRESETS, CLOUD_PROVIDER_IDS, presetById, presetKeyNames, presetModelEnvNames } from '../src/config/provider-presets.js';
import { loadConfig } from '../src/config/providers.js';
import { buildChildEnv, pickConfigEnv, SECRET_NAMES } from '../src/app/main/child-env.js';
import { CLOUD_IDS } from '../src/security/provider-order.js';

// P1: one registry of the cloud providers. Nothing changes for Gemini and Groq: this pins the old values
// and checks that every list that used to be written by hand now comes from the registry.

describe('the registry', () => {
  it('holds Gemini and Groq with the values the app had before, and DeepSeek and OpenRouter after them', () => {
    expect(CLOUD_PROVIDER_IDS).toEqual(['gemini', 'groq', 'deepseek', 'openrouter']);
    expect(presetById('gemini')).toMatchObject({ keyName: 'GEMINI_API_KEY', modelEnv: 'GEMINI_MODEL', defaultModel: 'gemini-flash-lite-latest', host: 'generativelanguage.googleapis.com' });
    expect(presetById('groq')).toMatchObject({ keyName: 'GROQ_API_KEY', modelEnv: 'GROQ_MODEL', defaultModel: 'openai/gpt-oss-120b', host: 'api.groq.com' });
    expect(presetById('ollama')).toBeUndefined(); // the local model is not a cloud preset
  });

  it('every preset is well formed: lower-case id, UPPER_CASE key name, a bare host (no scheme, path or port)', () => {
    for (const p of CLOUD_PRESETS) {
      expect(p.id).toMatch(/^[a-z][a-z0-9_]{1,20}$/);
      expect(p.keyName).toMatch(/^[A-Z][A-Z0-9_]{0,63}$/);
      expect(p.modelEnv).toMatch(/^[A-Z][A-Z0-9_]{0,63}$/);
      expect(p.host).toMatch(/^[a-z0-9.-]+\.[a-z]{2,}$/);
      expect(p.label.length).toBeGreaterThan(0);
    }
    expect(new Set(CLOUD_PRESETS.map((p) => p.id)).size).toBe(CLOUD_PRESETS.length);
    expect(new Set(CLOUD_PRESETS.map((p) => p.keyName)).size).toBe(CLOUD_PRESETS.length);
    expect(new Set(CLOUD_PRESETS.map((p) => p.host)).size).toBe(CLOUD_PRESETS.length);
  });
});

describe('the lists that came from the registry', () => {
  it('the cloud ids of the provider order', () => {
    expect([...CLOUD_IDS]).toEqual([...CLOUD_PROVIDER_IDS]);
  });

  it('the secrets that go to the agent: every key of the registry and the proxy, in the old order', () => {
    expect([...SECRET_NAMES]).toEqual(['GEMINI_API_KEY', 'GROQ_API_KEY', 'DEEPSEEK_API_KEY', 'OPENROUTER_API_KEY', 'MAGNUS_GEMINI_PROXY']);
    for (const k of presetKeyNames()) expect(SECRET_NAMES).toContain(k);
  });

  it('the agent environment never carries a key of the registry, whatever the parent has', () => {
    const parent: Record<string, string> = { PATH: 'C:\\x', SYSTEMROOT: 'C:\\Windows' };
    for (const k of presetKeyNames()) parent[k] = 'SECRET-VALUE-123456';
    const env = buildChildEnv(parent);
    expect(Object.keys(env).filter((n) => presetKeyNames().includes(n))).toEqual([]);
    expect(JSON.stringify(env)).not.toContain('SECRET-VALUE');
  });

  it('the model names are passed to the agent as plain settings, the keys never', () => {
    const parent: Record<string, string> = {};
    for (const k of presetKeyNames()) parent[k] = 'SECRET-VALUE-123456';
    for (const m of presetModelEnvNames()) parent[m] = 'some-model';
    const picked = pickConfigEnv(parent);
    for (const m of presetModelEnvNames()) expect(picked[m]).toBe('some-model');
    for (const k of presetKeyNames()) expect(picked[k]).toBeUndefined();
  });

  it('the config knows exactly the registry: a key makes the provider usable, an unknown id is refused', () => {
    const cfg = loadConfig({ GEMINI_API_KEY: 'g-key-12345678', GROQ_API_KEY: 'q-key-12345678', MAGNUS_PROVIDER_ORDER: 'groq,gemini' }, 'C:\\proj');
    expect(cfg.providers.map((p) => p.id)).toEqual(['groq', 'gemini', 'ollama']);
    expect(cfg.providers.find((p) => p.id === 'groq')?.model).toBe('openai/gpt-oss-120b');
    expect(() => loadConfig({ MAGNUS_PROVIDER_ORDER: 'nope' }, 'C:\\proj')).toThrow(/Unknown provider "nope" .*known: gemini, groq, deepseek, openrouter, ollama/);
    // a name from the object prototype is not a provider
    expect(() => loadConfig({ MAGNUS_PROVIDER_ORDER: 'constructor' }, 'C:\\proj')).toThrow(/Unknown provider/);
    const noKeys = loadConfig({}, 'C:\\proj');
    expect(noKeys.skipped.map((s) => s.id).sort()).toEqual(['deepseek', 'gemini', 'groq', 'openrouter']);
  });
});
