import { describe, expect, it, vi } from 'vitest';
import { createHostGuardFetch, HostGuardError } from '../src/core/host-guard.js';
import { cloudRequest, requestCloudAudio } from '../src/app/main/voice-cloud.js';
import { TtsFailure } from '../src/app/main/voice-gemini.js';
import { TTS_PROVIDERS, VOICE_HOSTS } from '../src/app/shared/voice-providers.js';

const pcm = (n: number) => new Uint8Array(n).fill(3);
const parts = { text: 'Привет, мир.', voice: 'v1', model: 'm1', line: 'Спокойно', tempo: 1.1, yandexAuth: 'apikey' as const, yandexFolder: '' };
const KEY = 'SECRET-KEY-123456';

describe('requests, as the official documentation describes them (read 2026-10-29)', () => {
  it('OpenAI: POST /v1/audio/speech, Bearer key, JSON model/input/voice/response_format pcm, instructions only for gpt-4o-mini-tts', () => {
    const r = cloudRequest('openai', { ...parts, model: 'gpt-4o-mini-tts', voice: 'onyx' }, KEY);
    expect(r.url).toBe('https://api.openai.com/v1/audio/speech');
    expect(r.init.method).toBe('POST');
    expect(r.init.headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(JSON.parse(r.init.body)).toEqual({ model: 'gpt-4o-mini-tts', input: 'Привет, мир.', voice: 'onyx', response_format: 'pcm', instructions: 'Спокойно' });
    const old = JSON.parse(cloudRequest('openai', { ...parts, model: 'tts-1', voice: 'onyx' }, KEY).init.body);
    expect(old.instructions).toBeUndefined();
    expect(old.speed).toBeUndefined(); // `speed` is not on the documentation page: not sent
  });
  it('ElevenLabs: POST /v1/text-to-speech/{voice_id}?output_format=pcm_24000, xi-api-key, JSON text (+ model_id when chosen)', () => {
    const r = cloudRequest('elevenlabs', { ...parts, voice: 'abc123', model: '' }, KEY);
    expect(r.url).toBe('https://api.elevenlabs.io/v1/text-to-speech/abc123?output_format=pcm_24000');
    expect(r.init.headers['xi-api-key']).toBe(KEY);
    expect(JSON.parse(r.init.body)).toEqual({ text: 'Привет, мир.' });
    expect(JSON.parse(cloudRequest('elevenlabs', { ...parts, voice: 'abc123', model: 'eleven_flash_v2_5' }, KEY).init.body).model_id).toBe('eleven_flash_v2_5');
  });
  it('ElevenLabs: a voice id can not change the address', () => {
    const r = cloudRequest('elevenlabs', { ...parts, voice: '../../evil?x=1#', model: '' }, KEY);
    expect(new URL(r.url).host).toBe('api.elevenlabs.io');
    expect(new URL(r.url).pathname.startsWith('/v1/text-to-speech/')).toBe(true);
    expect(new URL(r.url).pathname.split('/')).toHaveLength(4);
  });
  it('Yandex: POST tts:synthesize, form body lang/voice/format lpcm/48000/speed, Api-Key without folderId', () => {
    const r = cloudRequest('yandex', { ...parts, voice: 'filipp' }, KEY);
    expect(r.url).toBe('https://tts.api.cloud.yandex.net/speech/v1/tts:synthesize');
    expect(r.init.headers.Authorization).toBe(`Api-Key ${KEY}`);
    expect(r.init.headers['content-type']).toBe('application/x-www-form-urlencoded');
    const body = new URLSearchParams(r.init.body);
    expect(Object.fromEntries(body)).toEqual({ text: 'Привет, мир.', lang: 'ru-RU', voice: 'filipp', format: 'lpcm', sampleRateHertz: '48000', speed: '1.10' });
  });
  it('Yandex: an IAM token goes as Bearer, and the folder id is sent only when it is set', () => {
    const r = cloudRequest('yandex', { ...parts, voice: 'filipp', yandexAuth: 'iam', yandexFolder: 'b1gabc' }, KEY);
    expect(r.init.headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(new URLSearchParams(r.init.body).get('folderId')).toBe('b1gabc');
    expect(new URLSearchParams(cloudRequest('yandex', { ...parts, voice: 'filipp', yandexAuth: 'iam' }, KEY).init.body).has('folderId')).toBe(false);
  });
  it('the key is only in a header: never in the address or the body', () => {
    for (const id of ['openai', 'elevenlabs', 'yandex'] as const) {
      const r = cloudRequest(id, parts, KEY);
      expect(r.url).not.toContain(KEY);
      expect(r.init.body).not.toContain(KEY);
    }
  });
});

describe('answers', () => {
  const run = (id: 'openai' | 'elevenlabs' | 'yandex', res: () => Response, p = parts) => requestCloudAudio(id, p, KEY, (async () => res()) as unknown as typeof fetch, AbortSignal.timeout(5000), false);
  it('raw PCM becomes audio with the documented rate (OpenAI 24 kHz, ElevenLabs 24 kHz, Yandex 48 kHz)', async () => {
    expect(await run('openai', () => new Response(pcm(480)))).toMatchObject({ rate: 24000 });
    expect(await run('elevenlabs', () => new Response(pcm(480)))).toMatchObject({ rate: 24000 });
    const y = await run('yandex', () => new Response(pcm(480)));
    expect(y.rate).toBe(48000);
    expect(y.pcm.length).toBe(480);
  });
  it('an odd byte is dropped, an empty answer is a format failure', async () => {
    expect((await run('openai', () => new Response(pcm(481)))).pcm.length).toBe(480);
    await expect(run('openai', () => new Response(pcm(0)))).rejects.toMatchObject({ stage: 'Формат ответа' });
  });
  it('a JSON body with status 200 is not taken for sound', async () => {
    await expect(run('openai', () => new Response('{"a":1}', { headers: { 'content-type': 'application/json' } }))).rejects.toMatchObject({ stage: 'Формат ответа' });
  });
  it('errors in plain words: key, limit, no rights, model, request, service', async () => {
    const f = async (status: number, body = '{}', headers: Record<string, string> = {}) => run('openai', () => new Response(body, { status, headers })).catch((e: TtsFailure) => e);
    expect(await f(401)).toMatchObject({ stage: 'Ключ', fatal: true });
    expect(await f(403)).toMatchObject({ stage: 'Ключ', fatal: true });
    expect(await f(429, '{}', { 'retry-after': '20' })).toMatchObject({ stage: 'Лимит', fatal: true, retryAfterSec: 20 });
    expect(await f(404)).toMatchObject({ stage: 'Модель', fatal: true });
    expect(await f(400)).toMatchObject({ stage: 'Запрос', fatal: true });
    expect(await f(422)).toMatchObject({ stage: 'Запрос', fatal: true });
    expect(await f(503)).toMatchObject({ stage: 'Сервис', fatal: true });
  });
  it('the message of the service has the key and the text cut out', async () => {
    const e = (await run('openai', () => new Response(JSON.stringify({ error: { message: `bad ${KEY} for Привет, мир. here` } }), { status: 400 })).catch((x: TtsFailure) => x)) as TtsFailure;
    expect(e.reason).not.toContain(KEY);
    expect(e.reason).not.toContain('Привет, мир.');
  });
  it('no network: "Сеть", no sound for a foreign host', async () => {
    const e = (await requestCloudAudio('openai', parts, KEY, (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch, AbortSignal.timeout(5000), false).catch((x: TtsFailure) => x)) as TtsFailure;
    expect(e).toMatchObject({ stage: 'Сеть', fatal: true });
    expect(e.reason).not.toContain(KEY);
  });
});

describe('the key is tied to its host (variant C)', () => {
  it('each provider has its own guard: a request to another host is refused before it is sent, with the key still unsent', async () => {
    const base = vi.fn(async () => new Response(pcm(10)));
    for (const id of ['openai', 'elevenlabs', 'yandex'] as const) {
      const guard = createHostGuardFetch({ allowedHosts: [TTS_PROVIDERS[id].host], baseFetch: base as unknown as typeof fetch });
      await expect(guard('https://evil.example.com/x', { headers: { Authorization: `Bearer ${KEY}` } })).rejects.toBeInstanceOf(HostGuardError);
      await expect(guard('https://api.openai.com.evil.example/x')).rejects.toBeInstanceOf(HostGuardError);
    }
    expect(base).not.toHaveBeenCalled();
  });
  it('the four hosts are fixed', () => {
    expect([...VOICE_HOSTS]).toEqual(['generativelanguage.googleapis.com', 'api.openai.com', 'api.elevenlabs.io', 'tts.api.cloud.yandex.net']);
  });
});
