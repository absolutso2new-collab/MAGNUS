import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config/providers.js';
import { createAppLogger } from '../src/core/app-log.js';
import { buildModelList, type ModelFactories } from '../src/core/models.js';
import { classifyProbeFailure, probe } from '../src/core/probe.js';
import { createBaseFetchFor, parseProxyUrl, proxySecrets } from '../src/core/proxy.js';
import { createProviderRouter } from '../src/core/router.js';
import { redact } from '../src/core/redact.js';
import { createActionLog } from '../src/security/action-log.js';

const PW = 'S3cretPw';
const URL_WITH_PW = `http://proxyuser:${PW}@proxy.example.net:3128`;

describe('parseProxyUrl', () => {
  it('accepts http and https proxies with or without credentials', () => {
    expect(parseProxyUrl('http://10.0.0.5:8080').host).toBe('10.0.0.5:8080');
    expect(parseProxyUrl(URL_WITH_PW)).toMatchObject({ username: 'proxyuser', password: PW });
    expect(parseProxyUrl('https://p.example.net:443').protocol).toBe('https:');
  });

  it.each([`ftp://u:${PW}@h:1`, `socks5://u:${PW}@h:1`, `not a url with ${PW}`, `http://u:${PW}@`, ''])(
    'rejects %j with an error that does not contain the input',
    (bad) => {
      try {
        parseProxyUrl(bad);
        expect.unreachable();
      } catch (e) {
        expect((e as Error).message).not.toContain(PW);
        expect((e as Error).message).not.toContain('proxyuser');
      }
    },
  );
});

describe('proxy address is a secret', () => {
  it('proxySecrets lists the whole URL, host:port, user name and password', () => {
    const s = proxySecrets(URL_WITH_PW);
    expect(s).toEqual(expect.arrayContaining([URL_WITH_PW, 'proxy.example.net:3128', PW, 'proxyuser']));
  });

  it('redact removes credentials in any URL even when the password is short and unknown', () => {
    const out = redact('connect ECONNREFUSED http://bob:pw@somewhere.example:8080/x', []);
    expect(out).not.toContain('bob:pw');
    expect(out).not.toContain('pw@');
  });

  it('redact removes the proxy address and password using the known secrets', () => {
    const out = redact(`tunnel to ${URL_WITH_PW} failed, host proxy.example.net:3128, pw ${PW}`, proxySecrets(URL_WITH_PW));
    for (const s of [PW, 'proxy.example.net', 'proxyuser']) expect(out).not.toContain(s);
  });
});

describe('only Gemini goes through the proxy', () => {
  const makeProxyFetch = vi.fn((_url: string) => (async () => new Response('via proxy')) as unknown as typeof fetch);

  it('gemini gets the proxy fetch; groq and ollama get nothing special', () => {
    const baseFor = createBaseFetchFor({ proxyUrl: URL_WITH_PW, makeProxyFetch });
    expect(baseFor('gemini')).toBeTypeOf('function');
    expect(baseFor('groq')).toBeUndefined();
    expect(baseFor('ollama')).toBeUndefined();
    expect(makeProxyFetch).toHaveBeenCalledWith(URL_WITH_PW);
  });

  it('without a proxy nobody gets one', () => {
    const baseFor = createBaseFetchFor({ proxyUrl: undefined, makeProxyFetch });
    expect(baseFor('gemini')).toBeUndefined();
  });

  it('the proxy fetch is created once and reused', () => {
    makeProxyFetch.mockClear();
    const baseFor = createBaseFetchFor({ proxyUrl: URL_WITH_PW, makeProxyFetch });
    baseFor('gemini');
    baseFor('gemini');
    expect(makeProxyFetch).toHaveBeenCalledTimes(1);
  });

  it('end to end in the model builder: only the gemini request is sent through the proxy fetch', async () => {
    const config = loadConfig({ GEMINI_API_KEY: 'AIzaSyA1234567890abcdefghijklmnopqrstuv', GROQ_API_KEY: 'gsk_abcdefghijklmnopqrstuvwxyz0123' }, 'C:/work/magnus');
    const router = createProviderRouter({ providers: config.providers, cloudEnabled: true, now: () => 0 });
    const captured: Record<string, typeof fetch> = {};
    const factories: ModelFactories = {
      gemini: (_m, { fetch }) => ((captured.gemini = fetch), {}),
      groq: (_m, { fetch }) => ((captured.groq = fetch), {}),
      ollama: (_m, { fetch }) => ((captured.ollama = fetch), {}),
    };
    const proxied = vi.fn(async () => new Response('p'));
    const direct = vi.fn(async () => new Response('d'));
    buildModelList({
      config,
      router,
      factories,
      log: { modelCall: vi.fn() },
      fetchImpl: direct as unknown as typeof fetch,
      baseFetchFor: (id) => (id === 'gemini' ? (proxied as unknown as typeof fetch) : undefined),
    });
    await captured.gemini!('https://x.test');
    await captured.groq!('https://x.test');
    await captured.ollama!('http://127.0.0.1:11434');
    expect(proxied).toHaveBeenCalledTimes(1);
    expect(direct).toHaveBeenCalledTimes(2);
  });
});

describe('the proxy password never reaches logs or error text', () => {
  let dir: string;
  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'magnus-proxy-')));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const leak = `connect ECONNREFUSED ${URL_WITH_PW} (proxy.example.net:3128)`;
  const allFiles = () => readdirSync(dir).map((f) => readFileSync(join(dir, f), 'utf8')).join('\n');
  const expectClean = (text: string) => {
    for (const s of [PW, 'proxyuser', 'proxy.example.net']) expect(text).not.toContain(s);
  };

  it('app log', () => {
    const log = createAppLogger({ dir, now: () => new Date('2026-10-27T10:00:00'), secrets: proxySecrets(URL_WITH_PW) });
    log.error('model failed', { err: new Error(leak, { cause: new Error(leak) }) });
    log.info(`using ${URL_WITH_PW}`);
    expectClean(allFiles());
  });

  it('app log even when the secret list is empty (userinfo pattern is the second layer)', () => {
    const log = createAppLogger({ dir, now: () => new Date('2026-10-27T10:00:00') });
    log.error('model failed', { err: new Error(leak) });
    expect(allFiles()).not.toContain(PW);
  });

  it('actions journal', () => {
    const log = createActionLog({ file: join(dir, 'actions.jsonl'), secrets: proxySecrets(URL_WITH_PW) });
    log.append({ tool: 't', args: { note: leak }, decision: 'auto', result: leak });
    expectClean(allFiles());
  });

  it('connectivity probe row: the failure text is scrubbed and the label has no address', async () => {
    const secrets = proxySecrets(URL_WITH_PW);
    const row = await probe({
      provider: 'Gemini (через прокси)',
      secrets,
      run: async () => {
        throw new Error(leak);
      },
    });
    expect(row.provider).toBe('Gemini (через прокси)');
    expectClean(JSON.stringify(row));
  });

  it('probe row for an HTTP error response does not echo the response body either', async () => {
    const row = await probe({
      provider: 'Gemini (через прокси)',
      secrets: proxySecrets(URL_WITH_PW),
      run: async () => new Response(`bad gateway from ${URL_WITH_PW}`, { status: 502 }),
    });
    expect(row.status).toBe('502');
    expectClean(JSON.stringify(row));
  });
});

describe('probe', () => {
  it('maps outcomes to the table labels', async () => {
    expect((await probe({ provider: 'p', secrets: [], run: async () => new Response('ok') })).result).toBe('OK');
    expect((await probe({ provider: 'p', secrets: [], run: async () => new Response('User location is not supported', { status: 400 }) })).result).toBe('400 локация');
    expect((await probe({ provider: 'p', secrets: [], run: async () => new Response('', { status: 403 }) })).result).toBe('403 недоступен');
    expect((await probe({ provider: 'p', secrets: [], run: async () => new Response('', { status: 429 }) })).result).toBe('429 лимит');
    expect((await probe({ provider: 'p', secrets: [], run: async () => { throw Object.assign(new Error('x'), { name: 'TimeoutError' }); } })).result).toContain('таймаут');
  });

  it('classifyProbeFailure recognises a proxy failure separately from a plain network error', () => {
    expect(classifyProbeFailure(Object.assign(new Error('x'), { code: 'UND_ERR_PROXY_TUNNEL' }), true)).toBe('прокси');
    expect(classifyProbeFailure(Object.assign(new Error('x'), { code: 'ECONNREFUSED' }), false)).toBe('сеть');
  });
});
