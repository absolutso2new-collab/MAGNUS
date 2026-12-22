import { describe, expect, it, vi } from 'vitest';
import { createObservedFetch } from '../src/core/observed-fetch.js';
import { createProviderRouter } from '../src/core/router.js';

function setup(impl: typeof fetch) {
  let t = 1000;
  const router = createProviderRouter({
    providers: [
      { id: 'gemini', kind: 'cloud' as const },
      { id: 'ollama', kind: 'local' as const },
    ],
    cloudEnabled: true,
    now: () => t,
  });
  const log = { modelCall: vi.fn() };
  const clock = () => t;
  const wrapped = createObservedFetch({
    providerId: 'gemini',
    model: 'flash-lite',
    fetchImpl: ((...a: Parameters<typeof fetch>) => {
      t += 250; // the request "takes" 250 ms
      return impl(...a);
    }) as typeof fetch,
    router,
    log,
    now: clock,
  });
  return { wrapped, router, log };
}

describe('observed fetch', () => {
  it('429: reports to the router with Retry-After, logs the call, and returns an unread response', async () => {
    const { wrapped, router, log } = setup(async () => new Response('{"error":"quota"}', { status: 429, headers: { 'retry-after': '3' } }));
    const res = await wrapped('https://x.test/api');
    expect(await res.text()).toBe('{"error":"quota"}');
    expect(router.status().find((s) => s.id === 'gemini')).toMatchObject({ available: false, kind: 'rate_limit', retryInMs: 3000 });
    expect(log.modelCall).toHaveBeenCalledWith({ provider: 'gemini', model: 'flash-lite', status: 429, ms: 250, fallbackReason: 'rate_limit' });
  });

  it('400 with a location message bans the provider', async () => {
    const { wrapped, router } = setup(async () => new Response('User location is not supported for the API use.', { status: 400 }));
    await wrapped('https://x.test/api');
    expect(router.available().map((p) => p.id)).toEqual(['ollama']);
  });

  it('403 bans the provider and logs the reason', async () => {
    const { wrapped, log } = setup(async () => new Response('no', { status: 403 }));
    await wrapped('https://x.test/api');
    expect(log.modelCall).toHaveBeenCalledWith(expect.objectContaining({ status: 403, fallbackReason: 'forbidden' }));
  });

  it('success: logs without a fallback reason and clears an earlier pause', async () => {
    const { wrapped, router, log } = setup(async () => new Response('ok', { status: 200 }));
    router.report('gemini', { status: 503 });
    await wrapped('https://x.test/api');
    expect(router.available().map((p) => p.id)).toEqual(['gemini', 'ollama']);
    expect(log.modelCall).toHaveBeenCalledWith({ provider: 'gemini', model: 'flash-lite', status: 200, ms: 250 });
  });

  it('network failure: reports, logs and rethrows the original error', async () => {
    const boom = Object.assign(new Error('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) });
    const { wrapped, router, log } = setup(async () => {
      throw boom;
    });
    await expect(wrapped('https://x.test/api')).rejects.toBe(boom);
    expect(router.status().find((s) => s.id === 'gemini')?.available).toBe(false);
    expect(log.modelCall).toHaveBeenCalledWith(expect.objectContaining({ fallbackReason: 'network', ms: 250 }));
  });

  describe('short rate limit: wait and repeat', () => {
    const limited = (retryAfter?: string, text = '{"error":"limit"}') =>
      new Response(text, { status: 429, ...(retryAfter ? { headers: { 'retry-after': retryAfter } } : {}) });

    function waiting(impl: typeof fetch, over: Partial<{ maxWaitMs: number; tries: number }> = {}) {
      const sleeps: number[] = [];
      const router = { report: vi.fn(), reportSuccess: vi.fn() };
      const log = { modelCall: vi.fn() };
      const wrapped = createObservedFetch({
        providerId: 'groq',
        model: 'm',
        fetchImpl: impl,
        router,
        log,
        waitOnLimit: { maxWaitMs: over.maxWaitMs ?? 10_000, tries: over.tries ?? 2, sleep: async (ms) => void sleeps.push(ms) },
      });
      return { wrapped, router, log, sleeps };
    }

    it('waits for the Retry-After seconds and the repeat answers: no failure is reported or logged', async () => {
      const impl = vi.fn<typeof fetch>().mockResolvedValueOnce(limited('5')).mockResolvedValueOnce(new Response('ok', { status: 200 }));
      const { wrapped, router, log, sleeps } = waiting(impl);
      const res = await wrapped('https://x.test/api', { method: 'POST', body: '{"a":1}' });
      expect(res.status).toBe(200);
      expect(impl).toHaveBeenCalledTimes(2);
      expect(impl.mock.calls[1]![1]).toMatchObject({ body: '{"a":1}' });
      expect(sleeps).toHaveLength(1);
      expect(sleeps[0]).toBeGreaterThanOrEqual(5000);
      expect(sleeps[0]).toBeLessThanOrEqual(6000);
      expect(router.report).not.toHaveBeenCalled();
      expect(log.modelCall).toHaveBeenCalledTimes(1);
      expect(log.modelCall).toHaveBeenCalledWith(expect.not.objectContaining({ fallbackReason: expect.anything() }));
    });

    it('reads the wait from the text when there is no header ("try again in 4.8675s")', async () => {
      const impl = vi.fn<typeof fetch>().mockResolvedValueOnce(limited(undefined, 'Rate limit reached. Please try again in 4.8675s. Need more tokens?')).mockResolvedValueOnce(new Response('ok'));
      const { wrapped, sleeps } = waiting(impl);
      await wrapped('https://x.test/api');
      expect(sleeps[0]).toBeGreaterThanOrEqual(4868);
      expect(sleeps[0]).toBeLessThanOrEqual(6000);
    });

    it('reads milliseconds from the text ("try again in 250ms")', async () => {
      const impl = vi.fn<typeof fetch>().mockResolvedValueOnce(limited(undefined, 'Please try again in 250ms.')).mockResolvedValueOnce(new Response('ok'));
      const { wrapped, sleeps } = waiting(impl);
      await wrapped('https://x.test/api');
      expect(sleeps[0]).toBeGreaterThanOrEqual(250);
      expect(sleeps[0]).toBeLessThanOrEqual(1500);
    });

    it('a long wait is not waited for: the failure goes to the router at once', async () => {
      const impl = vi.fn<typeof fetch>().mockResolvedValue(limited('120'));
      const { wrapped, router, sleeps } = waiting(impl);
      const res = await wrapped('https://x.test/api');
      expect(res.status).toBe(429);
      expect(impl).toHaveBeenCalledTimes(1);
      expect(sleeps).toEqual([]);
      expect(router.report).toHaveBeenCalledTimes(1);
    });

    it('a limit without any wait time is not repeated', async () => {
      const impl = vi.fn<typeof fetch>().mockResolvedValue(limited());
      const { wrapped, sleeps } = waiting(impl);
      await wrapped('https://x.test/api');
      expect(impl).toHaveBeenCalledTimes(1);
      expect(sleeps).toEqual([]);
    });

    it('stops after the allowed number of repeats and reports the last answer once', async () => {
      const impl = vi.fn<typeof fetch>().mockImplementation(async () => limited('2'));
      const { wrapped, router, log, sleeps } = waiting(impl, { tries: 2 });
      const res = await wrapped('https://x.test/api');
      expect(res.status).toBe(429);
      expect(impl).toHaveBeenCalledTimes(3);
      expect(sleeps).toHaveLength(2);
      expect(router.report).toHaveBeenCalledTimes(1);
      expect(log.modelCall).toHaveBeenCalledTimes(1);
    });

    it('a body that cannot be sent twice (a stream) is not repeated', async () => {
      const impl = vi.fn<typeof fetch>().mockResolvedValue(limited('2'));
      const { wrapped, sleeps } = waiting(impl);
      const stream = new ReadableStream();
      await wrapped('https://x.test/api', { method: 'POST', body: stream, duplex: 'half' } as RequestInit);
      expect(impl).toHaveBeenCalledTimes(1);
      expect(sleeps).toEqual([]);
    });

    it('other errors (500) are not repeated', async () => {
      const impl = vi.fn<typeof fetch>().mockResolvedValue(new Response('x', { status: 500 }));
      const { wrapped, sleeps } = waiting(impl);
      await wrapped('https://x.test/api');
      expect(impl).toHaveBeenCalledTimes(1);
      expect(sleeps).toEqual([]);
    });

    it('"Stop" during the wait ends it: no second request', async () => {
      const controller = new AbortController();
      const impl = vi.fn<typeof fetch>().mockResolvedValue(limited('5'));
      const wrapped = createObservedFetch({
        providerId: 'groq',
        model: 'm',
        fetchImpl: impl,
        router: { report: vi.fn(), reportSuccess: vi.fn() },
        log: { modelCall: vi.fn() },
        waitOnLimit: {
          maxWaitMs: 10_000,
          tries: 2,
          sleep: (_ms, signal) =>
            new Promise<void>((_resolve, reject) => {
              controller.abort();
              signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
              if (signal?.aborted) reject(new DOMException('aborted', 'AbortError'));
            }),
        },
      });
      await expect(wrapped('https://x.test/api', { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
      expect(impl).toHaveBeenCalledTimes(1);
    });
  });

  it('the error body is read from a clone: the caller can still consume the response', async () => {
    const { wrapped } = setup(async () => new Response('details', { status: 500 }));
    const res = await wrapped('https://x.test/api');
    expect(res.bodyUsed).toBe(false);
    expect(await res.text()).toBe('details');
  });
});
