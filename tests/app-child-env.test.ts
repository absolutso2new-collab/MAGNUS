import { describe, expect, it } from 'vitest';
import { buildChildEnv, pickConfigEnv, redactChildOutput, SECRET_NAMES } from '../src/app/main/child-env.js';

const parent = {
  PATH: 'C:\\Windows',
  SystemRoot: 'C:\\Windows',
  TEMP: 'C:\\Temp',
  GEMINI_API_KEY: 'AIzaSECRET',
  GROQ_API_KEY: 'gsk_SECRET',
  MAGNUS_GEMINI_PROXY: 'http://u:p@10.0.0.5:8080',
  TELEGRAM_BOT_TOKEN: '123:abc',
  HTTPS_PROXY: 'http://u:p@10.0.0.6:8080',
  http_proxy: 'http://u:p@10.0.0.6:8080',
  AWS_SECRET_ACCESS_KEY: 'x',
  GITHUB_TOKEN: 'ghp_x',
  MAGNUS_CLOUD: 'on',
  MAGNUS_PROVIDER_ORDER: 'gemini,groq,ollama',
  OLLAMA_HOST: 'http://127.0.0.1:11434',
  OLLAMA_API_KEY: 'should-not-pass',
  GEMINI_MODEL: 'gemini-flash-lite-latest',
  RANDOM_OTHER: 'x',
};

describe('buildChildEnv (the environment of the agent process)', () => {
  const env = buildChildEnv(parent);

  it('keeps only what Windows and Node need to run', () => {
    expect(env.PATH).toBe('C:\\Windows');
    expect(env.SystemRoot).toBe('C:\\Windows');
    expect(env.TEMP).toBe('C:\\Temp');
  });

  it('contains no key, token, secret or proxy variable, whatever its name', () => {
    const dump = JSON.stringify(env);
    for (const bad of ['AIzaSECRET', 'gsk_SECRET', 'u:p@', '123:abc', 'ghp_x', 'should-not-pass', '10.0.0.5', '10.0.0.6']) expect(dump).not.toContain(bad);
    for (const name of Object.keys(env)) expect(name).not.toMatch(/KEY|TOKEN|SECRET|PASSWORD|PROXY|AUTH|CRED/i);
  });

  it('does not copy unrelated variables', () => {
    expect(env.RANDOM_OTHER).toBeUndefined();
  });
});

describe('pickConfigEnv (non-secret settings sent in the init message)', () => {
  it('passes MAGNUS_*, OLLAMA_* and model names, but never a secret name', () => {
    const cfg = pickConfigEnv(parent);
    expect(cfg).toMatchObject({ MAGNUS_CLOUD: 'on', MAGNUS_PROVIDER_ORDER: 'gemini,groq,ollama', OLLAMA_HOST: 'http://127.0.0.1:11434', GEMINI_MODEL: 'gemini-flash-lite-latest' });
    expect(cfg.OLLAMA_API_KEY).toBeUndefined();
    expect(cfg.MAGNUS_GEMINI_PROXY).toBeUndefined();
    expect(cfg.GEMINI_API_KEY).toBeUndefined();
  });

  it('lists the secret names that travel only in the init message', () => {
    expect(SECRET_NAMES).toEqual(['GEMINI_API_KEY', 'GROQ_API_KEY', 'DEEPSEEK_API_KEY', 'OPENROUTER_API_KEY', 'MAGNUS_GEMINI_PROXY']);
  });
});

describe('redactChildOutput (stdout/stderr of the agent process go to the log)', () => {
  it('removes secrets and the proxy address from child output', () => {
    const line = 'Error: 403 at https://x?key=AIzaSECRET via http://u:p@10.0.0.5:8080 and gsk_SECRET';
    const out = redactChildOutput(line, ['AIzaSECRET', 'gsk_SECRET', 'http://u:p@10.0.0.5:8080', '10.0.0.5:8080']);
    expect(out).not.toMatch(/AIzaSECRET|gsk_SECRET|u:p@|10\.0\.0\.5/);
  });
  it('cuts very long output', () => {
    expect(redactChildOutput('x'.repeat(10_000), []).length).toBeLessThanOrEqual(2100);
  });
});
