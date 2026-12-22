import { describe, expect, it, vi } from 'vitest';
import { createHostGuardFetch, guardProviderFetches, HostGuardError } from '../src/core/host-guard.js';

// P2: model calls may go only to the one host of their provider. Nothing is sent to any other address,
// the error never repeats the address (a Gemini key can ride in a query string), redirects are refused.

const KEY = 'AIzaSECRETKEY123456789';

function make(allowed = ['api.groq.com']) {
  const base = vi.fn(async (_input: unknown, _init?: unknown) => new Response('ok'));
  const denied: string[] = [];
  const guard = createHostGuardFetch({ allowedHosts: allowed, baseFetch: base as unknown as typeof fetch, onDeny: (host) => denied.push(host) });
  return { base, denied, guard };
}

describe('what is let through', () => {
  it('an https request to the allowed host goes out unchanged, with redirects refused', async () => {
    const { base, guard } = make();
    const body = JSON.stringify({ model: 'x' });
    const res = await guard('https://api.groq.com/openai/v1/chat/completions', { method: 'POST', headers: { authorization: 'Bearer k' }, body });
    expect(await res.text()).toBe('ok');
    expect(base).toHaveBeenCalledTimes(1);
    const [url, init] = base.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect(init.method).toBe('POST');
    expect(init.body).toBe(body);
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer k');
    expect(init.redirect).toBe('error');
  });

  it('a redirect set by the caller is overridden: it is always "error"', async () => {
    const { base, guard } = make();
    await guard('https://api.groq.com/x', { redirect: 'follow' });
    expect((base.mock.calls[0]![1] as RequestInit).redirect).toBe('error');
  });

  it('the host is compared after normalisation: capital letters do not matter, the default port is the same host', async () => {
    const { base, guard } = make();
    await guard('https://API.Groq.COM/x');
    await guard('https://api.groq.com:443/x');
    expect(base).toHaveBeenCalledTimes(2);
  });

  it('URL and Request objects are judged by their address too', async () => {
    const { base, guard } = make();
    await guard(new URL('https://api.groq.com/x'));
    await guard(new Request('https://api.groq.com/y', { method: 'POST', body: 'b' }));
    expect(base).toHaveBeenCalledTimes(2);
    await expect(guard(new URL('https://evil.example/x'))).rejects.toBeInstanceOf(HostGuardError);
    await expect(guard(new Request('https://evil.example/y'))).rejects.toBeInstanceOf(HostGuardError);
    expect(base).toHaveBeenCalledTimes(2);
  });
});

describe('what is refused (and never sent)', () => {
  const bad: Array<[string, string]> = [
    ['another host', 'https://evil.example/v1'],
    ['a subdomain of the allowed host', 'https://x.api.groq.com/v1'],
    ['the allowed host as a prefix of another', 'https://api.groq.com.evil.example/v1'],
    ['the allowed host in the path', 'https://evil.example/api.groq.com'],
    ['the allowed host in the query', 'https://evil.example/?h=api.groq.com'],
    ['the allowed host as the login of the address', 'https://api.groq.com@evil.example/v1'],
    ['a login and password for the allowed host', 'https://user:pw@api.groq.com/v1'],
    ['plain http', 'http://api.groq.com/v1'],
    ['another port', 'https://api.groq.com:8443/v1'],
    ['a trailing dot', 'https://api.groq.com./v1'],
    ['an IPv4 address', 'https://127.0.0.1/v1'],
    ['an IPv6 address', 'https://[::1]/v1'],
    ['localhost', 'https://localhost/v1'],
    ['a file address', 'file:///C:/Windows/win.ini'],
    ['a data address', 'data:text/plain,hi'],
    ['a relative address', '/v1/chat'],
    ['an empty address', ''],
    ['a different scheme in capitals', 'HTTP://api.groq.com/v1'],
  ];
  for (const [name, url] of bad) {
    it(`${name}`, async () => {
      const { base, denied, guard } = make();
      await expect(guard(url, { headers: { authorization: 'Bearer SECRET' } })).rejects.toBeInstanceOf(HostGuardError);
      expect(base).not.toHaveBeenCalled(); // nothing left the process, so no header either
      expect(denied).toHaveLength(1);
    });
  }

  it('the error and the notice never repeat the address, its path or its query (a key can be in it)', async () => {
    const { denied, guard } = make();
    const err = await guard(`https://evil.example/path/secret?key=${KEY}`).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HostGuardError);
    const text = `${(err as Error).message} ${(err as Error).stack ?? ''} ${JSON.stringify(denied)}`;
    expect(text).not.toContain(KEY);
    expect(text).not.toContain('/path/secret');
    expect(text).not.toContain('?key=');
    expect(denied).toEqual(['evil.example']); // only the host, to the log
  });

  it('a notice that throws does not turn a refusal into a send', async () => {
    const base = vi.fn(async () => new Response('ok'));
    const guard = createHostGuardFetch({
      allowedHosts: ['api.groq.com'],
      baseFetch: base as unknown as typeof fetch,
      onDeny: () => {
        throw new Error('log failed');
      },
    });
    await expect(guard('https://evil.example/')).rejects.toBeInstanceOf(HostGuardError);
    expect(base).not.toHaveBeenCalled();
  });

  it('an empty list of hosts lets nothing through', async () => {
    const { base, guard } = make([]);
    await expect(guard('https://api.groq.com/x')).rejects.toBeInstanceOf(HostGuardError);
    expect(base).not.toHaveBeenCalled();
  });

  it('a malformed entry in the list of hosts (a scheme, a path, a port, capitals) is refused when the guard is made', () => {
    for (const h of ['https://api.groq.com', 'api.groq.com/v1', 'api.groq.com:443', 'API.GROQ.COM', '*.groq.com', '']) {
      expect(() => createHostGuardFetch({ allowedHosts: [h], baseFetch: vi.fn() as unknown as typeof fetch }), h).toThrow(/host/i);
    }
  });
});

describe('one guard per provider', () => {
  it('each cloud provider may call only its own host; a provider that is not in the registry is left as it is', async () => {
    const calls: string[] = [];
    const base = (async (input: unknown) => {
      calls.push(String(input));
      return new Response('ok');
    }) as unknown as typeof fetch;
    const denied: string[] = [];
    const forProvider = guardProviderFetches({ baseFetchFor: () => base, onDeny: (id, host) => denied.push(`${id}:${host}`) });
    const gemini = forProvider('gemini')!;
    const groq = forProvider('groq')!;
    await gemini('https://generativelanguage.googleapis.com/v1beta/models/m:generateContent');
    await groq('https://api.groq.com/openai/v1/chat/completions');
    await expect(gemini('https://api.groq.com/openai/v1/chat/completions')).rejects.toBeInstanceOf(HostGuardError);
    await expect(groq('https://generativelanguage.googleapis.com/x')).rejects.toBeInstanceOf(HostGuardError);
    expect(calls).toHaveLength(2);
    expect(denied).toEqual(['gemini:api.groq.com', 'groq:generativelanguage.googleapis.com']);
    expect(forProvider('ollama')).toBe(base); // the local model is not wrapped here (its address is checked at start)
  });

  it('without a base fetch the global one is used, still guarded', async () => {
    const forProvider = guardProviderFetches({ baseFetchFor: () => undefined });
    const groq = forProvider('groq')!;
    expect(typeof groq).toBe('function');
    await expect(groq('https://evil.example/')).rejects.toBeInstanceOf(HostGuardError);
  });
});

describe('the guard is wired into the agent (checked through the agent host, not by reading its source)', () => {
  it('the fetch handed to a cloud model reaches only the host of that provider', { timeout: 20000 }, async () => {
    const { MockLanguageModelV3, simulateReadableStream } = await import('ai/test');
    const { createAgentHost } = await import('../src/app/agent/bootstrap.js');
    const { makeTmpProject } = await import('./helpers.js');
    const p = makeTmpProject();
    const handed: Record<string, typeof fetch> = {};
    const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
    const chunks = [{ type: 'stream-start', warnings: [] }, { type: 'text-start', id: '1' }, { type: 'text-delta', id: '1', delta: 'ok' }, { type: 'text-end', id: '1' }, { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage }];
    const model = () => new MockLanguageModelV3({ doStream: async () => ({ stream: simulateReadableStream({ chunks: chunks as never }) }) });
    const factory = (id: string) => (_m: string, ctx: { fetch: typeof fetch }) => ((handed[id] = ctx.fetch), model());
    try {
      const host = createAgentHost({
        init: { type: 'init', projectRoot: p.root, env: {}, secrets: { DEEPSEEK_API_KEY: 'sk-ds-FAKEKEY-1234567890abcdef' }, permissions: { readFiles: true, writeFiles: false } },
        storageUrl: ':memory:',
        post: () => undefined,
        factories: { gemini: factory('gemini'), groq: factory('groq'), deepseek: factory('deepseek'), openrouter: factory('openrouter'), ollama: factory('ollama') },
      });
      await host.handle({ type: 'run', runId: 'r1', messages: [{ role: 'user', content: 'привет' }], private: false } as never);
      expect(handed['deepseek']).toBeDefined();
      for (const url of ['https://evil.example/v1', 'https://api.groq.com/openai/v1/chat/completions', 'http://api.deepseek.com/chat/completions', 'https://api.deepseek.com.evil.example/x']) {
        await expect(handed['deepseek']!(url), url).rejects.toBeInstanceOf(HostGuardError);
      }
    } finally {
      try {
        p.cleanup();
      } catch {
        // libsql keeps file handles on Windows
      }
    }
  });
});
