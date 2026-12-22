import { HostGuardError } from '../../core/host-guard.js';
import { decodeAudioBytes, type DecodedAudio } from '../shared/voice-audio.js';

/**
 * Gemini TTS routes, from the official documentation read on 2026-10-29 (ai.google.dev: speech generation, models, pricing).
 * Order: the models that have a free tier first (newest first), the paid one last. The two 3.8 models are documented with the Interactions API
 * (and also served by generateContent, which returns WAV by default); the older ones are generateContent only.
 *  - gemini-3.8-flash-tts           stable, free tier, Russian supported
 *  - gemini-3.8-flash-lite-tts      stable, free tier, Russian supported
 *  - gemini-3.1-flash-tts-preview   legacy preview, free tier (the page recommends moving to 3.8)
 *  - gemini-2.5-flash-preview-tts   free tier, "access limited to past users"
 *  - gemini-2.5-pro-preview-tts     paid only
 * NOT checked live: nothing was sent during development. The check button in the settings tells which route really answers.
 */
export interface TtsRoute {
  model: string;
  api: 'interactions' | 'generateContent';
}
export const TTS_ROUTES: readonly TtsRoute[] = [
  { model: 'gemini-3.8-flash-tts', api: 'interactions' },
  { model: 'gemini-3.8-flash-tts', api: 'generateContent' },
  { model: 'gemini-3.8-flash-lite-tts', api: 'interactions' },
  { model: 'gemini-3.8-flash-lite-tts', api: 'generateContent' },
  { model: 'gemini-3.1-flash-tts-preview', api: 'generateContent' },
  { model: 'gemini-2.5-flash-preview-tts', api: 'generateContent' },
  { model: 'gemini-2.5-pro-preview-tts', api: 'generateContent' },
];
export const GEMINI_TTS_MODELS: readonly string[] = [...new Set(TTS_ROUTES.map((r) => r.model))];

const BASE = 'https://generativelanguage.googleapis.com/v1beta';
export const routeUrl = (r: TtsRoute): string => (r.api === 'interactions' ? `${BASE}/interactions` : `${BASE}/models/${r.model}:generateContent`);
export const routeLabel = (r: TtsRoute): string => `${r.model} (${r.api === 'interactions' ? 'Interactions' : 'generateContent'})`;

/** A failure of one request, in words for the owner. `fatal`: the next route would fail the same way (no network, bad key, limit), so the chain stops. */
export class TtsFailure extends Error {
  constructor(
    readonly stage: string,
    readonly reason: string,
    readonly fatal: boolean,
    readonly status?: number,
    readonly retryAfterSec?: number,
  ) {
    super(reason);
    this.name = 'TtsFailure';
  }
}

export interface RequestParts {
  text: string;
  voice: string;
  /** The style line (the owner's style and the speed). */
  line: string;
}

export type { DecodedAudio };

/** 16-bit mono PCM out of base64: a WAV (RIFF) is unwrapped and its rate, bit depth and channels are read from the header (the header itself is never sound); raw PCM takes the rate from the mime type (24 kHz by default). */
export function decodeAudio(base64: string, mimeType?: string): DecodedAudio | undefined {
  return decodeAudioBytes(new Uint8Array(Buffer.from(base64, 'base64')), mimeType);
}

/** Audio out of a generateContent answer (candidates[].content.parts[].inlineData), or undefined. */
export function audioFromResponse(body: unknown): DecodedAudio | undefined {
  const parts = (body as { candidates?: Array<{ content?: { parts?: Array<{ inlineData?: { data?: unknown; mimeType?: unknown } }> } }> })?.candidates?.[0]?.content?.parts;
  const inline = parts?.find((p) => typeof p.inlineData?.data === 'string')?.inlineData;
  if (!inline || typeof inline.data !== 'string') return undefined;
  return decodeAudio(inline.data, typeof inline.mimeType === 'string' ? inline.mimeType : undefined);
}

/** Audio out of an Interactions answer (steps[] of type model_output, content[] of type audio, base64 in data), or undefined. */
export function audioFromInteraction(body: unknown): DecodedAudio | undefined {
  const steps = (body as { steps?: Array<{ type?: unknown; content?: Array<{ type?: unknown; data?: unknown; mime_type?: unknown }> }> })?.steps;
  if (!Array.isArray(steps)) return undefined;
  let found: { data: string; mime?: string } | undefined;
  for (const step of steps) {
    if (step?.type !== 'model_output' || !Array.isArray(step.content)) continue;
    for (const c of step.content) if (c?.type === 'audio' && typeof c.data === 'string') found = { data: c.data, ...(typeof c.mime_type === 'string' ? { mime: c.mime_type } : {}) };
  }
  return found ? decodeAudio(found.data, found.mime) : undefined;
}

function requestBody(r: TtsRoute, p: RequestParts): string {
  if (r.api === 'interactions') {
    return JSON.stringify({
      model: r.model,
      input: [{ type: 'user_input', content: [{ type: 'text', text: p.text, ...(p.line !== '' ? { annotations: [{ type: 'speech_metadata', style: p.line }] } : {}) }] }],
      response_format: { type: 'audio' },
      generation_config: { speech_config: [{ voice: p.voice }] },
    });
  }
  return JSON.stringify({
    contents: [{ parts: [{ text: p.line !== '' ? `${p.line}: ${p.text}` : p.text }] }],
    generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: p.voice } } } },
  });
}

/** The message of the API, cut and cleaned: no key, no text of the request. */
async function apiMessage(res: Response, key: string, text: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: { message?: unknown } };
    let m = typeof body?.error?.message === 'string' ? body.error.message : '';
    if (key) m = m.split(key).join('…');
    if (text) m = m.split(text).join('…');
    return m.replace(/AIza[0-9A-Za-z_-]{20,}/g, '…').replace(/\s+/g, ' ').trim().slice(0, 160);
  } catch {
    return '';
  }
}

/** One request to one route. Returns the audio or throws a TtsFailure in plain words. The key goes only into a header. */
export async function requestAudio(r: TtsRoute, p: RequestParts, key: string, fetchFn: typeof fetch, signal: AbortSignal, viaProxy: boolean): Promise<DecodedAudio> {
  let res: Response;
  try {
    res = await fetchFn(routeUrl(r), { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': key }, body: requestBody(r, p), signal });
  } catch (e) {
    if (e instanceof HostGuardError) throw new TtsFailure('Сеть', 'Запрос остановлен защитой адресов приложения (внутренняя ошибка)', true);
    if (signal.aborted && (signal.reason as { name?: string } | undefined)?.name !== 'TimeoutError') throw new TtsFailure('Остановлено', 'Запрос прерван', true);
    const timeout = (e as { name?: string } | undefined)?.name === 'TimeoutError' || (signal.reason as { name?: string } | undefined)?.name === 'TimeoutError';
    throw new TtsFailure('Сеть', timeout ? `Нет ответа за 20 с (${viaProxy ? 'прокси или сеть' : 'сеть; если Gemini у вас закрыт, нужен прокси'})` : viaProxy ? 'Нет соединения: прокси не отвечает или недоступен Gemini' : 'Нет соединения с Gemini (нет сети, закрыт доступ или нужен прокси)', true);
  }
  if (res.ok) {
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new TtsFailure('Формат ответа', 'Ответ не разобрался как JSON', false, res.status);
    }
    const audio = r.api === 'interactions' ? audioFromInteraction(body) : audioFromResponse(body);
    if (!audio) {
      const keys = body && typeof body === 'object' ? Object.keys(body as object).slice(0, 6).join(', ') : typeof body;
      throw new TtsFailure('Формат ответа', `Ответ без звука или неожиданного вида (поля: ${keys || 'пусто'})`, false, res.status);
    }
    return audio;
  }
  const status = res.status;
  const msg = await apiMessage(res, key, p.text);
  const tail = msg ? `: ${msg}` : '';
  if (status === 429) {
    const wait = Number(res.headers.get('retry-after'));
    throw new TtsFailure('Лимит', `Лимит запросов Gemini (429)${Number.isFinite(wait) && wait > 0 ? `, повторить через ${Math.min(Math.round(wait), 300)} с` : ''}${tail}`, true, status, Number.isFinite(wait) && wait > 0 ? wait : undefined);
  }
  if (status === 401 || (status === 400 && /api key|api_key/i.test(msg))) throw new TtsFailure('Ключ', `Ключ Gemini не принят (HTTP ${status})${tail}`, true, status);
  if (status === 403) throw new TtsFailure(/location/i.test(msg) ? 'Регион' : 'Доступ', /location/i.test(msg) ? `Gemini недоступен из вашей страны: нужен прокси (HTTP 403)${tail}` : `Доступ запрещён (HTTP 403): ключ не имеет права на эту модель${tail}`, true, status);
  if (status === 404) throw new TtsFailure('Модель', `Модель или метод не найдены (HTTP 404)${tail}`, false, status);
  if (status === 400) throw new TtsFailure('Запрос', `Запрос отклонён (HTTP 400)${tail}`, false, status);
  if (status >= 500) throw new TtsFailure('Сервис', `Сервис Gemini ответил ошибкой (HTTP ${status})${tail}`, true, status);
  throw new TtsFailure('Ответ API', `Неожиданный ответ (HTTP ${status})${tail}`, false, status);
}

export interface CheckRow {
  route: string;
  ok: boolean;
  /** Where it broke ("Ключ", "Сеть", "Модель", "Лимит", "Формат ответа", ...) or "Успех". */
  stage: string;
  /** In plain words. */
  reason: string;
  ms?: number;
  /** Length of the audio in seconds when it worked. */
  audioSec?: number;
}

export interface CheckResult {
  ok: boolean;
  viaProxy: boolean;
  rows: CheckRow[];
  /** The first route that answered, or null. */
  working: string | null;
  summary: string;
}
