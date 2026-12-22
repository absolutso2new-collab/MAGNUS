import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { createConnectionsService } from '../src/app/main/connections-service.js';
import { probeRefusal } from '../src/app/main/probe-gate.js';
import { createEnvKeyStore } from '../src/security/key-store.js';

// Audit finding 1: the checks of the providers (and the tool test) are refused whenever "Облако" is off, whoever switched it off.

const KEY = 'sk-live-FAKEKEY-1234567890abcdef';
const on = { value: true, locked: false };

describe('probeRefusal', () => {
  it('cloud on and the app running: no refusal', () => {
    expect(probeRefusal({ stopped: false, cloud: on })).toBeUndefined();
  });
  it('cloud switched off by the owner (not locked) is a refusal', () => {
    expect(probeRefusal({ stopped: false, cloud: { value: false, locked: false } })).toMatch(/«Облако» выключено/);
  });
  it('cloud locked by the environment is a refusal with its own reason', () => {
    expect(probeRefusal({ stopped: false, cloud: { value: false, locked: true, reason: 'Запрещено переменной MAGNUS_CLOUD' } })).toMatch(/MAGNUS_CLOUD/);
  });
  it('a stopped app is a refusal, before anything else', () => {
    expect(probeRefusal({ stopped: true, cloud: on })).toMatch(/остановлено/);
  });
  it('no data about the cloud switch is a refusal too (the safe side)', () => {
    expect(probeRefusal({ stopped: false, cloud: undefined })).toBeDefined();
  });
});

describe('with the cloud off by the owner, consent and key present: nothing is sent', () => {
  function setup(cloud: { value: boolean; locked: boolean; reason?: string }) {
    const run = vi.fn(async () => ({ target: 'deepseek' as const, verdict: 'ok' as const, reason: 'x', viaProxy: false }));
    const tool = vi.fn(async () => ({ target: 'deepseek' as const, verdict: 'ok' as const, reason: 'x' }));
    const svc = createConnectionsService({
      env: createEnvKeyStore({}),
      keyring: { get: () => undefined, set: () => undefined, delete: () => undefined },
      actionLog: { append: vi.fn() },
      scrub: vi.fn(),
      chatPhase: () => 'idle',
      agent: { kill: vi.fn() },
      onChange: () => undefined,
      probe: { allowed: () => probeRefusal({ stopped: false, cloud }), run, tool },
      readSecrets: () => ({ DEEPSEEK_API_KEY: KEY, OPENROUTER_API_KEY: KEY }),
      consent: () => true,
      log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    return { svc, run, tool };
  }

  it('the check and the tool test of both providers are refused and the request code is not reached', async () => {
    const { svc, run, tool } = setup({ value: false, locked: false });
    for (const target of ['deepseek', 'openrouter'] as const) {
      await expect(svc.probe(target)).rejects.toThrow(/«Облако» выключено/);
      await expect(svc.probeTool(target)).rejects.toThrow(/«Облако» выключено/);
    }
    expect(run).not.toHaveBeenCalled();
    expect(tool).not.toHaveBeenCalled();
  });

  it('with the cloud on they go through', async () => {
    const { svc, run } = setup(on);
    await svc.probe('deepseek');
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe('the app uses this gate', () => {
  it('index.ts takes the refusal from probeRefusal, not from its own condition', () => {
    const src = readFileSync('src/app/main/index.ts', 'utf8');
    expect(src).toMatch(/probeRefusal\(/);
    expect(src).not.toMatch(/cloud && !cloud\.value && cloud\.locked/);
  });
});
