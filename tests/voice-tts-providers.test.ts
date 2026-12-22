import { describe, expect, it, vi } from 'vitest';
import { createTtsService, type SpeakOptions } from '../src/app/main/voice-tts.js';
import type { VoiceAudioChunk, VoiceSayCommand } from '../src/app/shared/voice.js';

const raw = (n = 480) => new Response(new Uint8Array(n).fill(2), { status: 200, headers: { 'content-type': 'application/octet-stream' } });
const KEYS: Record<string, string | undefined> = { openai: 'sk-openai-test', elevenlabs: 'xi-test-key', yandex: 'yc-test-key' };

function make(opts: { keys?: Record<string, string | undefined>; fetch?: (url: string, init: RequestInit) => Promise<Response> } = {}) {
  const audio: VoiceAudioChunk[] = [];
  const say: VoiceSayCommand[] = [];
  const fetchMock = vi.fn(opts.fetch ?? (async () => raw()));
  const keys = opts.keys ?? KEYS;
  const tts = createTtsService({
    geminiKey: () => 'AIza-gemini',
    providerKey: (p) => keys[p],
    baseFetch: fetchMock as unknown as typeof fetch,
    emitAudio: (c) => audio.push(c),
    emitSay: (c) => say.push(c),
    now: () => 0,
  });
  return { tts, audio, say, fetchMock };
}
const base: SpeakOptions = { allowCloud: true, voice: 'Charon', style: 'Спокойно', tempo: 1, provider: 'openai', providerVoice: 'onyx', providerModel: 'gpt-4o-mini-tts', yandexAuth: 'apikey', yandexFolder: '' };

describe('speech through a chosen service, sentence by sentence', () => {
  it('OpenAI: each sentence is one request to api.openai.com, the sound goes to the window at 24 kHz', async () => {
    const { tts, audio, say, fetchMock } = make();
    const r = await tts.speak('Первое. Второе.', base);
    expect(r.engine).toBe('openai');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0]![0])).toBe('https://api.openai.com/v1/audio/speech');
    expect(audio.map((c) => c.rate)).toEqual([24000, 24000]);
    expect(say).toEqual([]);
  });
  it('Yandex: 48 kHz; ElevenLabs: voice id in the path', async () => {
    const y = make();
    await y.tts.speak('Раз.', { ...base, provider: 'yandex', providerVoice: 'filipp' });
    expect(y.audio[0]!.rate).toBe(48000);
    expect(String(y.fetchMock.mock.calls[0]![0])).toBe('https://tts.api.cloud.yandex.net/speech/v1/tts:synthesize');
    const e = make();
    await e.tts.speak('Раз.', { ...base, provider: 'elevenlabs', providerVoice: 'voiceABC', providerModel: '' });
    expect(String(e.fetchMock.mock.calls[0]![0])).toBe('https://api.elevenlabs.io/v1/text-to-speech/voiceABC?output_format=pcm_24000');
  });
  it('a private answer (allowCloud false) never goes to any service, whichever is chosen', async () => {
    for (const provider of ['openai', 'elevenlabs', 'yandex', 'gemini'] as const) {
      const { tts, audio, say, fetchMock } = make();
      await tts.speak('Секретный ответ.', { ...base, provider, allowCloud: false });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(audio).toEqual([]);
      expect(say.map((s) => s.text)).toEqual(['Секретный ответ.']);
    }
  });
  it('no key: the Windows voice speaks, nothing is sent, the reason names the service', async () => {
    const { tts, say, fetchMock } = make({ keys: {} });
    const reasons: Array<string | undefined> = [];
    await tts.speak('Раз.', base, { onFallback: (r) => reasons.push(r) });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(say).toHaveLength(1);
    expect(reasons[0]).toMatch(/OpenAI/);
    expect(reasons[0]).toMatch(/ключ/i);
  });
  it('ElevenLabs without a voice id falls back to Windows with a plain reason', async () => {
    const { tts, say, fetchMock } = make();
    const reasons: Array<string | undefined> = [];
    await tts.speak('Раз.', { ...base, provider: 'elevenlabs', providerVoice: '', providerModel: '' }, { onFallback: (r) => reasons.push(r) });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(say).toHaveLength(1);
    expect(reasons[0]).toMatch(/идентификатор голоса/);
  });
  it('the service refuses the key (401): the rest of the answer is spoken by Windows, the reason is in words', async () => {
    const { tts, audio, say } = make({ fetch: async () => new Response('{}', { status: 401 }) });
    const reasons: Array<string | undefined> = [];
    const r = await tts.speak('Раз. Два.', base, { onFallback: (x) => reasons.push(x) });
    expect(r.engine).toBe('windows');
    expect(audio).toEqual([]);
    expect(say.map((s) => s.text)).toEqual(['Раз.', 'Два.']);
    expect(reasons.join(' ')).toMatch(/Ключ/);
    expect(reasons.join(' ')).not.toContain(KEYS.openai!);
  });
  it('"Остановлено" / stop cuts the sound: nothing more is handed over after the abort', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { tts, audio, say } = make({ fetch: async () => (await gate, raw()) });
    const s = tts.begin(base);
    s.push('Раз.');
    s.push('Два.');
    tts.stop();
    release();
    await s.end();
    expect(audio).toEqual([]);
    expect(say).toEqual([]);
  });
  it('each service uses only its own host: a request for another host would be refused before it is sent', async () => {
    const seen: string[] = [];
    const { tts } = make({ fetch: async (url, init) => (seen.push(`${new URL(url).host}|${JSON.stringify(init.headers)}`), raw()) });
    await tts.speak('Раз.', base);
    await tts.speak('Раз.', { ...base, provider: 'yandex', providerVoice: 'filipp' });
    expect(seen[0]).toMatch(/^api\.openai\.com\|.*sk-openai-test/);
    expect(seen[0]).not.toContain('yc-test-key');
    expect(seen[1]).toMatch(/^tts\.api\.cloud\.yandex\.net\|.*yc-test-key/);
    expect(seen[1]).not.toContain('sk-openai-test');
  });
  it('short phrases are cached per service and voice', async () => {
    const { tts, fetchMock } = make();
    await tts.speak('Секунду.', base);
    await tts.speak('Секунду.', base);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await tts.speak('Секунду.', { ...base, providerVoice: 'cedar' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('the check button for a chosen service', () => {
  const o = { voice: 'Charon', style: '', tempo: 1, provider: 'openai' as const, providerVoice: 'onyx', providerModel: 'gpt-4o-mini-tts', yandexAuth: 'apikey' as const, yandexFolder: '' };
  it('success: one row with the length of the sound', async () => {
    const { tts, fetchMock } = make({ fetch: async () => raw(48000) });
    const r = await tts.check(o);
    expect(r.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]!.audioSec).toBe(1);
    expect(r.summary).toMatch(/Работает/);
  });
  it('no key / key refused / no network / limit, each in words', async () => {
    expect((await make({ keys: {} }).tts.check(o)).summary).toMatch(/Ключ: нет ключа OpenAI/);
    expect((await make({ fetch: async () => new Response('{}', { status: 401 }) }).tts.check(o)).summary).toMatch(/^Ключ:/);
    expect((await make({ fetch: async () => { throw new TypeError('fetch failed'); } }).tts.check(o)).summary).toMatch(/^Сеть:/);
    expect((await make({ fetch: async () => new Response('{}', { status: 429 }) }).tts.check(o)).summary).toMatch(/^Лимит:/);
  });
  it('the key is not in the result', async () => {
    const r = await make({ fetch: async () => new Response(JSON.stringify({ error: { message: `bad ${KEYS.openai}` } }), { status: 400 }) }).tts.check(o);
    expect(JSON.stringify(r)).not.toContain(KEYS.openai!);
  });
});
