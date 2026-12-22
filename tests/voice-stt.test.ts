import { describe, expect, it, vi } from 'vitest';
import { createFakeAdapter } from '../src/app/main/voice-adapter.js';
import { createSttService, GROQ_STT_MODEL } from '../src/app/main/voice-stt.js';

const pcm = new Uint8Array(3200);
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });

function make(over: { key?: string | undefined; fetch?: typeof fetch; local?: ReturnType<typeof createFakeAdapter>; now?: () => number } = {}) {
  const local = over.local ?? createFakeAdapter(['локальный текст']);
  const fetchMock = vi.fn(over.fetch ?? (async () => json({ text: ' облачный текст ' })));
  const stt = createSttService({ groqKey: () => ('key' in over ? over.key : 'gsk_test'), baseFetch: fetchMock as unknown as typeof fetch, local, now: over.now ?? (() => 0) });
  return { stt, fetchMock, local };
}

describe('stt: cloud first, local as the fallback', () => {
  it('sends a WAV to Groq whisper (ru, key in the header only) and returns the text', async () => {
    const { stt, fetchMock } = make();
    const r = await stt.transcribe(pcm, { allowCloud: true });
    expect(r).toMatchObject({ text: 'облачный текст', engine: 'groq' });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe('https://api.groq.com/openai/v1/audio/transcriptions');
    expect((init!.headers as Record<string, string>)['authorization']).toBe('Bearer gsk_test');
    const form = init!.body as FormData;
    expect(form.get('model')).toBe(GROQ_STT_MODEL);
    expect(form.get('language')).toBe('ru');
    expect(String(url)).not.toContain('gsk_');
  });
  it('allowCloud=false (private, "Облако" off, stopped): nothing goes to the network', async () => {
    const { stt, fetchMock } = make();
    const r = await stt.transcribe(pcm, { allowCloud: false });
    expect(r).toMatchObject({ text: 'локальный текст', engine: 'local' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('no key: local, with a hint', async () => {
    const { stt, fetchMock } = make({ key: undefined });
    const r = await stt.transcribe(pcm, { allowCloud: true });
    expect(r.engine).toBe('local');
    expect(r.cloudProblem).toMatch(/ключа Groq/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('a network error falls back to local', async () => {
    const { stt } = make({ fetch: async () => { throw new Error('boom https://secret'); } });
    const r = await stt.transcribe(pcm, { allowCloud: true });
    expect(r).toMatchObject({ engine: 'local', text: 'локальный текст' });
  });
  it('429 falls back to local and blocks the cloud for retry-after seconds', async () => {
    let t = 0;
    const { stt, fetchMock } = make({ now: () => t, fetch: async () => json({}, 429, { 'retry-after': '20' }), local: createFakeAdapter(['а', 'б']) });
    expect((await stt.transcribe(pcm, { allowCloud: true })).engine).toBe('local');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    t = 10_000;
    expect((await stt.transcribe(pcm, { allowCloud: true })).engine).toBe('local');
    expect(fetchMock).toHaveBeenCalledTimes(1); // still blocked, no new request
  });
  it('no local model and the cloud failed: a plain-words error, no internals', async () => {
    const { stt } = make({ key: undefined, local: createFakeAdapter([], false) });
    await expect(stt.transcribe(pcm, { allowCloud: true })).rejects.toThrow(/локальная модель не установлена/);
  });
  it('the request goes only to api.groq.com (host guard, no redirects)', async () => {
    const { stt, fetchMock } = make();
    await stt.transcribe(pcm, { allowCloud: true });
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ redirect: 'error' });
  });
});
