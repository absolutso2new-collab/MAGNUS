import { createHostGuardFetch } from '../../core/host-guard.js';
import { encodeWav } from '../shared/voice-pcm.js';
import { UserFacingError } from './ipc-guard.js';
import type { SpeechRecognizerAdapter } from './voice-adapter.js';

/** Checked against the documentation of Groq on 2026-10-29: model, endpoint, fields; the file limit is 25 MB (an utterance is about 1 MB at most). */
export const GROQ_STT_MODEL = 'whisper-large-v3-turbo';
export const GROQ_STT_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';
const CLOUD_TIMEOUT_MS = 15_000;

export type SttEngine = 'groq' | 'local';
export interface SttResult {
  text: string;
  engine: SttEngine;
  /** Why the cloud was not used (for the hint in the window); null when it was, or was not wanted. */
  cloudProblem: string | null;
}

export interface SttDeps {
  /** The Groq key, read from the keyring at the moment of use (never kept). */
  groqKey: () => string | undefined;
  /** The base fetch (tests replace it); the host guard is put on top. */
  baseFetch?: typeof fetch;
  local: SpeechRecognizerAdapter;
  now: () => number;
}

/**
 * Recognition: Groq whisper in the cloud, the local whisper as the fallback. The cloud is used only when the caller says it is allowed
 * (setting on, not private, not stopped). Any error, 429 or missing key goes to the local one. The audio is held in memory only
 * (a WAV in the request body); nothing about it is written, logged or put in an error.
 */
export function createSttService(deps: SttDeps) {
  const guarded = createHostGuardFetch({ allowedHosts: ['api.groq.com'], ...(deps.baseFetch ? { baseFetch: deps.baseFetch } : {}) });
  let cloudBlockedUntil = 0;

  async function cloud(pcm: Uint8Array, key: string, signal?: AbortSignal): Promise<string> {
    const form = new FormData();
    form.append('file', new Blob([encodeWav(pcm) as BlobPart], { type: 'audio/wav' }), 'speech.wav');
    form.append('model', GROQ_STT_MODEL);
    form.append('language', 'ru');
    form.append('response_format', 'json');
    form.append('temperature', '0');
    const timeout = AbortSignal.timeout(CLOUD_TIMEOUT_MS);
    const res = await guarded(GROQ_STT_URL, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}` },
      body: form,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (res.status === 429) {
      const wait = Number(res.headers.get('retry-after'));
      cloudBlockedUntil = deps.now() + (Number.isFinite(wait) && wait > 0 ? Math.min(wait, 300) : 30) * 1000;
      throw new Error('rate');
    }
    if (!res.ok) throw new Error('http');
    const body = (await res.json()) as { text?: unknown };
    if (typeof body.text !== 'string') throw new Error('shape');
    return body.text.trim().slice(0, 2000);
  }

  return {
    async transcribe(pcm: Uint8Array, o: { allowCloud: boolean; signal?: AbortSignal }): Promise<SttResult> {
      let cloudProblem: string | null = null;
      if (o.allowCloud) {
        const key = deps.groqKey();
        if (!key) cloudProblem = 'Нет ключа Groq: распознаю на этом компьютере';
        else if (deps.now() < cloudBlockedUntil) cloudProblem = 'Лимит Groq исчерпан: пока распознаю на этом компьютере';
        else {
          try {
            return { text: await cloud(pcm, key, o.signal), engine: 'groq', cloudProblem: null };
          } catch {
            if (o.signal?.aborted) throw new UserFacingError('Остановлено');
            cloudProblem = 'Облачное распознавание не ответило: распознаю на этом компьютере';
          }
        }
      }
      if (o.signal?.aborted) throw new UserFacingError('Остановлено');
      if (!(await deps.local.isAvailable())) {
        throw new UserFacingError(cloudProblem ? `${cloudProblem}, но локальная модель не установлена (scripts\\setup-voice.ps1)` : 'Модель речи не найдена. Запустите scripts\\setup-voice.ps1 (см. docs\\INSTALL.md)');
      }
      return { text: await deps.local.transcribe(pcm, o.signal), engine: 'local', cloudProblem };
    },
  };
}
export type SttService = ReturnType<typeof createSttService>;

/** Can anything recognise speech right now (for the hint in the window)? */
export async function sttReady(o: { cloudWanted: boolean; hasKey: boolean; local: SpeechRecognizerAdapter }): Promise<boolean> {
  if (o.cloudWanted && o.hasKey) return true;
  return o.local.isAvailable();
}
