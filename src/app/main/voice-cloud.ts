import { HostGuardError } from '../../core/host-guard.js';
import { TTS_PROVIDERS, type TtsProviderId } from '../shared/voice-providers.js';
import { TtsFailure, type DecodedAudio } from './voice-gemini.js';

/**
 * The three voice services besides Gemini: OpenAI, ElevenLabs, Yandex SpeechKit. One request each, raw 16-bit mono PCM back, so nothing has to be
 * decoded (no mp3, no new package). Formats come from the official documentation read on 2026-10-29:
 *  - OpenAI: POST /v1/audio/speech, "Authorization: Bearer", `response_format: pcm` = raw 24 kHz 16-bit signed little-endian samples, no header.
 *  - Yandex: POST /speech/v1/tts:synthesize, `format=lpcm&sampleRateHertz=48000` (16 bit mono, from the sox example of the documentation),
 *    "Authorization: Api-Key" (service account) or "Bearer" (IAM token, with `folderId` for a user account).
 *  - ElevenLabs: POST /v1/text-to-speech/{voice_id}?output_format=pcm_24000, header `xi-api-key`, JSON `text` and optional `model_id`
 *    (official Python SDK; the documentation site itself was not reachable). 16-bit mono is an ASSUMPTION: the check button tells.
 * This file holds no fetch of its own: it only uses the guarded one it is given. The key goes only into a header.
 */
export type CloudProviderId = Exclude<TtsProviderId, 'gemini'>;

export interface CloudParts {
  text: string;
  voice: string;
  model: string;
  /** The style line (the owner's style and the speed). */
  line: string;
  tempo: number;
  yandexAuth: 'apikey' | 'iam';
  yandexFolder: string;
}

export interface CloudRequest {
  url: string;
  init: { method: 'POST'; headers: Record<string, string>; body: string };
}

const RATE: Readonly<Record<CloudProviderId, number>> = { openai: 24000, elevenlabs: 24000, yandex: 48000 };

export function cloudRequest(provider: CloudProviderId, p: CloudParts, key: string): CloudRequest {
  const host = TTS_PROVIDERS[provider].host;
  if (provider === 'openai') {
    return {
      url: `https://${host}/v1/audio/speech`,
      init: {
        method: 'POST',
        headers: { 'content-type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({ model: p.model, input: p.text, voice: p.voice, response_format: 'pcm', ...(p.model === 'gpt-4o-mini-tts' && p.line !== '' ? { instructions: p.line } : {}) }),
      },
    };
  }
  if (provider === 'elevenlabs') {
    return {
      url: `https://${host}/v1/text-to-speech/${encodeURIComponent(p.voice)}?output_format=pcm_24000`,
      init: { method: 'POST', headers: { 'content-type': 'application/json', 'xi-api-key': key }, body: JSON.stringify({ text: p.text, ...(p.model !== '' ? { model_id: p.model } : {}) }) },
    };
  }
  const form = new URLSearchParams({ text: p.text, lang: 'ru-RU', voice: p.voice, format: 'lpcm', sampleRateHertz: '48000', speed: Math.min(3, Math.max(0.1, p.tempo)).toFixed(2) });
  if (p.yandexFolder !== '') form.set('folderId', p.yandexFolder);
  return {
    url: `https://${host}/speech/v1/tts:synthesize`,
    init: {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', Authorization: `${p.yandexAuth === 'iam' ? 'Bearer' : 'Api-Key'} ${key}` },
      body: form.toString(),
    },
  };
}

/** The message of the service, cut and cleaned: no key, no text of the request. */
async function apiMessage(res: Response, key: string, text: string): Promise<string> {
  try {
    const raw = await res.text();
    let m = raw;
    try {
      const j = JSON.parse(raw) as { error?: { message?: unknown } | string; message?: unknown; detail?: { message?: unknown } | string };
      const pick = [typeof j.error === 'string' ? j.error : j.error?.message, j.message, typeof j.detail === 'string' ? j.detail : j.detail?.message].find((x) => typeof x === 'string');
      m = typeof pick === 'string' ? pick : '';
    } catch {
      // not JSON: the raw text, cut below
    }
    if (key) m = m.split(key).join('…');
    if (text) m = m.split(text).join('…');
    return m.replace(/\s+/g, ' ').trim().slice(0, 160);
  } catch {
    return '';
  }
}

/** One request. Returns 16-bit mono PCM or throws a TtsFailure in plain words (the same shape as the Gemini one). */
export async function requestCloudAudio(provider: CloudProviderId, p: CloudParts, key: string, fetchFn: typeof fetch, signal: AbortSignal, _viaProxy = false): Promise<DecodedAudio> {
  const label = TTS_PROVIDERS[provider].label;
  const req = cloudRequest(provider, p, key);
  let res: Response;
  try {
    res = await fetchFn(req.url, { ...req.init, signal });
  } catch (e) {
    if (e instanceof HostGuardError) throw new TtsFailure('Сеть', 'Запрос остановлен защитой адресов приложения (внутренняя ошибка)', true);
    if (signal.aborted && (signal.reason as { name?: string } | undefined)?.name !== 'TimeoutError') throw new TtsFailure('Остановлено', 'Запрос прерван', true);
    const timeout = (e as { name?: string } | undefined)?.name === 'TimeoutError' || (signal.reason as { name?: string } | undefined)?.name === 'TimeoutError';
    throw new TtsFailure('Сеть', timeout ? `Нет ответа за 20 с (сеть или ${label} закрыт)` : `Нет соединения с ${label} (нет сети или закрыт доступ)`, true);
  }
  if (res.ok) {
    const type = res.headers.get('content-type') ?? '';
    let bytes = new Uint8Array(await res.arrayBuffer().catch(() => new ArrayBuffer(0)));
    if (/json|text\//i.test(type)) throw new TtsFailure('Формат ответа', `${label} вернул не звук, а текст (${type.split(';')[0]})`, false, res.status);
    if (bytes.length % 2 !== 0) bytes = bytes.slice(0, bytes.length - 1);
    if (bytes.length < 2) throw new TtsFailure('Формат ответа', `${label} вернул пустой звук`, false, res.status);
    return { pcm: bytes, rate: RATE[provider] };
  }
  const status = res.status;
  const msg = await apiMessage(res, key, p.text);
  const tail = msg ? `: ${msg}` : '';
  if (status === 429) {
    const wait = Number(res.headers.get('retry-after'));
    const w = Number.isFinite(wait) && wait > 0 ? wait : undefined;
    throw new TtsFailure('Лимит', `Лимит запросов ${label} (429)${w ? `, повторить через ${Math.min(Math.round(w), 300)} с` : ''}${tail}`, true, status, w);
  }
  if (status === 401 || status === 403) throw new TtsFailure('Ключ', `Ключ ${label} не принят или у него нет прав (HTTP ${status})${tail}`, true, status);
  if (status === 404) throw new TtsFailure('Модель', `Модель или голос не найдены (HTTP 404)${tail}`, true, status);
  if (status === 400 || status === 422) throw new TtsFailure('Запрос', `Запрос отклонён (HTTP ${status}); проверьте голос и модель${tail}`, true, status);
  if (status >= 500) throw new TtsFailure('Сервис', `Сервис ${label} ответил ошибкой (HTTP ${status})${tail}`, true, status);
  throw new TtsFailure('Ответ API', `Неожиданный ответ (HTTP ${status})${tail}`, true, status);
}
