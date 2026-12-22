import { describe, expect, it } from 'vitest';
import { judgeProbe, runConnectionProbe } from '../src/app/main/connection-probe.js';

const KEY = 'AIzaSyFAKEKEYFORTESTS1234567890';
const PROXY = 'http://proxyuser:S3cretPw@10.0.0.5:8080';
const GROQ = 'gsk_abcdefghijklmnopqrstuvwxyz';

const reply = (status: number, body = '{}') => async () => new Response(body, { status });
const clock = (...times: number[]) => {
  let i = 0;
  return () => times[Math.min(i++, times.length - 1)]!;
};

describe('judgeProbe: thresholds', () => {
  it('under 4 s is "ok", 4 to 10 s is "slow", more is "fail"', () => {
    expect(judgeProbe({ status: 200, ms: 1900 }).verdict).toBe('ok');
    expect(judgeProbe({ status: 200, ms: 3999 }).verdict).toBe('ok');
    expect(judgeProbe({ status: 200, ms: 4000 }).verdict).toBe('slow');
    expect(judgeProbe({ status: 200, ms: 9999 }).verdict).toBe('slow');
    expect(judgeProbe({ status: 200, ms: 10_000 }).verdict).toBe('fail');
  });
});

describe('runConnectionProbe: reasons', () => {
  const run = (fetchImpl: () => Promise<Response>, over: { proxy?: string; target?: 'gemini' | 'groq'; times?: number[] } = {}) =>
    runConnectionProbe(over.target ?? 'gemini', { GEMINI_API_KEY: KEY, GROQ_API_KEY: GROQ, ...(over.proxy ? { MAGNUS_GEMINI_PROXY: over.proxy } : {}) }, { fetchFor: () => fetchImpl as never, now: clock(...(over.times ?? [0, 800])) });

  it('Gemini through the proxy answers fast: ok, and it says the request went through the proxy', async () => {
    const r = await run(reply(200), { proxy: PROXY });
    expect(r).toMatchObject({ target: 'gemini', verdict: 'ok', ms: 800, viaProxy: true });
  });

  it('Groq goes direct, never through the proxy', async () => {
    let usedProxy: boolean | undefined;
    const r = await runConnectionProbe('groq', { GROQ_API_KEY: GROQ, MAGNUS_GEMINI_PROXY: PROXY }, { fetchFor: (_t, viaProxy) => ((usedProxy = viaProxy), reply(200) as never), now: clock(0, 300) });
    expect(usedProxy).toBe(false);
    expect(r).toMatchObject({ target: 'groq', verdict: 'ok', viaProxy: false });
  });

  it('a slow answer is "slow"', async () => {
    expect(await run(reply(200), { times: [0, 6000] })).toMatchObject({ verdict: 'slow', ms: 6000 });
  });

  const failures: Array<[string, () => Promise<Response>, RegExp]> = [
    ['407 from the proxy', async () => { throw Object.assign(new Error('Proxy response (407) !== 200 when HTTP Tunneling'), { code: 'UND_ERR_PROXY_INFO' }); }, /407|логин/],
    ['proxy unreachable', async () => { throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:8080'), { code: 'ECONNREFUSED' }) }); }, /прокси недоступен/i],
    ['timeout', async () => { throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }); }, /10 с|не ответил/],
    ['400 location', reply(400, 'User location is not supported for the API use.'), /регион|локац/i],
    ['429', reply(429), /429|лимит/],
    ['401', reply(401), /ключ/i],
    ['500', reply(500), /сервер/i],
  ];
  it.each(failures)('%s is "fail" with a readable reason', async (_n, impl, re) => {
    const r = await run(impl, { proxy: PROXY });
    expect(r.verdict).toBe('fail');
    expect(r.reason).toMatch(re);
  });

  it('the proxy address, login, password and the key never appear in a result, whatever the error says', async () => {
    const leaky = async () => {
      throw Object.assign(new TypeError(`fetch failed ${PROXY} key=${KEY}`), { cause: new Error(`connect ECONNREFUSED 10.0.0.5:8080 via ${PROXY} ${KEY}`) });
    };
    const body = `{"error":"bad key ${KEY} from ${PROXY}"}`;
    for (const impl of [leaky, reply(400, body), reply(403, body), reply(500, body)]) {
      const text = JSON.stringify(await run(impl, { proxy: PROXY }));
      for (const secret of [KEY, PROXY, 'S3cretPw', 'proxyuser', '10.0.0.5', '8080']) expect(text).not.toContain(secret);
    }
  });

  it('the country of the exit point is not looked up: only the provider URL is requested', async () => {
    const urls: string[] = [];
    await runConnectionProbe('gemini', { GEMINI_API_KEY: KEY, MAGNUS_GEMINI_PROXY: PROXY }, {
      fetchFor: () => (async (url: unknown) => (urls.push(String(url)), new Response('{}', { status: 200 }))) as never,
      now: clock(0, 100),
    });
    expect(urls).toHaveLength(1);
    expect(new URL(urls[0]!).hostname).toBe('generativelanguage.googleapis.com');
  });
});
