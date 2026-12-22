import { describe, expect, it, vi } from 'vitest';
import { audioFromInteraction, decodeAudio, TTS_ROUTES } from '../src/app/main/voice-gemini.js';
import { createTtsService } from '../src/app/main/voice-tts.js';

const KEY = 'AIzaSyDUMMY_KEY_FOR_TESTS_0123456789abcd';
const pcmB64 = (n: number) => Buffer.from(new Uint8Array(n).fill(2)).toString('base64');
const interactionOk = (n = 48000) => new Response(JSON.stringify({ steps: [{ type: 'model_output', content: [{ type: 'audio', data: pcmB64(n) }] }] }), { status: 200 });
const contentOk = (n = 48000) => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/L16;codec=pcm;rate=24000', data: pcmB64(n) } }] } }] }), { status: 200 });
const err = (status: number, message: string, headers: Record<string, string> = {}) => new Response(JSON.stringify({ error: { code: status, message, status: 'X' } }), { status, headers });

function make(fetchImpl: (url: string, init: RequestInit) => Promise<Response>, opts: { key?: string | undefined; proxy?: boolean } = {}) {
  const fetchMock = vi.fn(fetchImpl);
  const tts = createTtsService({
    geminiKey: () => ('key' in opts ? opts.key : KEY),
    baseFetch: fetchMock as unknown as typeof fetch,
    emitAudio: () => undefined,
    emitSay: () => undefined,
    now: () => 0,
    viaProxy: () => opts.proxy === true,
  });
  return { tts, fetchMock };
}
const o = { voice: 'Charon', style: 'Спокойно', tempo: 1 };

describe('the check of the Gemini voice: every cause in words', () => {
  it('no key: one row, no request', async () => {
    const { tts, fetchMock } = make(async () => interactionOk(), { key: undefined });
    const r = await tts.check(o);
    expect(r.ok).toBe(false);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ stage: 'Ключ' });
    expect(r.rows[0]!.reason).toMatch(/Нет ключа Gemini/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('no network: says so, with the wording for "no proxy" and "proxy", and the other routes are listed as not checked', async () => {
    const boom = async () => {
      throw new TypeError('fetch failed http://user:secret@proxy.example:3128');
    };
    const direct = await make(boom).tts.check(o);
    expect(direct.rows[0]).toMatchObject({ ok: false, stage: 'Сеть' });
    expect(direct.rows[0]!.reason).toMatch(/нет сети, закрыт доступ или нужен прокси/);
    expect(direct.rows.slice(1).every((x) => x.stage === 'Не проверялось')).toBe(true);
    expect(direct.rows).toHaveLength(TTS_ROUTES.length);
    expect(direct.viaProxy).toBe(false);
    const proxied = await make(boom, { proxy: true }).tts.check(o);
    expect(proxied.rows[0]!.reason).toMatch(/прокси не отвечает/);
    expect(proxied.viaProxy).toBe(true);
    expect(JSON.stringify(proxied)).not.toMatch(/secret|proxy\.example/); // nothing of the proxy address
  });

  it('a timeout is not "no network" but "no answer in 20 s"', async () => {
    const r = await make(async () => {
      throw Object.assign(new Error('x'), { name: 'TimeoutError' });
    }).tts.check(o);
    expect(r.rows[0]!.reason).toMatch(/Нет ответа за 20 с/);
  });

  it('a rejected key (HTTP 400 "API key not valid" or 401): the key is named as the cause and is never echoed', async () => {
    for (const res of [() => err(400, `API key not valid. Please pass a valid API key. ${KEY}`), () => err(401, 'Unauthorized')]) {
      const r = await make(async () => res()).tts.check(o);
      expect(r.rows[0]).toMatchObject({ ok: false, stage: 'Ключ' });
      expect(r.rows[0]!.reason).toMatch(/Ключ Gemini не принят/);
      expect(JSON.stringify(r)).not.toContain(KEY);
      expect(JSON.stringify(r)).not.toContain('AIzaSy');
      expect(r.rows.slice(1).every((x) => x.stage === 'Не проверялось')).toBe(true);
    }
  });

  it('HTTP 403 for the region means "a proxy is needed"; other 403 means no right for the model', async () => {
    const loc = await make(async () => err(403, 'User location is not supported for the API use.')).tts.check(o);
    expect(loc.rows[0]).toMatchObject({ stage: 'Регион' });
    expect(loc.rows[0]!.reason).toMatch(/нужен прокси/);
    const perm = await make(async () => err(403, 'Permission denied on model')).tts.check(o);
    expect(perm.rows[0]).toMatchObject({ stage: 'Доступ' });
  });

  it('an unknown model (404) on every route: one row per route, each with the status and the short API message', async () => {
    const r = await make(async () => err(404, 'models/xyz is not found for API version v1beta')).tts.check(o);
    expect(r.ok).toBe(false);
    expect(r.rows).toHaveLength(TTS_ROUTES.length);
    expect(r.rows.every((x) => x.stage === 'Модель' && /HTTP 404/.test(x.reason) && /not found/.test(x.reason))).toBe(true);
    expect(r.rows.map((x) => x.route)[0]).toBe('gemini-3.8-flash-tts (Interactions)');
  });

  it('a 400 about the request (not the key) names the API message but not the text sent', async () => {
    const r = await make(async () => err(400, 'Invalid value at generation_config. text was Проверка голоса here')).tts.check(o);
    expect(r.rows[0]).toMatchObject({ stage: 'Запрос' });
    expect(r.rows[0]!.reason).toMatch(/HTTP 400/);
    expect(r.rows[0]!.reason).not.toContain('Проверка голоса');
  });

  it('limit 429: the wait is shown, the other routes are not asked', async () => {
    const { tts, fetchMock } = make(async () => err(429, 'Quota exceeded', { 'retry-after': '17' }));
    const r = await tts.check(o);
    expect(r.rows[0]).toMatchObject({ stage: 'Лимит' });
    expect(r.rows[0]!.reason).toMatch(/429.*17 с/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('a server error of Gemini (503)', async () => {
    const r = await make(async () => err(503, 'The model is overloaded')).tts.check(o);
    expect(r.rows[0]).toMatchObject({ stage: 'Сервис' });
    expect(r.rows[0]!.reason).toMatch(/HTTP 503/);
  });

  it('a 200 answer without sound or of an unexpected shape: named as the format problem with the field names only', async () => {
    const r = await make(async () => new Response(JSON.stringify({ candidates: [], usageMetadata: { x: 1 } }), { status: 200 })).tts.check(o);
    expect(r.rows.every((x) => x.stage === 'Формат ответа')).toBe(true);
    expect(r.rows[0]!.reason).toMatch(/без звука.*candidates, usageMetadata/);
    expect(r.rows).toHaveLength(TTS_ROUTES.length);
    const notJson = await make(async () => new Response('<html>', { status: 200 })).tts.check(o);
    expect(notJson.rows[0]!.reason).toMatch(/не разобрался как JSON/);
  });

  it('success: the length of the audio and the time; a route that fails before it is listed too', async () => {
    const r = await make(async (url) => (url.endsWith('/interactions') ? err(404, 'no') : url.includes('flash-tts:generateContent') ? contentOk(48000) : err(404, 'no'))).tts.check(o);
    expect(r.ok).toBe(true);
    expect(r.working).toBe('gemini-3.8-flash-tts (generateContent)');
    expect(r.rows[0]).toMatchObject({ ok: false, stage: 'Модель' });
    expect(r.rows[1]).toMatchObject({ ok: true, stage: 'Успех', audioSec: 1 });
    expect(r.rows[1]!.reason).toMatch(/Звук получен: 1\.0 с, 24000 Гц/);
    expect(typeof r.rows[1]!.ms).toBe('number');
    expect(r.rows).toHaveLength(TTS_ROUTES.length);
    expect(r.summary).toBe('Работает: gemini-3.8-flash-tts (generateContent)');
  });

  it('sends the same short text on every route, through the host guard (https, api host only), the key only in a header', async () => {
    const { tts, fetchMock } = make(async () => interactionOk());
    await tts.check(o);
    for (const [url, init] of fetchMock.mock.calls) {
      expect(String(url)).toMatch(/^https:\/\/generativelanguage\.googleapis\.com\/v1beta\//);
      expect(String(url)).not.toContain('AIza');
      expect((init!.headers as Record<string, string>)['x-goog-api-key']).toBe(KEY);
      expect(String(init!.body)).toContain('Проверка голоса');
      expect(String(init!.body)).not.toContain(KEY);
      expect(init!.redirect).toBe('error');
    }
  });

  it('the result never holds the key', async () => {
    const r = await make(async () => err(400, `bad request ${KEY}`)).tts.check(o);
    expect(JSON.stringify(r)).not.toContain(KEY);
  });
});

describe('why the speech fell back (the reason for the indicator)', () => {
  const run = async (fetchImpl: (url: string, init: RequestInit) => Promise<Response>, noKey = false) => {
    const reasons: Array<string | undefined> = [];
    const { tts } = make(fetchImpl, noKey ? { key: undefined } : {});
    const s = tts.begin({ allowCloud: true, voice: 'Charon', style: 's', tempo: 1 }, { onFallback: (r) => reasons.push(r) });
    s.push('Раз.');
    s.push('Два.');
    await s.end();
    return reasons;
  };
  it('names the cause once per answer', async () => {
    expect(await run(async () => err(401, 'x'))).toEqual([expect.stringMatching(/^Ключ: Ключ Gemini не принят/)]);
    expect(await run(async () => interactionOk(), true)).toEqual([expect.stringMatching(/^Ключ: нет ключа Gemini/)]);
    expect(await run(async () => { throw new TypeError('x'); })).toEqual([expect.stringMatching(/^Сеть:/)]);
  });
  it('the owner\'s choice (cloud off / private) is not reported as a problem', async () => {
    const { tts } = make(async () => interactionOk());
    const seen: Array<string | undefined> = [];
    const s = tts.begin({ allowCloud: false, voice: 'Charon', style: 's', tempo: 1 }, { onFallback: (r) => seen.push(r) });
    s.push('Раз.');
    await s.end();
    expect(seen).toEqual([undefined]);
  });
});

describe('reading the audio', () => {
  it('takes the rate from a WAV header and drops it; raw PCM keeps the rate of the mime type', () => {
    const header = new Uint8Array(44);
    const v = new DataView(header.buffer);
    header.set([82, 73, 70, 70], 0);
    header.set([87, 65, 86, 69], 8);
    header.set([102, 109, 116, 32], 12);
    v.setUint32(16, 16, true);
    v.setUint32(24, 16000, true);
    header.set([100, 97, 116, 97], 36);
    v.setUint32(40, 8, true);
    const wav = new Uint8Array([...header, 1, 0, 2, 0, 3, 0, 4, 0]);
    const d = decodeAudio(Buffer.from(wav).toString('base64'));
    expect(d!.rate).toBe(16000);
    expect(d!.pcm.length).toBe(8);
    expect(decodeAudio(pcmB64(100), 'audio/l16;rate=16000')!.rate).toBe(16000);
    expect(decodeAudio('', undefined)).toBeUndefined();
  });
  it('an Interactions answer: the last audio block of the model_output steps', () => {
    expect(audioFromInteraction({ steps: [{ type: 'user_input' }, { type: 'model_output', content: [{ type: 'text' }, { type: 'audio', data: pcmB64(20) }] }] })!.pcm.length).toBe(20);
    expect(audioFromInteraction({ steps: [] })).toBeUndefined();
    expect(audioFromInteraction(null)).toBeUndefined();
  });
});
