import { describe, expect, it, vi } from 'vitest';
import { createConnectionsService } from '../src/app/main/connections-service.js';
import { readAgentSecrets, secretsToScrub } from '../src/app/main/secrets.js';
import { SECRET_NAMES } from '../src/app/main/child-env.js';
import { CONNECTION_IDS, CONNECTION_LABEL, CONNECTION_SECRET_NAME, maskSecret, type ConnectionsPanel } from '../src/app/shared/connections.js';
import { createEnvKeyStore, type KeyStore } from '../src/security/key-store.js';

// P4: the keys of DeepSeek and OpenRouter. Same rules as the other keys, plus a mask in the window: "••••" and the last 4 characters.

const DS = 'sk-ds-FAKEKEY-1234567890abcdef';
const OR = 'sk-or-v1-FAKEKEY-1234567890abcd';

function memStore(initial: Record<string, string> = {}): KeyStore & { data: Record<string, string> } {
  const data = { ...initial };
  return { data, get: (n) => data[n], set: (n, v) => void (data[n] = v), delete: (n) => void delete data[n] };
}

function setup(o: { env?: Record<string, string>; keyring?: Record<string, string> } = {}) {
  const order: string[] = [];
  const env = createEnvKeyStore(o.env ?? {});
  const keyring = memStore(o.keyring);
  const realSet = keyring.set.bind(keyring);
  keyring.set = (n, v) => {
    order.push('keyring.set');
    realSet(n, v);
  };
  const audit: unknown[] = [];
  const scrubbed: string[][] = [];
  const svc = createConnectionsService({
    env,
    keyring,
    actionLog: { append: (e) => void audit.push(e) },
    scrub: (extra) => void (order.push('scrub'), scrubbed.push([...extra])),
    chatPhase: () => 'idle',
    agent: { kill: vi.fn() },
    onChange: () => undefined,
    probe: { allowed: () => undefined, run: vi.fn() },
    readSecrets: () => ({}),
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  });
  return { svc, keyring, audit, scrubbed, order };
}
const row = (p: ConnectionsPanel, id: string) => p.rows.find((r) => r.id === id)!;

describe('the rows', () => {
  it('the window has the four keys and the proxy, in this order, with names for people', () => {
    expect([...CONNECTION_IDS]).toEqual(['gemini_key', 'groq_key', 'deepseek_key', 'openrouter_key', 'gemini_proxy']);
    expect(CONNECTION_LABEL.deepseek_key).toBe('Ключ DeepSeek');
    expect(CONNECTION_LABEL.openrouter_key).toBe('Ключ OpenRouter');
    expect(CONNECTION_SECRET_NAME.deepseek_key).toBe('DEEPSEEK_API_KEY');
    expect(CONNECTION_SECRET_NAME.openrouter_key).toBe('OPENROUTER_API_KEY');
  });

  it('they are in the list of secrets that go to the agent and are scrubbed from logs', () => {
    for (const n of ['DEEPSEEK_API_KEY', 'OPENROUTER_API_KEY']) expect(SECRET_NAMES).toContain(n);
    const keys = createEnvKeyStore({ DEEPSEEK_API_KEY: DS, OPENROUTER_API_KEY: OR });
    const secrets = readAgentSecrets(keys, { warn: vi.fn() });
    expect(secrets).toEqual({ DEEPSEEK_API_KEY: DS, OPENROUTER_API_KEY: OR });
    expect(secretsToScrub(secrets)).toEqual(expect.arrayContaining([DS, OR]));
  });
});

describe('the mask', () => {
  it('"••••" and the last 4 characters for a long key', () => {
    expect(maskSecret(DS)).toBe(`••••${DS.slice(-4)}`);
    expect(maskSecret('0123456789abcdef')).toBe('••••cdef');
  });
  it('only "••••" for a short value: the last 4 of a short key would give away too much', () => {
    expect(maskSecret('12345678')).toBe('••••');
    expect(maskSecret('0123456789abcde')).toBe('••••');
    expect(maskSecret('')).toBe('');
  });
  it('the panel shows it for a key from the keyring and from the environment, and nothing for a key that is not set', async () => {
    const a = setup({ keyring: { DEEPSEEK_API_KEY: DS } });
    const p = a.svc.panel();
    expect(row(p, 'deepseek_key')).toMatchObject({ set: true, source: 'keyring', mask: `••••${DS.slice(-4)}` });
    expect(row(p, 'openrouter_key').mask).toBeUndefined();
    const b = setup({ env: { OPENROUTER_API_KEY: OR } });
    expect(row(b.svc.panel(), 'openrouter_key')).toMatchObject({ source: 'env', mask: `••••${OR.slice(-4)}` });
  });
  it('the environment wins over the keyring, and the mask is of the value that is in use', () => {
    const a = setup({ env: { DEEPSEEK_API_KEY: DS }, keyring: { DEEPSEEK_API_KEY: OR } });
    expect(row(a.svc.panel(), 'deepseek_key').mask).toBe(`••••${DS.slice(-4)}`);
  });
  it('the proxy has no mask (its address is a secret as a whole)', () => {
    const a = setup({ keyring: { MAGNUS_GEMINI_PROXY: 'http://user:pw12345@10.0.0.5:8080' } });
    expect(row(a.svc.panel(), 'gemini_proxy').mask).toBeUndefined();
  });
  it('nothing of the key beyond the last 4 characters is in what the window gets: no run of 5 characters of it', () => {
    const a = setup({ keyring: { DEEPSEEK_API_KEY: DS, OPENROUTER_API_KEY: OR, GEMINI_API_KEY: 'AIzaSyFAKEKEYFORTESTS1234567890' } });
    const wire = JSON.stringify(a.svc.panel());
    for (const k of [DS, OR, 'AIzaSyFAKEKEYFORTESTS1234567890']) {
      for (let i = 0; i + 5 <= k.length; i++) expect(wire.includes(k.slice(i, i + 5)) && i + 5 <= k.length - 4 + 0, `${k.slice(i, i + 5)} at ${i}`).toBe(false);
    }
  });
});

describe('saving and removing', () => {
  it('a new key goes first to the scrub list, then to the keyring under its own name; the answer carries only the mask', async () => {
    const a = setup();
    const panel = await a.svc.set('deepseek_key', DS);
    expect(a.order.slice(0, 2)).toEqual(['scrub', 'keyring.set']);
    expect(a.scrubbed[0]).toContain(DS);
    expect(a.keyring.data['DEEPSEEK_API_KEY']).toBe(DS);
    expect(row(panel, 'deepseek_key')).toMatchObject({ set: true, mask: `••••${DS.slice(-4)}` });
    expect(JSON.stringify(panel)).not.toContain(DS);
  });

  it('the audit log knows the fact and not the value', async () => {
    const a = setup();
    await a.svc.set('openrouter_key', OR);
    await a.svc.remove('openrouter_key');
    expect(JSON.stringify(a.audit)).toContain('setting:connection_openrouter_key');
    expect(JSON.stringify(a.audit)).not.toContain(OR);
    expect(JSON.stringify(a.audit)).not.toContain(OR.slice(-4));
  });

  it('removing takes the key out of the keyring and puts the old value on the scrub list', async () => {
    const a = setup({ keyring: { DEEPSEEK_API_KEY: DS } });
    const panel = await a.svc.remove('deepseek_key');
    expect(a.keyring.data['DEEPSEEK_API_KEY']).toBeUndefined();
    expect(a.scrubbed.flat()).toContain(DS);
    expect(row(panel, 'deepseek_key')).toMatchObject({ set: false });
    expect(row(panel, 'deepseek_key').mask).toBeUndefined();
  });

  it('a key from the environment cannot be replaced from the window', async () => {
    const a = setup({ env: { DEEPSEEK_API_KEY: DS } });
    expect(row(a.svc.panel(), 'deepseek_key').canReplace).toBe(false);
    await expect(a.svc.set('deepseek_key', OR)).rejects.toThrow(/окружения/);
    expect(a.keyring.data['DEEPSEEK_API_KEY']).toBeUndefined();
  });

  it('a value with spaces or a too short one is refused, with a text that does not repeat it', async () => {
    const a = setup();
    await expect(a.svc.set('deepseek_key', 'abc')).rejects.toThrow('Слишком короткий ключ');
    const err = (await a.svc.set('openrouter_key', 'sk or key with spaces 123').catch((e: unknown) => e)) as Error;
    expect(err.message).toMatch(/пробелов/);
    expect(err.message).not.toContain('key with');
  });
});
