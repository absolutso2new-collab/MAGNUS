import { describe, expect, it, vi } from 'vitest';
import { createAgentHost } from '../src/app/agent/bootstrap.js';
import { createLoopbackGuardFetch, guardProviderFetches, HostGuardError } from '../src/core/host-guard.js';
import { loadConfig } from '../src/config/providers.js';
import { makeTmpProject } from './helpers.js';

// Audit note / item 9: the local model is on this computer or it is not used. A private request must never leave the machine.

describe('the config refuses an Ollama that is not on this computer (with a message that says what to do)', () => {
  for (const bad of ['http://192.168.1.5:11434', 'http://example.com:11434', 'http://localhost.evil.example:11434', 'http://127.0.0.1.evil.example', 'http://user@evil.example:11434', 'https://my-server.lan']) {
    it(`refuses ${bad}`, () => {
      expect(() => loadConfig({ OLLAMA_HOST: bad }, 'C:\\p')).toThrow(/OLLAMA_HOST must point to this computer|OLLAMA_HOST is not a valid address/);
    });
  }
  for (const ok of ['http://127.0.0.1:11434', 'http://localhost:11434', 'http://[::1]:11434', 'http://127.0.0.2:11434', '127.0.0.1:11434']) {
    it(`accepts ${ok}`, () => expect(() => loadConfig({ OLLAMA_HOST: ok }, 'C:\\p')).not.toThrow());
  }
});

describe('the agent does not start with a remote Ollama, so a private request goes nowhere', () => {
  it('createAgentHost throws the readable message and no model is ever built', () => {
    const p = makeTmpProject();
    const built = vi.fn();
    try {
      expect(() =>
        createAgentHost({
          init: { type: 'init', projectRoot: p.root, env: { OLLAMA_HOST: 'http://192.168.1.5:11434' }, secrets: {}, permissions: { readFiles: true, writeFiles: false } },
          storageUrl: ':memory:',
          post: () => undefined,
          factories: { gemini: built, groq: built, ollama: built },
        }),
      ).toThrow(/OLLAMA_HOST must point to this computer \(localhost, 127\.x\.x\.x or ::1\): a private request must never leave it/);
      expect(built).not.toHaveBeenCalled();
    } finally {
      try {
        p.cleanup();
      } catch {
        // libsql keeps file handles on Windows
      }
    }
  });
});

describe('a second lock: the fetch of the local model goes to this computer only', () => {
  function make() {
    const base = vi.fn(async (_input: unknown, _init?: unknown) => new Response('ok'));
    const denied: string[] = [];
    return { base, denied, guard: createLoopbackGuardFetch({ baseFetch: base as unknown as typeof fetch, onDeny: (h) => denied.push(h) }) };
  }

  for (const url of ['http://127.0.0.1:11434/api/chat', 'http://localhost:11434/api/chat', 'http://[::1]:11434/api/chat', 'http://127.0.0.2:11434/x', 'https://127.0.0.1:11434/x']) {
    it(`lets ${url} through, with redirects refused`, async () => {
      const { base, guard } = make();
      await guard(url, { method: 'POST', redirect: 'follow' });
      expect(base).toHaveBeenCalledTimes(1);
      expect((base.mock.calls[0]![1] as RequestInit).redirect).toBe('error');
    });
  }

  for (const url of ['http://192.168.1.5:11434/api/chat', 'http://example.com/api', 'http://localhost.evil.example/api', 'http://127.0.0.1.evil.example/api', 'http://user:pw@127.0.0.1:11434/api', 'http://127.0.0.1@evil.example/api', 'ftp://127.0.0.1/x', 'file:///C:/x', '/relative', '']) {
    it(`refuses ${url || '(empty)'} and sends nothing`, async () => {
      const { base, denied, guard } = make();
      await expect(guard(url)).rejects.toBeInstanceOf(HostGuardError);
      expect(base).not.toHaveBeenCalled();
      expect(denied).toHaveLength(1);
    });
  }

  it('the error does not repeat the address', async () => {
    const { guard } = make();
    const err = (await guard('http://evil.example/secret/path?key=ABC123').catch((e: unknown) => e)) as Error;
    expect(`${err.message}${err.stack}`).not.toContain('secret/path');
    expect(`${err.message}${err.stack}`).not.toContain('ABC123');
  });

  it('the local model of the registry-less list is wrapped: guardProviderFetches leaves other ids alone, the agent wraps Ollama itself', () => {
    const base = (async () => new Response('ok')) as unknown as typeof fetch;
    expect(guardProviderFetches({ baseFetchFor: () => base })('ollama')).toBe(base);
  });
});

describe('in the agent: the fetch handed to the local model is the guarded one', () => {
  it('a request of the local model to another computer is refused, to this computer it goes on (and fails only because nothing listens)', async () => {
    const { MockLanguageModelV3, simulateReadableStream } = await import('ai/test');
    const p = makeTmpProject();
    let handed: typeof fetch | undefined;
    const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
    const chunks = [{ type: 'stream-start', warnings: [] }, { type: 'text-start', id: '1' }, { type: 'text-delta', id: '1', delta: 'ok' }, { type: 'text-end', id: '1' }, { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage }];
    try {
      const host = createAgentHost({
        init: { type: 'init', projectRoot: p.root, env: {}, secrets: {}, permissions: { readFiles: true, writeFiles: false } },
        storageUrl: ':memory:',
        post: () => undefined,
        factories: {
          gemini: () => undefined,
          groq: () => undefined,
          ollama: (_model: string, ctx: { fetch: typeof fetch }) => {
            handed = ctx.fetch;
            return new MockLanguageModelV3({ doStream: async () => ({ stream: simulateReadableStream({ chunks: chunks as never }) }) });
          },
        },
      });
      await host.handle({ type: 'run', runId: 'r1', messages: [{ role: 'user', content: 'привет' }], private: true } as never);
      expect(handed).toBeDefined();
      await expect(handed!('http://192.168.1.5:11434/api/chat')).rejects.toBeInstanceOf(HostGuardError);
      const err = await handed!('http://127.0.0.1:1/api/chat').catch((e: unknown) => e);
      expect(err).not.toBeInstanceOf(HostGuardError); // it was let through to this computer and failed on its own
    } finally {
      try {
        p.cleanup();
      } catch {
        // libsql keeps file handles on Windows
      }
    }
  });
});
