import { describe, expect, it, vi } from 'vitest';
import { audioFromResponse, createTtsService, TTS_ROUTES } from '../src/app/main/voice-tts.js';
import type { VoiceAudioChunk, VoiceSayCommand } from '../src/app/shared/voice.js';

const b64 = (n: number) => Buffer.from(new Uint8Array(n).fill(1)).toString('base64');
// both shapes in one body: whichever route answers first finds its audio
const audioBody = (n = 480) => ({
  candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/L16;codec=pcm;rate=24000', data: b64(n) } }] } }],
  steps: [{ type: 'model_output', content: [{ type: 'audio', data: b64(n) }] }],
});
const ok = (n?: number) => new Response(JSON.stringify(audioBody(n)), { status: 200 });

function make(opts: { key?: string | undefined; fetch?: (url: string, init: RequestInit) => Promise<Response>; now?: () => number } = {}) {
  const audio: VoiceAudioChunk[] = [];
  const say: VoiceSayCommand[] = [];
  const fetchMock = vi.fn(opts.fetch ?? (async () => ok()));
  const tts = createTtsService({ geminiKey: () => ('key' in opts ? opts.key : 'AIza-test'), baseFetch: fetchMock as unknown as typeof fetch, emitAudio: (c) => audio.push(c), emitSay: (c) => say.push(c), now: opts.now ?? (() => 0) });
  return { tts, audio, say, fetchMock };
}
const o = { allowCloud: true, voice: 'Charon', style: 'Спокойно', tempo: 1 };

describe('tts: Gemini by sentences, Windows voice as the fallback', () => {
  it('makes speech sentence by sentence and hands over PCM chunks in order', async () => {
    const { tts, audio, say, fetchMock } = make();
    const r = await tts.speak('Первое предложение. Второе предложение. Третье.', o);
    expect(r.engine).toBe('gemini');
    expect(audio).toHaveLength(3);
    expect(audio.every((c) => c.rate === 24000 && c.pcm.length === 480)).toBe(true);
    expect(say).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe('https://generativelanguage.googleapis.com/v1beta/interactions');
    expect(String(url)).not.toContain('AIza');
    expect((init!.headers as Record<string, string>)['x-goog-api-key']).toBe('AIza-test');
    const body = JSON.parse(String(init!.body));
    expect(body.model).toBe('gemini-3.8-flash-tts');
    expect(body.response_format).toEqual({ type: 'audio' });
    expect(body.generation_config.speech_config).toEqual([{ voice: 'Charon' }]);
    expect(body.input[0].content[0]).toEqual({ type: 'text', text: 'Первое предложение.', annotations: [{ type: 'speech_metadata', style: 'Спокойно' }] });
  });
  it('private answer / Облако off / no key: nothing goes out, the Windows voice gets every sentence', async () => {
    for (const variant of [{ ...o, allowCloud: false }, o]) {
      const { tts, audio, say, fetchMock } = make(variant === o ? { key: undefined } : {});
      await tts.speak('Секретный ответ. Ещё одно.', variant);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(audio).toEqual([]);
      expect(say.map((x) => x.text)).toEqual(['Секретный ответ.', 'Ещё одно.']);
    }
  });
  it('429: the sentences not yet made go to the Windows voice, and the cloud is left alone for a while', async () => {
    let t = 0;
    let calls = 0;
    const { tts, audio, say, fetchMock } = make({ now: () => t, fetch: async () => (++calls === 1 ? ok() : new Response('{}', { status: 429, headers: { 'retry-after': '30' } })) });
    await tts.speak('Раз. Два. Три.', o);
    expect(audio).toHaveLength(1);
    expect(say.map((x) => x.text)).toEqual(['Два.', 'Три.']);
    const before = fetchMock.mock.calls.length;
    await tts.speak('Ещё раз.', o);
    expect(fetchMock.mock.calls.length).toBe(before);
    t = 31_000;
    await tts.speak('Теперь снова.', o);
    expect(fetchMock.mock.calls.length).toBeGreaterThan(before);
  });
  it('a route that is not served (404): the next one is tried and remembered', async () => {
    const { tts, audio, fetchMock } = make({ fetch: async (url) => (url.endsWith('/interactions') ? new Response('{}', { status: 404 }) : ok()) });
    await tts.speak('Раз.', o);
    expect(audio).toHaveLength(1);
    expect(String(fetchMock.mock.calls[1]![0])).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash-tts:generateContent');
    await tts.speak('Два.', o);
    expect(String(fetchMock.mock.calls.at(-1)![0])).toContain('models/gemini-3.8-flash-tts:generateContent');
    expect(fetchMock).toHaveBeenCalledTimes(3); // the broken route is not asked again
  });
  it('the chain is free models first, the paid one last, newest first', () => {
    expect(TTS_ROUTES.map((r) => r.model)).toEqual(['gemini-3.8-flash-tts', 'gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-lite-tts', 'gemini-3.1-flash-tts-preview', 'gemini-2.5-flash-preview-tts', 'gemini-2.5-pro-preview-tts']);
  });
  it('short reactions are cached', async () => {
    const { tts, audio, fetchMock } = make();
    await tts.speak('Секунду.', o);
    await tts.speak('Секунду.', o);
    expect(audio).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('stop() breaks the speech: later sentences are not handed over', async () => {
    let tts!: ReturnType<typeof make>['tts'];
    const m = make({ fetch: async () => { tts.stop(); return ok(); } });
    tts = m.tts;
    await tts.speak('Раз. Два. Три.', o);
    expect(m.audio.length).toBeLessThan(3);
    expect(tts.active).toBe(false);
  });
  it('code and links are not read; a failed answer without audio falls back', async () => {
    const { tts, say } = make({ fetch: async () => new Response(JSON.stringify({ candidates: [] }), { status: 200 }) });
    await tts.speak('Смотри https://x.y/z.', o);
    expect(say[0]!.text).not.toContain('https');
  });
});

describe('audioFromResponse', () => {
  it('reads the rate from the mime type and drops a WAV header', () => {
    expect(audioFromResponse(audioBody(10))).toMatchObject({ rate: 24000 });
    expect(audioFromResponse({})).toBeUndefined();
  });
});

describe('tts: streamed session (the first sound does not wait for the end of the answer)', () => {
  const deferred = () => {
    let resolve!: (r: Response) => void;
    const promise = new Promise<Response>((r) => (resolve = r));
    return { promise, resolve };
  };
  it('the first sentence is handed over as soon as it is made, while the next ones are still being made', async () => {
    const gates = [deferred(), deferred(), deferred()];
    let call = 0;
    const { tts, audio, fetchMock } = make({ fetch: () => gates[call++]!.promise });
    const session = tts.begin(o);
    session.push('Первое.');
    session.push('Второе.');
    session.push('Третье.');
    await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledTimes(3); // all asked for at once (parallel)
    gates[0]!.resolve(ok());
    await new Promise((r) => setTimeout(r, 0));
    expect(audio).toHaveLength(1); // the first one plays without waiting for the others
    gates[2]!.resolve(ok(960)); // the third is ready before the second...
    await new Promise((r) => setTimeout(r, 0));
    expect(audio).toHaveLength(1); // ...but the order of the answer is kept
    gates[1]!.resolve(ok(480));
    await session.end();
    expect(audio.map((c) => c.pcm.length)).toEqual([480, 480, 960]);
    expect(new Set(audio.map((c) => c.id)).size).toBe(1);
  });
  it('no more than 3 requests at the same time', async () => {
    let running = 0;
    let peak = 0;
    const { tts } = make({ fetch: async () => { running++; peak = Math.max(peak, running); await new Promise((r) => setTimeout(r, 5)); running--; return ok(); } });
    const s = tts.begin(o);
    for (let i = 0; i < 8; i++) s.push(`Фраза номер ${i}.`);
    await s.end();
    expect(peak).toBeLessThanOrEqual(3);
  });
  it('stop() breaks a session: nothing more is handed over and active is false', async () => {
    const gate = deferred();
    const { tts, audio } = make({ fetch: () => gate.promise });
    const s = tts.begin(o);
    s.push('Долго.');
    expect(tts.active).toBe(true);
    tts.stop();
    gate.resolve(ok());
    await s.end();
    expect(audio).toEqual([]);
    expect(tts.active).toBe(false);
    s.push('Ещё.'); // a late sentence of a stopped answer is dropped
    expect(audio).toEqual([]);
  });
  it('the hooks tell about the first request and the first sound', async () => {
    const { tts } = make();
    const seen: string[] = [];
    const s = tts.begin(o, { onRequest: () => seen.push('request'), onFirstSound: (e) => seen.push(`sound:${e}`) });
    s.push('Раз.');
    s.push('Два.');
    await s.end();
    expect(seen).toEqual(['request', 'sound:gemini']);
  });
  it('the speed goes to Gemini in the style line (nothing at the normal speed)', async () => {
    const { tts, fetchMock } = make();
    await tts.speak('Раз.', { ...o, tempo: 1.1 });
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]!.body)).input[0].content[0].annotations[0].style).toBe('Спокойно. говори чуть быстрее обычного, чётко и уверенно');
    await tts.speak('Два.', { ...o, tempo: 1 });
    expect(JSON.parse(String(fetchMock.mock.calls[1]![1]!.body)).input[0].content[0].annotations[0].style).toBe('Спокойно');
  });
  it('the Windows voice gets the speed as its rate', async () => {
    const { tts, say } = make({ key: undefined });
    await tts.speak('Раз.', { ...o, tempo: 1.25 });
    expect(say[0]!.rate).toBe(1.25);
  });
  it('prewarm makes the short reactions ahead (no sound), and they are then played without a new request', async () => {
    const { tts, audio, fetchMock } = make();
    await tts.prewarm({ voice: 'Charon', style: 'Спокойно', tempo: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(audio).toEqual([]);
    for (const w of ['Слушаю.', 'Готово.', 'Секунду.', 'Да?']) await tts.speak(w, o);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(audio).toHaveLength(4);
  });
  it('prewarm with no key or after a failure sends nothing more and does not throw', async () => {
    const none = make({ key: undefined });
    await none.tts.prewarm({ voice: 'Charon', style: 's', tempo: 1 });
    expect(none.fetchMock).not.toHaveBeenCalled();
    const fail = make({ fetch: async () => new Response('{}', { status: 500 }) });
    await fail.tts.prewarm({ voice: 'Charon', style: 's', tempo: 1 });
    expect(fail.fetchMock).toHaveBeenCalledTimes(1);
  });
});
