import { describe, expect, it, vi } from 'vitest';
import { ConnectionError, createConnectionsService } from '../src/app/main/connections-service.js';
import type { ProbeResult } from '../src/app/shared/connections.js';
import { createEnvKeyStore, KeyStoreError, type KeyStore } from '../src/security/key-store.js';

const KEY = 'AIzaSyFAKEKEYFORTESTS1234567890';
const KEY2 = 'AIzaSyOTHERKEYFORTESTS0987654321';
const PROXY = 'http://proxyuser:S3cretPw@10.0.0.5:8080';
const NAMES = ['GEMINI_API_KEY', 'GROQ_API_KEY', 'MAGNUS_GEMINI_PROXY'];

function memStore(initial: Record<string, string> = {}, opts: { failSet?: boolean } = {}): KeyStore & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    get: (n) => data[n],
    set: (n, v) => {
      if (opts.failSet) throw new KeyStoreError('Keyring write failed');
      data[n] = v;
    },
    delete: (n) => void delete data[n],
  };
}

type Phase = 'idle' | 'thinking' | 'awaiting_approval' | 'stopped';

function setup(o: { env?: Record<string, string>; keyring?: Record<string, string>; phase?: Phase; failSet?: boolean; probeAllowed?: string; probeRun?: () => Promise<ProbeResult> } = {}) {
  const order: string[] = [];
  const env = createEnvKeyStore(o.env ?? {});
  const keyring = memStore(o.keyring, { failSet: o.failSet });
  const realSet = keyring.set.bind(keyring);
  keyring.set = (n, v) => {
    order.push('keyring.set');
    realSet(n, v);
  };
  const state = { phase: (o.phase ?? 'idle') as Phase };
  const audit: unknown[] = [];
  const logs: unknown[] = [];
  const changes: unknown[] = [];
  const scrubbed: string[][] = [];
  const agent = { kill: vi.fn(() => void order.push('agent.kill')) };
  const probeRun = vi.fn(o.probeRun ?? (async () => ({ target: 'gemini', verdict: 'ok', ms: 900, reason: 'Ответ получен', viaProxy: true }) as ProbeResult));
  const log = (m: string, f?: Record<string, unknown>) => void (order.push('log'), logs.push([m, f]));
  const svc = createConnectionsService({
    env,
    keyring,
    actionLog: { append: (e) => void (order.push('audit'), audit.push(e)) },
    scrub: (extra) => void (order.push('scrub'), scrubbed.push([...extra])),
    chatPhase: () => state.phase,
    agent,
    onChange: (p) => void changes.push(p),
    onKeysChanged: () => void order.push('keysChanged'),
    probe: { allowed: () => o.probeAllowed, run: probeRun },
    readSecrets: () => Object.fromEntries(NAMES.flatMap((n) => { const v = env.get(n) ?? keyring.get(n); return v ? [[n, v]] : []; })),
    log: { info: log, warn: log, error: log },
  });
  return { svc, env, keyring, state, audit, logs, changes, scrubbed, agent, order, probeRun };
}

const everything = (...parts: unknown[]) => JSON.stringify(parts);

describe('connections: the value never goes back to the window', () => {
  it('the panel, the result of set and every change event hold no secret value', async () => {
    const t = setup();
    const result = await t.svc.set('gemini_key', KEY);
    await t.svc.set('gemini_proxy', PROXY);
    const text = everything(result, t.svc.panel(), t.changes);
    for (const secret of [KEY, PROXY, 'S3cretPw', 'proxyuser', '10.0.0.5']) expect(text).not.toContain(secret);
  });

  it('the panel only says set / not set and where the value comes from', () => {
    const t = setup({ keyring: { GROQ_API_KEY: 'gsk_abcdefghijklmnopqrstuvwxyz' }, env: { GEMINI_API_KEY: KEY } });
    const rows = Object.fromEntries(t.svc.panel().rows.map((r) => [r.id, r]));
    expect(rows.gemini_key).toMatchObject({ set: true, source: 'env' });
    expect(rows.groq_key).toMatchObject({ set: true, source: 'keyring' });
    expect(rows.gemini_proxy).toMatchObject({ set: false, source: 'none' });
    for (const r of Object.values(rows)) expect(Object.keys(r)).not.toContain('value');
  });
});

describe('connections: saving', () => {
  it('writes into the keyring and the source becomes "keyring"', async () => {
    const t = setup();
    await t.svc.set('groq_key', 'gsk_abcdefghijklmnopqrstuvwxyz');
    expect(t.keyring.data.GROQ_API_KEY).toBe('gsk_abcdefghijklmnopqrstuvwxyz');
    expect(t.svc.panel().rows.find((r) => r.id === 'groq_key')).toMatchObject({ set: true, source: 'keyring', canReplace: true, canRemove: true });
  });

  it('the environment wins: a value from the environment cannot be replaced, and the reason is given', async () => {
    const t = setup({ env: { GEMINI_API_KEY: KEY } });
    await expect(t.svc.set('gemini_key', KEY2)).rejects.toThrow(/окружени/i);
    expect(t.keyring.data.GEMINI_API_KEY).toBeUndefined();
    const row = t.svc.panel().rows.find((r) => r.id === 'gemini_key')!;
    expect(row).toMatchObject({ canReplace: false, canRemove: false });
    expect(row.note).toMatch(/окружени/i);
    await expect(t.svc.remove('gemini_key')).rejects.toThrow(/окружени/i);
    expect(t.agent.kill).not.toHaveBeenCalled();
  });

  it('removing deletes only the keyring copy; the environment value stays and still wins', async () => {
    const t = setup({ env: { GEMINI_API_KEY: KEY }, keyring: { GEMINI_API_KEY: KEY2 } });
    const row = t.svc.panel().rows.find((r) => r.id === 'gemini_key')!;
    expect(row).toMatchObject({ source: 'env', canRemove: true, canReplace: false });
    await t.svc.remove('gemini_key');
    expect(t.keyring.data.GEMINI_API_KEY).toBeUndefined();
    expect(t.env.get('GEMINI_API_KEY')).toBe(KEY);
    expect(t.svc.panel().rows.find((r) => r.id === 'gemini_key')).toMatchObject({ set: true, source: 'env' });
  });

  it('a removal of something that is not set is refused', async () => {
    const t = setup();
    await expect(t.svc.remove('groq_key')).rejects.toBeInstanceOf(ConnectionError);
  });
});

describe('connections: the format of a value is checked, the answer never echoes it', () => {
  const bad: Array<[string, string, string]> = [
    ['empty', 'gemini_key', ''],
    ['too long', 'gemini_key', 'A'.repeat(2001)],
    ['a space inside', 'gemini_key', 'AIzaSy FAKEKEYFORTESTS1234'],
    ['a leading space', 'gemini_key', ' AIzaSyFAKEKEYFORTESTS1234'],
    ['a newline', 'gemini_key', 'AIzaSyFAKEKEYFORTESTS1234\n'],
    ['a tab', 'groq_key', 'gsk_abcdefghijklmnop\tqrstuvwxyz'],
    ['a control character', 'groq_key', 'gsk_abcdefghijklmnop\u0007qrstuvwxyz'],
    ['a zero-width character', 'groq_key', 'gsk_abcdefghijklmnop​qrstuvwxyz'],
    ['too short for a key', 'groq_key', 'abc'],
    ['a proxy that is not a URL', 'gemini_proxy', 'not-a-proxy'],
    ['a proxy with a bad scheme and a password', 'gemini_proxy', 'socks5://user:TopSecretPw@10.1.1.1:1080'],
    ['a proxy with a password and no host', 'gemini_proxy', 'http://user:TopSecretPw@'],
  ];
  it.each(bad)('%s is refused: nothing is written, nothing is applied, no echo', async (_name, id, value) => {
    const t = setup();
    let message = '';
    await t.svc.set(id as never, value).catch((e: Error) => void (message = e.message));
    expect(message).not.toBe('');
    for (const part of [value, 'TopSecretPw', '10.1.1.1']) if (part.length >= 3) expect(message).not.toContain(part);
    expect(t.keyring.data).toEqual({});
    expect(t.agent.kill).not.toHaveBeenCalled();
    expect(everything(t.audit, t.logs)).not.toContain('TopSecretPw');
    expect(t.audit.every((a) => (a as { result: string }).result !== 'changed')).toBe(true);
  });

  it('an exact 2000-character key is accepted, 2001 is not', async () => {
    const t = setup();
    await t.svc.set('groq_key', 'g'.repeat(2000));
    await expect(t.svc.set('groq_key', 'g'.repeat(2001))).rejects.toBeInstanceOf(ConnectionError);
  });

  it('a good proxy address is accepted', async () => {
    const t = setup();
    await t.svc.set('gemini_proxy', PROXY);
    expect(t.keyring.data.MAGNUS_GEMINI_PROXY).toBe(PROXY);
  });
});

describe('connections: the secret does not leak into errors, logs or the journal', () => {
  it('a failing keyring gives a generic message without the value; logs and journal are clean', async () => {
    const t = setup({ failSet: true });
    let message = '';
    await t.svc.set('gemini_key', KEY).catch((e: Error) => void (message = e.message));
    expect(message).not.toBe('');
    expect(everything(message, t.logs, t.audit, t.changes)).not.toContain(KEY);
  });

  it('the journal gets "changed" and "deleted" with no value', async () => {
    const t = setup();
    await t.svc.set('gemini_key', KEY);
    await t.svc.remove('gemini_key');
    expect(t.audit).toEqual([
      { tool: 'setting:connection_gemini_key', args: {}, decision: 'auto', result: 'changed' },
      { tool: 'setting:connection_gemini_key', args: {}, decision: 'auto', result: 'deleted' },
    ]);
    expect(everything(t.audit, t.logs)).not.toContain(KEY);
  });
});

describe('connections: the scrub list is updated before the new value can reach any log', () => {
  it('scrub (with the new value) comes before the keyring write, the journal, any log and the agent stop', async () => {
    const t = setup();
    await t.svc.set('gemini_key', KEY);
    expect(t.order[0]).toBe('scrub');
    expect(t.scrubbed[0]).toContain(KEY);
    expect(t.order.indexOf('scrub')).toBeLessThan(t.order.indexOf('keyring.set'));
    for (const later of ['audit', 'log', 'agent.kill', 'keysChanged']) {
      const i = t.order.indexOf(later);
      if (i >= 0) expect(i).toBeGreaterThan(t.order.indexOf('keyring.set'));
    }
  });

  it('for a proxy the password, the user and the host are scrubbed too', async () => {
    const t = setup();
    await t.svc.set('gemini_proxy', PROXY);
    expect(t.scrubbed[0]).toEqual(expect.arrayContaining([PROXY, 'S3cretPw', 'proxyuser', '10.0.0.5:8080']));
  });

  it('an old value stays in the scrub list when it is replaced or removed (the running agent may still hold it)', async () => {
    const t = setup({ keyring: { GROQ_API_KEY: 'gsk_oldoldoldoldoldoldoldold' } });
    await t.svc.set('groq_key', 'gsk_newnewnewnewnewnewnewnew');
    expect(t.scrubbed.flat()).toContain('gsk_oldoldoldoldoldoldoldold');
    await t.svc.remove('groq_key');
    expect(t.scrubbed.flat()).toContain('gsk_newnewnewnewnewnewnewnew');
  });
});

describe('connections: when the agent picks up the change', () => {
  it('idle: the agent process is stopped at once, the next request starts it with the new value', async () => {
    const t = setup();
    await t.svc.set('gemini_key', KEY);
    expect(t.agent.kill).toHaveBeenCalledTimes(1);
    expect(t.svc.panel().apply).toBe('none');
  });

  it.each(['thinking', 'awaiting_approval'] as const)('%s: not during a request; it is applied when the request ends', async (phase) => {
    const t = setup({ phase });
    await t.svc.set('gemini_key', KEY);
    await t.svc.set('groq_key', 'gsk_abcdefghijklmnopqrstuvwxyz');
    expect(t.agent.kill).not.toHaveBeenCalled();
    expect(t.svc.panel().apply).toBe('after_request');
    t.svc.onChatPhase(phase); // still busy: nothing
    expect(t.agent.kill).not.toHaveBeenCalled();
    t.state.phase = 'idle';
    t.svc.onChatPhase('idle');
    expect(t.agent.kill).toHaveBeenCalledTimes(1); // one stop for both changes
    expect(t.svc.panel().apply).toBe('none');
    t.svc.onChatPhase('idle');
    expect(t.agent.kill).toHaveBeenCalledTimes(1);
  });

  it('stopped by the kill switch: the agent is NOT touched, the value waits for "Продолжить"', async () => {
    const t = setup({ phase: 'stopped' });
    await t.svc.set('gemini_key', KEY);
    expect(t.agent.kill).not.toHaveBeenCalled();
    expect(t.svc.panel().apply).toBe('after_continue');
    t.svc.onChatPhase('stopped');
    expect(t.agent.kill).not.toHaveBeenCalled();
    t.state.phase = 'idle'; // the owner pressed "Продолжить"
    t.svc.onChatPhase('idle');
    expect(t.agent.kill).toHaveBeenCalledTimes(1);
    expect(t.svc.panel().apply).toBe('none');
  });

  it('nothing changed: an idle event stops nothing', () => {
    const t = setup();
    t.svc.onChatPhase('idle');
    expect(t.agent.kill).not.toHaveBeenCalled();
  });

  it('the provider list of the limits panel is told about the change', async () => {
    const t = setup();
    await t.svc.set('gemini_key', KEY);
    expect(t.order).toContain('keysChanged');
  });
});

describe('connections: the live check', () => {
  it('is refused while the app is stopped (or the cloud is off by the environment); nothing goes out', async () => {
    const t = setup({ keyring: { GEMINI_API_KEY: KEY }, probeAllowed: 'Приложение остановлено' });
    await expect(t.svc.probe('gemini')).rejects.toThrow('Приложение остановлено');
    expect(t.probeRun).not.toHaveBeenCalled();
  });

  it('needs the key first', async () => {
    const t = setup();
    await expect(t.svc.probe('gemini')).rejects.toThrow(/ключ/i);
    expect(t.probeRun).not.toHaveBeenCalled();
  });

  it('hands the secrets to the runner and returns a result without them', async () => {
    const t = setup({ keyring: { GEMINI_API_KEY: KEY, MAGNUS_GEMINI_PROXY: PROXY } });
    const result = await t.svc.probe('gemini');
    expect(t.probeRun).toHaveBeenCalledWith('gemini', expect.objectContaining({ GEMINI_API_KEY: KEY, MAGNUS_GEMINI_PROXY: PROXY }));
    expect(everything(result, t.logs, t.audit)).not.toContain(KEY);
    expect(everything(result, t.logs, t.audit)).not.toContain('S3cretPw');
  });

  it('a second check while one runs is refused', async () => {
    let release: (r: ProbeResult) => void = () => undefined;
    const t = setup({ keyring: { GROQ_API_KEY: 'gsk_abcdefghijklmnopqrstuvwxyz' }, probeRun: () => new Promise<ProbeResult>((r) => void (release = r)) });
    const first = t.svc.probe('groq');
    await expect(t.svc.probe('groq')).rejects.toThrow(/уже идёт/);
    release({ target: 'groq', verdict: 'ok', ms: 10, reason: 'ok', viaProxy: false });
    await first;
    t.probeRun.mockImplementation(async () => ({ target: 'groq', verdict: 'ok', ms: 10, reason: 'ok', viaProxy: false }));
    await expect(t.svc.probe('groq')).resolves.toBeTruthy();
  });

  it('a crashing runner gives a generic message, never the raw error', async () => {
    const t = setup({
      keyring: { GEMINI_API_KEY: KEY },
      probeRun: async () => {
        throw new Error(`boom with ${KEY} and ${PROXY}`);
      },
    });
    const message = await t.svc.probe('gemini').catch((e: Error) => e.message);
    expect(String(message)).not.toContain(KEY);
    expect(String(message)).not.toContain('S3cretPw');
    expect(everything(t.logs)).not.toContain(KEY);
    expect(everything(t.logs)).not.toContain('S3cretPw');
  });
});
