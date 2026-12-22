import { describe, expect, it, vi } from 'vitest';
import { brokerInitSecrets, brokerPlaceholder, isBrokerPlaceholder } from '../src/app/shared/key-broker.js';
import { createBrokerFetch } from '../src/app/agent/broker-fetch.js';
import { createKeyBroker } from '../src/app/main/key-broker.js';
import { fromAgentSchema, toAgentSchema } from '../src/app/shared/agent-protocol.js';

const REAL = { GEMINI_API_KEY: 'AIzaREALgeminiKEY00000000000000000', GROQ_API_KEY: 'gsk_REALgroqKEY0000000000000000', MAGNUS_GEMINI_PROXY: 'http://user:pass@proxy.example:1' };

/** The agent side and the main side joined by plain messages, each checked by the real schema of the protocol. */
function joined(opts: { fetchImpl: typeof fetch; secrets?: Record<string, string> }) {
  const toAgent: unknown[] = [];
  const fromAgent: unknown[] = [];
  const broker = createKeyBroker({ readSecrets: () => opts.secrets ?? REAL, fetchFor: () => opts.fetchImpl, known: () => Object.values(opts.secrets ?? REAL), log: { warn: () => undefined } });
  const client = createBrokerFetch((m) => {
    fromAgent.push(m);
    const parsed = fromAgentSchema.parse(m);
    if (parsed.type === 'net_request' || parsed.type === 'net_abort') {
      void broker.handle(parsed, (reply) => {
        const r = toAgentSchema.parse(reply);
        toAgent.push(r);
        if (r.type === 'net_head' || r.type === 'net_chunk' || r.type === 'net_end' || r.type === 'net_error') client.deliver(r);
      });
    }
  });
  return { client, toAgent, fromAgent, broker };
}

describe('A1: the agent process never holds a key', () => {
  it('the init message carries only placeholders, and no proxy address', () => {
    const init = brokerInitSecrets(REAL);
    expect(JSON.stringify(init)).not.toContain('AIzaREAL');
    expect(JSON.stringify(init)).not.toContain('gsk_REAL');
    expect(JSON.stringify(init)).not.toContain('proxy.example');
    expect(init['GEMINI_API_KEY']).toBe(brokerPlaceholder('GEMINI_API_KEY'));
    expect(isBrokerPlaceholder(init['GROQ_API_KEY']!)).toBe(true);
    expect(init['MAGNUS_GEMINI_PROXY']).toBeUndefined();
  });
  it('a provider without a key gets no placeholder (a key withheld by main stays withheld)', () => {
    expect(brokerInitSecrets({ GROQ_API_KEY: 'x'.repeat(20) })['DEEPSEEK_API_KEY']).toBeUndefined();
  });
});

describe('A1: requests go through main', () => {
  it('main puts the real key in, the agent never sees it, the answer streams back', async () => {
    const seen: { url: string; init: RequestInit | undefined }[] = [];
    const fetchImpl = vi.fn(async (url: unknown, init?: RequestInit) => {
      seen.push({ url: String(url), init });
      return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json', 'set-cookie': 'a=b' } });
    }) as unknown as typeof fetch;
    const { client, fromAgent, toAgent } = joined({ fetchImpl });
    const res = await client.fetchFor('groq')('https://api.groq.com/openai/v1/chat/completions', { method: 'POST', headers: { Authorization: `Bearer ${brokerPlaceholder('GROQ_API_KEY')}`, 'content-type': 'application/json' }, body: '{"a":1}' });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('{"ok":true}');
    expect(new Headers(seen[0]!.init!.headers).get('authorization')).toBe(`Bearer ${REAL.GROQ_API_KEY}`);
    expect(seen[0]!.init!.redirect).toBe('error');
    expect(JSON.stringify(fromAgent)).not.toContain('gsk_REAL');
    expect(JSON.stringify(toAgent)).not.toContain('gsk_REAL');
    expect(res.headers.get('set-cookie')).toBeNull();
  });
  it('the Gemini header works the same way', async () => {
    let header: string | null = null;
    const fetchImpl = (async (_u: unknown, init?: RequestInit) => {
      header = new Headers(init?.headers).get('x-goog-api-key');
      return new Response('ok');
    }) as unknown as typeof fetch;
    const { client } = joined({ fetchImpl });
    await client.fetchFor('gemini')('https://generativelanguage.googleapis.com/v1beta/models/x:streamGenerateContent', { method: 'POST', headers: { 'x-goog-api-key': brokerPlaceholder('GEMINI_API_KEY') }, body: '{}' });
    expect(header).toBe(REAL.GEMINI_API_KEY);
  });
  it.each([
    ['another host', 'https://evil.example/steal'],
    ['a subdomain', 'https://x.api.groq.com/v1'],
    ['plain http', 'http://api.groq.com/v1'],
    ['a port', 'https://api.groq.com:444/v1'],
  ])('a request to %s is refused and no key leaves', async (_n, url) => {
    const fetchImpl = vi.fn(async () => new Response('x')) as unknown as typeof fetch;
    const { client } = joined({ fetchImpl });
    await expect(client.fetchFor('groq')(url, { method: 'POST', headers: { Authorization: `Bearer ${brokerPlaceholder('GROQ_API_KEY')}` } })).rejects.toThrow();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it('the placeholder of another provider is not replaced, so one provider cannot be sent the key of another', async () => {
    let auth: string | null = null;
    const fetchImpl = (async (_u: unknown, init?: RequestInit) => {
      auth = new Headers(init?.headers).get('authorization');
      return new Response('x');
    }) as unknown as typeof fetch;
    const { client } = joined({ fetchImpl });
    await expect(client.fetchFor('groq')('https://api.groq.com/v1', { method: 'POST', headers: { Authorization: `Bearer ${brokerPlaceholder('GEMINI_API_KEY')}` } })).rejects.toThrow();
    expect(auth).toBeNull();
  });
  it('a key in the body is not filled in (only the headers of the own provider are)', async () => {
    let body = '';
    const fetchImpl = (async (_u: unknown, init?: RequestInit) => {
      body = String(init?.body);
      return new Response('x');
    }) as unknown as typeof fetch;
    const { client } = joined({ fetchImpl });
    await client.fetchFor('groq')('https://api.groq.com/v1', { method: 'POST', headers: { Authorization: `Bearer ${brokerPlaceholder('GROQ_API_KEY')}` }, body: brokerPlaceholder('GROQ_API_KEY') });
    expect(body).not.toContain('gsk_REAL');
  });
  it('an error of the network never carries the key or the proxy', async () => {
    const fetchImpl = (async () => {
      throw new Error(`connect failed ${REAL.GROQ_API_KEY} via ${REAL.MAGNUS_GEMINI_PROXY}`);
    }) as unknown as typeof fetch;
    const { client, toAgent } = joined({ fetchImpl });
    await expect(client.fetchFor('groq')('https://api.groq.com/v1', { method: 'POST', headers: { Authorization: `Bearer ${brokerPlaceholder('GROQ_API_KEY')}` } })).rejects.toThrow();
    expect(JSON.stringify(toAgent)).not.toContain('gsk_REAL');
    expect(JSON.stringify(toAgent)).not.toContain('pass@');
  });
  it('an abort of the agent aborts the request in main', async () => {
    let signal: AbortSignal | undefined;
    const fetchImpl = ((_u: unknown, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>((_res, rej) => signal!.addEventListener('abort', () => rej(new Error('aborted'))));
    }) as unknown as typeof fetch;
    const { client } = joined({ fetchImpl });
    const ctl = new AbortController();
    const p = client.fetchFor('groq')('https://api.groq.com/v1', { method: 'POST', headers: { Authorization: `Bearer ${brokerPlaceholder('GROQ_API_KEY')}` }, signal: ctl.signal });
    await new Promise((r) => setTimeout(r, 5));
    ctl.abort();
    await expect(p).rejects.toThrow();
    expect(signal?.aborted).toBe(true);
  });
  it('an unknown provider is refused', async () => {
    const fetchImpl = vi.fn(async () => new Response('x')) as unknown as typeof fetch;
    const { client } = joined({ fetchImpl });
    await expect(client.fetchFor('nobody')('https://api.groq.com/v1', {})).rejects.toThrow();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
