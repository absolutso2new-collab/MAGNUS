import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/providers.js';

const ROOT = path.resolve('C:/work/magnus');
const KEYS = { GEMINI_API_KEY: 'AIzaSyA1234567890abcdefghijklmnopqrstuv', GROQ_API_KEY: 'gsk_abcdefghijklmnopqrstuvwxyz0123' };
const load = (env: Record<string, string | undefined> = {}) => loadConfig(env, ROOT);
const ids = (env?: Record<string, string | undefined>) => load(env).providers.map((p) => p.id);

describe('providers config', () => {
  it('default order is gemini, groq, ollama (provisional: the owner decides after the connectivity check)', () => {
    expect(ids(KEYS)).toEqual(['gemini', 'groq', 'ollama']);
  });

  it('a cloud provider without a key is left out and reported as skipped', () => {
    const c = load({ GROQ_API_KEY: KEYS.GROQ_API_KEY });
    expect(c.providers.map((p) => p.id)).toEqual(['groq', 'ollama']);
    expect(c.skipped).toEqual([
      { id: 'gemini', reason: 'no GEMINI_API_KEY' },
      { id: 'deepseek', reason: 'no DEEPSEEK_API_KEY' },
      { id: 'openrouter', reason: 'no OPENROUTER_API_KEY' },
    ]);
  });

  it('the cloud order comes from MAGNUS_PROVIDER_ORDER', () => {
    expect(ids({ ...KEYS, MAGNUS_PROVIDER_ORDER: 'groq,gemini,ollama' })).toEqual(['groq', 'gemini', 'ollama']);
  });

  it('the local provider is always last, wherever the variable puts it (as in ARCHITECTURE.md)', () => {
    expect(ids({ ...KEYS, MAGNUS_PROVIDER_ORDER: 'ollama,groq,gemini' })).toEqual(['groq', 'gemini', 'ollama']);
    expect(ids({ ...KEYS, MAGNUS_PROVIDER_ORDER: 'groq,ollama,gemini' })).toEqual(['groq', 'gemini', 'ollama']);
    expect(ids({ ...KEYS, MAGNUS_PROVIDER_ORDER: 'ollama' })).toEqual(['ollama']);
  });

  it('unknown provider ids in the order are an error, not silently dropped', () => {
    expect(() => load({ MAGNUS_PROVIDER_ORDER: 'gemini,skynet' })).toThrow(/skynet/);
  });

  it('the local provider is always present, even if the order forgets it', () => {
    expect(ids({ ...KEYS, MAGNUS_PROVIDER_ORDER: 'groq' })).toEqual(['groq', 'ollama']);
  });

  it.each(['off', '0', 'false', 'OFF'])('MAGNUS_CLOUD=%s disables the cloud', (v) => {
    expect(load({ ...KEYS, MAGNUS_CLOUD: v }).cloudEnabled).toBe(false);
  });

  it('cloud is on by default', () => {
    expect(load(KEYS).cloudEnabled).toBe(true);
  });

  it('ollama defaults: model, host, explicit num_ctx, think off', () => {
    const o = load().ollama;
    expect(o).toMatchObject({ model: 'reecdev/qwen3.5-lowvram:9b', host: 'http://127.0.0.1:11434', numCtx: 20_480, think: false });
  });

  it('ollama settings can be overridden', () => {
    const o = load({ OLLAMA_MODEL: 'qwen3.5:9b', OLLAMA_NUM_CTX: '4096', MAGNUS_THINK: 'true' }).ollama;
    expect(o).toMatchObject({ model: 'qwen3.5:9b', numCtx: 4096, think: true });
  });

  it.each(['abc', '100', '1000000', '8192.5'])('invalid OLLAMA_NUM_CTX=%s is rejected', (v) => {
    expect(() => load({ OLLAMA_NUM_CTX: v })).toThrow(/OLLAMA_NUM_CTX/);
  });

  it('folders are absolute and under the project root; storage is a file under .mastra', () => {
    const c = load();
    expect(c.sandboxDir).toBe(path.join(ROOT, 'sandbox'));
    expect(c.docsDir).toBe(path.join(ROOT, 'docs'));
    expect(c.logsDir).toBe(path.join(ROOT, 'logs'));
    expect(c.backupDir).toBe(path.join(ROOT, 'logs', 'backups'));
    expect(c.storageUrl.startsWith('file:')).toBe(true);
    expect(c.storageUrl.replace(/\\/g, '/')).toContain('/.mastra/');
  });

  it('permissions are on by default and can be turned off with env flags', () => {
    expect(load().permissions).toEqual({ readFiles: true, writeFiles: true });
    expect(load({ MAGNUS_ALLOW_WRITE: '0' }).permissions).toEqual({ readFiles: true, writeFiles: false });
    expect(load({ MAGNUS_ALLOW_READ: 'off', MAGNUS_ALLOW_WRITE: 'off' }).permissions).toEqual({ readFiles: false, writeFiles: false });
  });

  it('approval and limits have the agreed defaults', () => {
    const c = load();
    expect(c.approvalTtlMs).toBe(5 * 60_000);
    expect(c.sweepIntervalMs).toBe(60_000);
    expect(c.maxSteps).toBe(20);
  });

  it('collects the secret values so the loggers can scrub them, but never exposes them in provider entries', () => {
    const c = load(KEYS);
    expect(c.secrets).toEqual(expect.arrayContaining([KEYS.GEMINI_API_KEY, KEYS.GROQ_API_KEY]));
    expect(JSON.stringify(c.providers)).not.toContain(KEYS.GEMINI_API_KEY);
  });
});
