import { createHostGuardFetch } from '../../core/host-guard.js';
import type { VoiceAudioChunk, VoiceSayCommand } from '../shared/voice.js';
import { splitSentences, tempoPhrase, toSpokenText } from '../shared/voice-text.js';

import { TTS_PROVIDERS, type OwnKeyProviderId, type TtsProviderId } from '../shared/voice-providers.js';
import { analyzeEdges, conditionPcm } from '../shared/voice-audio.js';
import { requestCloudAudio } from './voice-cloud.js';
import type { VoiceDebug } from './voice-debug.js';
import { audioFromResponse, requestAudio, routeLabel, TTS_ROUTES, TtsFailure, type CheckResult, type CheckRow, type DecodedAudio } from './voice-gemini.js';

export { audioFromResponse, GEMINI_TTS_MODELS, TTS_ROUTES } from './voice-gemini.js';

const TIMEOUT_MS = 20_000;
const CACHE_TEXT_MAX = 40;
const CACHE_MAX = 24;
/** Sentences made at the same time (the next ones are asked for while the first one plays). */
const PARALLEL = 3;
/** Short reactions, made once after the consent (and cached) so that they are ready at once. */
export const REACTIONS: readonly string[] = ['Слушаю.', 'Готово.', 'Секунду.', 'Да?'];

export interface TtsDeps {
  geminiKey: () => string | undefined;
  /** The key of a voice service with its own key (OpenAI, ElevenLabs, Yandex): read at the moment of use, never kept. */
  providerKey?: (provider: OwnKeyProviderId) => string | undefined;
  /** The fetch of the services other than Gemini (they never use the Gemini proxy). Tests replace it; the default is `baseFetch`, then the direct one. */
  providerFetch?: typeof fetch;
  /** The base fetch: the proxy fetch when a proxy is set (Gemini only), else undefined = the direct one. Tests replace it. */
  baseFetch?: typeof fetch;
  emitAudio: (chunk: VoiceAudioChunk) => void;
  emitSay: (cmd: VoiceSayCommand) => void;
  now: () => number;
  /** A proxy is set for Gemini (only changes the wording of a network failure). */
  viaProxy?: () => boolean;
  /** Keeps the sound of the last answer in memory and measures it (the debug buttons). */
  debug?: VoiceDebug;
}

export type FallbackMode = 'retry' | 'windows' | 'silent';

/** Failures where a second try cannot help: the limit, the key, the region, the access. */
const NO_RETRY_STAGES = new Set(['Лимит', 'Ключ', 'Регион', 'Доступ', 'Остановлено']);

export interface SpeakOptions {
  /** Cloud speech is allowed (setting on, the answer is not private, nothing stopped). */
  allowCloud: boolean;
  voice: string;
  style: string;
  /** Speed of speech: said to Gemini in the style, and the rate of the Windows voice. */
  tempo: number;
  /** The service that speaks (default Gemini) and its choices. */
  provider?: TtsProviderId;
  providerVoice?: string;
  providerModel?: string;
  yandexAuth?: 'apikey' | 'iam';
  yandexFolder?: string;
  /** What to do when the cloud voice cannot be used: try the sentence once more and then use Windows (default), use Windows at once, or stay silent (text only). */
  fallback?: FallbackMode;
  signal?: AbortSignal;
}

export interface SessionHooks {
  /** The first request to Gemini was sent. */
  onRequest?: () => void;
  /** The first piece of sound is handed to the window (`cloud`: made by Gemini, else the Windows voice was asked). */
  onFirstSound?: (engine: TtsEngine) => void;
  /** The cloud voice failed or could not be used, and the Windows voice speaks instead: why, in words (undefined: the owner or the privacy rule chose it). */
  onFallback?: (reason: string | undefined, info?: { midway: boolean; silent: boolean }) => void;
}

export type TtsEngine = TtsProviderId | 'windows';

export interface SessionResult {
  engine: TtsEngine | 'silent';
  sentences: number;
  cloudSentences: number;
  windowsSentences: number;
  /** The answer began with the cloud voice and finished with Windows. */
  mixed: boolean;
}

/** The line in front of the text that tells Gemini how to speak: the style of the owner and the speed. */
export const styleLine = (style: string, tempo: number): string => [style.trim(), tempoPhrase(tempo)].filter((p) => p !== '').join('. ');

/**
 * Speech: Gemini TTS by sentences, the voice of Windows as the fallback. Sentences can arrive one by one while the model still writes
 * (`begin`): each is asked for at once (up to 3 at the same time) and handed to the window in order. Only the text of the answer leaves
 * the computer, and only when `allowCloud`; nothing is written to disk or to the journal.
 */
export function createTtsService(deps: TtsDeps) {
  const guarded = createHostGuardFetch({ allowedHosts: ['generativelanguage.googleapis.com'], ...(deps.baseFetch ? { baseFetch: deps.baseFetch } : {}) });
  // every other service has its own guard with its one host: its key can only go there
  const otherBase = deps.providerFetch ?? deps.baseFetch;
  const guardedOf: Record<Exclude<TtsProviderId, 'gemini'>, typeof fetch> = {
    openai: createHostGuardFetch({ allowedHosts: ['api.openai.com'], ...(otherBase ? { baseFetch: otherBase } : {}) }),
    elevenlabs: createHostGuardFetch({ allowedHosts: ['api.elevenlabs.io'], ...(otherBase ? { baseFetch: otherBase } : {}) }),
    yandex: createHostGuardFetch({ allowedHosts: ['tts.api.cloud.yandex.net'], ...(otherBase ? { baseFetch: otherBase } : {}) }),
  };
  const providerOf = (o: { provider?: TtsProviderId }): TtsProviderId => o.provider ?? 'gemini';
  const keyOf = (provider: TtsProviderId): string | undefined => (provider === 'gemini' ? deps.geminiKey() : deps.providerKey?.(provider));
  /** Why a service cannot be used right now before any request (no key, no voice), in words; undefined when it can. */
  const missing = (o: { provider?: TtsProviderId; providerVoice?: string }, key: string | undefined): string | undefined => {
    const p = providerOf(o);
    const label = TTS_PROVIDERS[p].label;
    if (key === undefined || key === '') return p === 'gemini' ? 'Ключ: нет ключа Gemini (раздел «Модели и ключи»)' : `Ключ: нет ключа ${label} (Настройки → Голос → Озвучка)`;
    if (p === 'elevenlabs' && (o.providerVoice ?? '') === '') return 'Голос: не введён идентификатор голоса ElevenLabs (Настройки → Голос → Озвучка)';
    return undefined;
  };
  const cloudParts = (text: string, o: SpeakOptions, line: string) => ({ text, voice: o.providerVoice ?? '', model: o.providerModel ?? '', line, tempo: o.tempo, yandexAuth: o.yandexAuth ?? ('apikey' as const), yandexFolder: o.yandexFolder ?? '' });
  const cache = new Map<string, { pcm: Uint8Array; rate: number }>();
  let modelIndex = 0;
  const blocked = new Map<TtsProviderId, number>();
  const quotaDay = new Map<TtsProviderId, string>();
  const dayNow = () => new Date(deps.now()).toISOString().slice(0, 10);
  const quotaDown = (p: TtsProviderId) => quotaDay.get(p) === dayNow();
  const QUOTA_RE = /quota|exhausted|free.?tier|billing|per day|daily|лимит бесплатного/i;
  const noteFailure = (provider: TtsProviderId, e: unknown): void => {
    if (!(e instanceof TtsFailure)) return;
    if (e.status === 429 && QUOTA_RE.test(e.reason)) quotaDay.set(provider, dayNow());
    else if (e.retryAfterSec !== undefined || e.status === 429) blocked.set(provider, deps.now() + Math.min(e.retryAfterSec ?? 60, 300) * 1000);
  };
  const quotaText = (p: TtsProviderId) => `Лимит бесплатного тарифа: облачная озвучка ${TTS_PROVIDERS[p].label} до смены дня или перезапуска не используется, говорит голос Windows`;
  let nextId = 1;
  const sessions = new Set<AbortController>();
  let busy = 0;
  let waiting: Array<() => void> = [];

  const slot = async <T>(job: () => Promise<T>): Promise<T> => {
    if (busy >= PARALLEL) await new Promise<void>((resolve) => waiting.push(resolve));
    busy++;
    try {
      return await job();
    } finally {
      busy--;
      waiting.shift()?.();
    }
  };

  let routeIndex = 0;
  const viaProxy = () => deps.viaProxy?.() === true;

  /** One piece as the cloud made it, then cleaned: offset removed, quiet noise cut at the edges, 15 ms fade in and out (no click at a joint). */
  const clean = (a: DecodedAudio): DecodedAudio => {
    deps.debug?.noteRaw(a.pcm, a.rate);
    return { pcm: conditionPcm(a.pcm, a.rate), rate: a.rate };
  };

  async function synth(text: string, o: SpeakOptions, key: string, signal: AbortSignal): Promise<DecodedAudio> {
    const line = styleLine(o.style, o.tempo);
    const provider = providerOf(o);
    const cacheKey = provider === 'gemini' ? `${o.voice}|${line}|${text}` : `${provider}|${o.providerVoice}|${o.providerModel}|${o.yandexAuth}|${o.tempo}|${text}`;
    const hit = text.length <= CACHE_TEXT_MAX ? cache.get(cacheKey) : undefined;
    if (hit) return hit;
    if (provider !== 'gemini') {
      try {
        const audio = clean(await requestCloudAudio(provider, cloudParts(text, o, line), key, guardedOf[provider], AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)])));
        if (text.length <= CACHE_TEXT_MAX) {
          if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
          cache.set(cacheKey, audio);
        }
        return audio;
      } catch (e) {
        noteFailure(provider, e);
        throw e;
      }
    }
    let lastError: TtsFailure = new TtsFailure('Модель', 'Нет подходящей модели', false);
    for (let i = routeIndex; i < TTS_ROUTES.length; i++) {
      try {
        const audio = clean(await requestAudio(TTS_ROUTES[i]!, { text, voice: o.voice, line }, key, guarded, AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]), viaProxy()));
        routeIndex = i;
        if (text.length <= CACHE_TEXT_MAX) {
          if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
          cache.set(cacheKey, audio);
        }
        return audio;
      } catch (e) {
        if (!(e instanceof TtsFailure)) throw e;
        lastError = e;
        noteFailure('gemini', e);
        if (e.fatal) throw e; // the next route would fail the same way
      }
    }
    throw lastError;
  }

  /** What to tell the owner about a failure. */
  const describe = (e: unknown): string => (e instanceof TtsFailure ? `${e.stage}: ${e.reason}` : 'Неизвестная ошибка озвучки');

  /** A speaking session: `push` sentences as they come, `end` when there are no more. */
  function begin(o: SpeakOptions, hooks: SessionHooks = {}) {
    const controller = new AbortController();
    sessions.add(controller);
    const signal = o.signal ? AbortSignal.any([o.signal, controller.signal]) : controller.signal;
    const id = nextId++;
    const provider = providerOf(o);
    const label = TTS_PROVIDERS[provider].label;
    const key = o.allowCloud ? keyOf(provider) : undefined;
    const lacks = o.allowCloud ? missing(o, key) : undefined;
    // private / cloud off / no key / a wait after 429: the cloud is not used at all, the Windows voice speaks
    const mode: FallbackMode = o.fallback ?? 'retry';
    // the owner (or the privacy rule) chose no cloud, or the cloud is known to be unusable right now
    const cloudKnownDown = o.allowCloud && (lacks !== undefined || deps.now() < (blocked.get(provider) ?? 0) || quotaDown(provider));
    let fellBack = !o.allowCloud || cloudKnownDown;
    let silent = cloudKnownDown && mode === 'silent';
    let failure: unknown;
    let cloudSentences = 0;
    let windowsSentences = 0;
    deps.debug?.begin();
    let reported = false;
    const report = (reason: string | undefined, info?: { midway: boolean; silent: boolean }) => {
      if (reported) return;
      reported = true;
      hooks.onFallback?.(reason, info);
    };
    if (fellBack && o.allowCloud) report(lacks ?? (quotaDown(provider) ? quotaText(provider) : `Лимит: ${label} просит подождать (429)`), { midway: false, silent });
    else if (fellBack) report(undefined);
    let chain: Promise<void> = Promise.resolve();
    let count = 0;
    let first = true;
    let requested = false;
    let usedCloud = false;
    let ended: Promise<SessionResult> | undefined;
    const firstSound = (engine: TtsEngine) => {
      if (first) {
        first = false;
        hooks.onFirstSound?.(engine);
      }
    };

    return {
      get id(): number {
        return id;
      },
      push(sentence: string): void {
        const text = sentence.trim();
        if (text === '' || signal.aborted || ended) return;
        count++;
        let made: Promise<{ pcm: Uint8Array; rate: number } | undefined> = Promise.resolve(undefined);
        if (!fellBack && key !== undefined) {
          if (!requested) {
            requested = true;
            hooks.onRequest?.();
          }
          made = slot(async () => {
            try {
              return await synth(text, o, key, signal);
            } catch (e) {
              // one more try for a failure that may pass (a bad moment of the network, a 5xx), never for a limit, a key or a region
              if (mode === 'retry' && !signal.aborted && !(e instanceof TtsFailure && NO_RETRY_STAGES.has(e.stage))) return await synth(text, o, key, signal);
              throw e;
            }
          }).catch((e) => {
            failure = e;
            return undefined;
          });
        }
        chain = chain.then(async () => {
          const audio = await made;
          if (signal.aborted) return;
          if (audio && !fellBack) {
            usedCloud = true;
            cloudSentences++;
            firstSound(provider);
            deps.debug?.notePlayed(audio.pcm, audio.rate, provider);
            deps.emitAudio({ id, rate: audio.rate, pcm: audio.pcm });
          } else {
            if (!fellBack) {
              // the cloud failed in the middle of an answer: the rest is spoken by ONE other voice (Windows), or not at all, and it is shown
              fellBack = true;
              silent = mode === 'silent';
              report(failure instanceof TtsFailure && quotaDown(provider) ? quotaText(provider) : describe(failure), { midway: cloudSentences > 0, silent });
            }
            if (silent) return; // text only: nothing is spoken
            windowsSentences++;
            firstSound('windows');
            deps.emitSay({ id, text, rate: o.tempo });
          }
        });
      },
      /** No more sentences. Resolves when everything has been handed to the window (not when it has been played). */
      end(): Promise<SessionResult> {
        ended ??= chain.then(() => {
          sessions.delete(controller);
          return { engine: silent && !usedCloud ? ('silent' as const) : usedCloud ? provider : ('windows' as const), sentences: count, cloudSentences, windowsSentences, mixed: cloudSentences > 0 && windowsSentences > 0 };
        });
        return ended;
      },
      abort(): void {
        controller.abort();
        sessions.delete(controller);
      },
    };
  }

  /** The check of a service with one route: one short word, the same path as in work, one row. */
  async function checkOther(o: Omit<SpeakOptions, 'allowCloud'>, provider: Exclude<TtsProviderId, 'gemini'>): Promise<CheckResult> {
    const label = TTS_PROVIDERS[provider].label;
    const key = keyOf(provider);
    const lacks = missing(o, key);
    if (lacks !== undefined || !key) {
      const reason = lacks ?? `Ключ: нет ключа ${label}`;
      const [stage = 'Ключ', ...rest] = reason.split(': ');
      return { ok: false, viaProxy: false, rows: [{ route: label, ok: false, stage, reason: rest.join(': ') || reason }], working: null, summary: reason };
    }
    const t0 = deps.now();
    try {
      const audio = await requestCloudAudio(provider, cloudParts('Проверка', { ...o, allowCloud: true }, styleLine(o.style, o.tempo)), key, guardedOf[provider], AbortSignal.timeout(TIMEOUT_MS));
      const sec = Math.round((audio.pcm.length / 2 / audio.rate) * 10) / 10;
      return { ok: true, viaProxy: false, rows: [{ route: label, ok: true, stage: 'Успех', reason: `Звук получен: ${sec.toFixed(1)} с, ${audio.rate} Гц`, ms: Math.round(deps.now() - t0), audioSec: sec }], working: label, summary: `Работает: ${label}` };
    } catch (e) {
      const f = e instanceof TtsFailure ? e : new TtsFailure('Ответ API', 'Неизвестная ошибка', true);
      return { ok: false, viaProxy: false, rows: [{ route: label, ok: false, stage: f.stage, reason: f.reason, ms: Math.round(deps.now() - t0) }], working: null, summary: `${f.stage}: ${f.reason}` };
    }
  }

  return {
    /** Speech is being made or handed over. */
    get active(): boolean {
      return sessions.size > 0;
    },
    /** Breaks all speech: nothing more is made or sent. */
    stop(): void {
      for (const c of [...sessions]) c.abort();
      sessions.clear();
    },
    begin,
    debugReport: () => deps.debug?.report() ?? { available: false },
    debugSave: () => deps.debug?.save() ?? { ok: false, message: 'Отладка не подключена.' },
    /** Speaks a whole text (a short reaction, or an answer that was not streamed). */
    async speak(markdown: string, o: SpeakOptions, hooks?: SessionHooks): Promise<SessionResult> {
      const sentences = splitSentences(toSpokenText(markdown));
      if (sentences.length === 0) return { engine: 'windows', sentences: 0, cloudSentences: 0, windowsSentences: 0, mixed: false };
      this.stop();
      const s = begin(o, hooks);
      for (const sentence of sentences) s.push(sentence);
      return s.end();
    },
    /** Makes the short reactions ahead of time (they stay in the memory cache) and opens the connection. Nothing is played. Returns why it failed, if it did. */
    async prewarm(o: Omit<SpeakOptions, 'allowCloud'>): Promise<string | undefined> {
      const provider = providerOf(o);
      const key = keyOf(provider);
      const lacks = missing(o, key);
      if (lacks !== undefined || !key) return lacks ?? 'Ключ: нет ключа';
      if (quotaDown(provider)) return quotaText(provider);
      if (deps.now() < (blocked.get(provider) ?? 0)) return `Лимит: ${TTS_PROVIDERS[provider].label} просит подождать (429)`;
      const signal = AbortSignal.timeout(TIMEOUT_MS * 2);
      for (const text of REACTIONS) {
        try {
          await synth(text, { ...o, allowCloud: true }, key, signal);
        } catch (e) {
          return describe(e); // the first failure ends the warm-up: it is only an optimisation, but the reason is shown
        }
      }
      return undefined;
    },
    /**
     * The check button: one short request ("Проверка голоса") to every route of the chain, one row each. Same path as in work: the host guard,
     * the key of the keyring (passed in by the caller, never shown), the proxy. A failure that would be the same for every route (no network, bad key,
     * limit) stops the rest, which are listed as not checked.
     */
    async check(o: Omit<SpeakOptions, 'allowCloud'>): Promise<CheckResult> {
      const provider = providerOf(o);
      if (provider !== 'gemini') return checkOther(o, provider);
      const key = deps.geminiKey();
      const proxy = viaProxy();
      const rows: CheckRow[] = [];
      if (!key) {
        return { ok: false, viaProxy: proxy, rows: [{ route: 'все модели', ok: false, stage: 'Ключ', reason: 'Нет ключа Gemini: задайте его в разделе «Модели и ключи»' }], working: null, summary: 'Ключ: нет ключа Gemini' };
      }
      const text = 'Проверка голоса';
      const line = styleLine(o.style, o.tempo);
      let stopReason: string | undefined;
      let working: string | null = null;
      for (const r of TTS_ROUTES) {
        const label = routeLabel(r);
        if (stopReason !== undefined) {
          rows.push({ route: label, ok: false, stage: 'Не проверялось', reason: stopReason });
          continue;
        }
        const t0 = deps.now();
        try {
          const audio = await requestAudio(r, { text, voice: o.voice, line }, key, guarded, AbortSignal.timeout(TIMEOUT_MS), proxy);
          rows.push({ route: label, ok: true, stage: 'Успех', reason: `Звук получен: ${(audio.pcm.length / 2 / audio.rate).toFixed(1)} с, ${audio.rate} Гц`, ms: Math.round(deps.now() - t0), audioSec: Math.round((audio.pcm.length / 2 / audio.rate) * 10) / 10 });
          working ??= label;
        } catch (e) {
          const f = e instanceof TtsFailure ? e : new TtsFailure('Ответ API', 'Неизвестная ошибка', true);
          rows.push({ route: label, ok: false, stage: f.stage, reason: f.reason, ms: Math.round(deps.now() - t0) });
          if (f.fatal) stopReason = `Остановлено после ошибки выше (${f.stage}): остальные модели ответили бы так же`;
        }
      }
      const ok = working !== null;
      const first = rows.find((x) => !x.ok);
      return { ok, viaProxy: proxy, rows, working, summary: ok ? `Работает: ${working}` : first ? `${first.stage}: ${first.reason}` : 'Нет ответа' };
    },
  };
}
export type TtsService = ReturnType<typeof createTtsService>;
