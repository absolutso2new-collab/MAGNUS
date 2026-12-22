import { z } from 'zod';
import type { ActionEntry } from '../../security/action-log.js';
import { DEFAULT_VOICE_SETTINGS, END_SILENCE_MS, GEMINI_VOICES, MAX_STYLE_CHARS, SPEAK_OFF_MIGRATION_NOTICE, type VoiceConsent, type VoicePhase, type VoiceSettings, type VoiceSettingsPatch, type VoiceState } from '../shared/voice.js';
import { validPcm } from '../shared/voice-pcm.js';
import { OWN_KEY_PROVIDER_IDS, PROVIDER_ID_RE, TTS_PROVIDER_IDS, YANDEX_FOLDER_RE, type TtsProviderId } from '../shared/voice-providers.js';
import { createSentenceStream, isMeaningful, isStopWord } from '../shared/voice-text.js';
import { UserFacingError } from './ipc-guard.js';
import type { SettingsStore } from './settings-store.js';
import type { SpeechRecognizerAdapter } from './voice-adapter.js';
import type { VoiceGuard } from './voice-guard.js';
import type { SttService } from './voice-stt.js';
import type { CheckResult } from './voice-gemini.js';
import type { Exchange, TimingLog } from './voice-timing.js';
import type { SpeakOptions, TtsService } from './voice-tts.js';

const KEY = 'voice_settings';
const COUNT_KEY = 'voice_tts_today';
const LEGACY_QUIET_KEY = 'voice_quiet_private_tts';
const MIGRATION_KEY = 'voice_speak_off_v7';
const MAX_QUEUE = 2;
/** If the agent has not answered by then, "Секунду." is said (a short, cached reaction). */
const THINKING_REACTION_MS = 4000;

const D = DEFAULT_VOICE_SETTINGS;
/** A voice / model per service; a damaged entry is the default of that service. */
const choices = (defaults: Record<string, string>, allowEmpty: boolean) =>
  z.object(Object.fromEntries(OWN_KEY_PROVIDER_IDS.map((p) => [p, (allowEmpty ? z.union([z.literal(''), z.string().regex(PROVIDER_ID_RE)]) : z.string().regex(PROVIDER_ID_RE)).catch(defaults[p]!)]))).catch(defaults);

const storedSchema = z.object({
  speakAnswers: z.boolean().catch(D.speakAnswers),
  ttsProvider: z.enum(TTS_PROVIDER_IDS).catch(D.ttsProvider),
  ttsVoice: choices(D.ttsVoice, false),
  ttsModel: choices(D.ttsModel, true),
  yandexAuth: z.enum(['apikey', 'iam']).catch(D.yandexAuth),
  yandexFolder: z.string().regex(YANDEX_FOLDER_RE).catch(D.yandexFolder),
  consent: z.enum(['unknown', 'granted', 'declined']).catch('unknown'),
  alwaysListen: z.boolean().catch(DEFAULT_VOICE_SETTINGS.alwaysListen),
  cloudStt: z.boolean().catch(DEFAULT_VOICE_SETTINGS.cloudStt),
  cloudTts: z.boolean().catch(DEFAULT_VOICE_SETTINGS.cloudTts),
  headphones: z.boolean().catch(DEFAULT_VOICE_SETTINGS.headphones),
  quietPrivateTts: z.boolean().catch(DEFAULT_VOICE_SETTINGS.quietPrivateTts),
  sensitivity: z.number().int().min(1).max(5).catch(DEFAULT_VOICE_SETTINGS.sensitivity),
  voice: z.enum(GEMINI_VOICES).catch(DEFAULT_VOICE_SETTINGS.voice as (typeof GEMINI_VOICES)[number]),
  style: z.string().max(MAX_STYLE_CHARS).catch(DEFAULT_VOICE_SETTINGS.style),
  tempo: z.number().min(0.7).max(1.5).catch(DEFAULT_VOICE_SETTINGS.tempo),
  responseSpeed: z.enum(['fast', 'reliable']).catch(DEFAULT_VOICE_SETTINGS.responseSpeed),
  shortAnswers: z.boolean().catch(DEFAULT_VOICE_SETTINGS.shortAnswers),
  confirmSound: z.enum(['off', 'quiet', 'normal']).catch(DEFAULT_VOICE_SETTINGS.confirmSound),
  fallbackMode: z.enum(['retry', 'windows', 'silent']).catch(DEFAULT_VOICE_SETTINGS.fallbackMode),
  awayPolicy: z.enum(['finish', 'cut']).catch(DEFAULT_VOICE_SETTINGS.awayPolicy),
});

export interface VoiceServiceDeps {
  settings: Pick<SettingsStore, 'getRaw' | 'setRaw' | 'getPrivate'>;
  actionLog: { append(entry: ActionEntry): void };
  isStopped: () => boolean;
  stt: Pick<SttService, 'transcribe'>;
  local: SpeechRecognizerAdapter;
  tts: Pick<TtsService, 'begin' | 'speak' | 'stop' | 'active' | 'prewarm' | 'check'> & Partial<Pick<TtsService, 'debugReport' | 'debugSave'>>;
  timing: TimingLog;
  guard: VoiceGuard;
  hasGroqKey: () => boolean;
  hasGeminiKey: () => boolean;
  /** A key of a voice service with its own key is set (the value never leaves main). */
  hasTtsKey?: (provider: Exclude<TtsProviderId, 'gemini'>) => boolean;
  /** The recognised command goes on as an ordinary message of the owner (the chat applies the private mode, the approvals and the kill switch). */
  onCommand: (cmd: { text: string; private: boolean }) => Promise<void>;
  onStateChange?: (state: VoiceState) => void;
  /** Told on every state read: whether the microphone may be open (the permission handler of the session follows it). */
  onListening?: (listening: boolean) => void;
  /** The short tone: a recording was taken as a command (only when the owner chose a level other than off). */
  onAccepted?: (level: 'quiet' | 'normal') => void;
  /** Everything the window plays must stop now. */
  onStopSpeech?: () => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => { cancel(): void };
}

const realTimer = (fn: () => void, ms: number) => {
  const t = setTimeout(fn, ms);
  t.unref?.();
  return { cancel: () => clearTimeout(t) };
};

/**
 * Voice, on after the consent. The window listens to the microphone and cuts utterances by loudness; main recognises each one
 * (cloud Groq, or local when private / off / failing) and sends the text as the owner's message. Answers to voice commands are spoken.
 * The private mode is read from the settings at the moment of the command (unreadable = private): audio and text of private requests
 * never go to the cloud. "Остановить всё" mutes the microphone until the owner presses "Продолжить слушать".
 */
export function createVoiceService(deps: VoiceServiceDeps) {
  const now = deps.now ?? (() => Date.now());
  const setTimer = deps.setTimer ?? realTimer;
  let consent: VoiceConsent = 'unknown';
  let cfg: VoiceSettings = { ...DEFAULT_VOICE_SETTINGS };
  let loaded = false;
  let muted = false;
  let playing = false;
  let busy = false;
  let lastNotice: string | null = null;
  let turnPending = false;
  let chatVisible = true;
  let migrationPending = false;
  let hintShown = false;
  let hintPending = false;
  /** The voice request being answered: its privacy, the speaking session (started with the first complete sentence) and the timings. */
  let turn: { private: boolean; session?: ReturnType<TtsService['begin']>; stream: ReturnType<typeof createSentenceStream>; cancelled: boolean; exchange: Exchange | undefined; streamed: boolean } | undefined;
  let exchange: Exchange | undefined;
  let warmed = false;
  /** Why the cloud voice is not in use right now (the Windows voice speaks instead); null when all is well. Set by a real failure only. */
  let ttsProblem: string | null = null;
  let reaction: { cancel(): void } | undefined;
  let abort: AbortController | undefined;
  let queue: Array<{ pcm: Uint8Array; probe: boolean }> = [];
  let pauseTimer: { cancel(): void } | undefined;
  /** Answers of today: spoken by the cloud voice / by a fallback. Numbers only, kept in the settings. */
  let today: { day: string; cloud: number; fallback: number } = { day: '', cloud: 0, fallback: 0 };
  const dayOf = () => new Date(now()).toISOString().slice(0, 10);
  const counts = () => (today.day === dayOf() ? { cloud: today.cloud, fallback: today.fallback } : { cloud: 0, fallback: 0 });

  async function load(): Promise<void> {
    if (loaded) return;
    loaded = true;
    try {
      const c = JSON.parse((await deps.settings.getRaw(COUNT_KEY)) ?? 'null') as { day?: unknown; cloud?: unknown; fallback?: unknown } | null;
      if (c && typeof c.day === 'string' && Number.isInteger(c.cloud) && Number.isInteger(c.fallback)) today = { day: c.day, cloud: c.cloud as number, fallback: c.fallback as number };
    } catch {
      // a damaged counter starts again from zero
    }
    try {
      const raw = await deps.settings.getRaw(KEY);
      const migration = await deps.settings.getRaw(MIGRATION_KEY);
      if (raw !== undefined) {
        const v = storedSchema.parse(JSON.parse(raw));
        const { consent: c, ...rest } = v;
        consent = c;
        cfg = rest as VoiceSettings;
        if (migration === undefined) {
          cfg = { ...cfg, speakAnswers: false, cloudTts: false };
          migrationPending = true;
          await deps.settings.setRaw(MIGRATION_KEY, 'pending');
          await save();
        } else migrationPending = migration === 'pending';
        return;
      }
      if (migration === undefined) await deps.settings.setRaw(MIGRATION_KEY, 'done');
      else migrationPending = migration === 'pending';
      const legacy = await deps.settings.getRaw(LEGACY_QUIET_KEY);
      if (legacy !== undefined) cfg = { ...cfg, quietPrivateTts: legacy === 'true' };
    } catch {
      // damaged or unreadable: the safe defaults, and no consent (nothing listens)
      consent = 'unknown';
      cfg = { ...DEFAULT_VOICE_SETTINGS };
    }
  }

  async function save(): Promise<void> {
    try {
      await deps.settings.setRaw(KEY, JSON.stringify({ consent, ...cfg }));
    } catch {
      // the choice works for this session even if it could not be saved
    }
  }

  const speaking = () => deps.tts.active || playing;
  const stopped = () => deps.isStopped();

  async function snapshot(): Promise<VoiceState> {
    await load();
    let localReady = false;
    try {
      localReady = await deps.local.isAvailable();
    } catch {
      localReady = false;
    }
    const groqKey = deps.hasGroqKey();
    const geminiKey = deps.hasGeminiKey();
    const ttsKeys: Record<TtsProviderId, boolean> = { gemini: geminiKey, openai: deps.hasTtsKey?.('openai') ?? false, elevenlabs: deps.hasTtsKey?.('elevenlabs') ?? false, yandex: deps.hasTtsKey?.('yandex') ?? false };
    const sttOk = (cfg.cloudStt && groqKey) || localReady;
    const enabled = consent === 'granted' && cfg.alwaysListen;
    const pausedUntil = deps.guard.pausedUntil();
    const awayPaused = enabled && !chatVisible;
    const listening = enabled && !muted && !stopped() && sttOk && chatVisible;
    let notice: string | null = null;
    if (enabled && muted && !stopped()) notice = 'Микрофон выключен. Нажмите «Продолжить слушать»';
    else if (enabled && stopped()) notice = 'Остановлено: микрофон выключен';
    else if (awayPaused) notice = 'Микрофон на паузе: откройте вкладку «Чат»';
    else if (enabled && !sttOk) notice = cfg.cloudStt ? 'Нет ключа Groq и не установлена локальная модель: речь распознать нечем. Задайте ключ в «Подключениях» или запустите scripts\\setup-voice.ps1' : 'Облако выключено, а локальная модель не установлена (scripts\\setup-voice.ps1)';
    else if (pausedUntil !== null) notice = deps.guard.pauseReason() === 'rate' ? 'Пауза: слишком много запросов за минуту, чтобы не сжечь лимиты' : 'Пауза: несколько записей подряд без осмысленного текста (шум?). Проверьте «Чувствительность»';
    else notice = lastNotice;
    let phase: VoicePhase = 'waiting';
    if (speaking()) phase = 'speaking';
    else if (turnPending) phase = 'thinking';
    else if (busy) phase = 'recognizing';
    deps.onListening?.(listening);
    return { ...cfg, consent, listening, muted, phase, localReady, groqKey, geminiKey, ttsKeys, pausedUntil, notice, ttsFallback: cfg.cloudTts ? ttsProblem : null, ttsToday: counts(), awayPaused, migrationNotice: migrationPending ? SPEAK_OFF_MIGRATION_NOTICE : null, speakHint: hintPending };
  }

  const notify = async () => {
    try {
      deps.onStateChange?.(await snapshot());
    } catch {
      // the window is gone
    }
  };
  const log = (tool: string, args: Record<string, unknown>, result: string, decision: ActionEntry['decision'] = 'auto') => deps.actionLog.append({ tool, args, decision, result });

  function maybePrewarm(): void {
    if (warmed || consent !== 'granted' || !cfg.cloudTts || !cfg.speakAnswers || stopped()) return;
    warmed = true;
    void deps.tts
      .prewarm(providerOptions())
      .then((reason) => {
        if (reason !== undefined) setTtsProblem(reason);
      })
      .catch(() => undefined);
  }

  /** One answer that wanted the cloud voice: counted as cloud, or as a fallback (Windows voice or silence). */
  async function countAnswer(cloud: boolean): Promise<void> {
    const c = counts();
    today = { day: dayOf(), cloud: c.cloud + (cloud ? 1 : 0), fallback: c.fallback + (cloud ? 0 : 1) };
    try {
      await deps.settings.setRaw(COUNT_KEY, JSON.stringify(today));
    } catch {
      // the number is only informative
    }
  }

  function setTtsProblem(reason: string | null): void {
    if (ttsProblem === reason) return;
    ttsProblem = reason;
    void notify();
  }

  function dropTurn(): void {
    if (turn) {
      turn.cancelled = true;
      turn.session?.abort();
    }
    turn = undefined;
    exchange = undefined;
  }

  function stopSpeech(): void {
    if (turn) {
      turn.cancelled = true; // what the model still writes is not spoken
      turn.session?.abort();
    }
    deps.tts.stop();
    playing = false;
    deps.onStopSpeech?.();
  }

  function schedulePauseRefresh(): void {
    const until = deps.guard.pausedUntil();
    pauseTimer?.cancel();
    if (until !== null) pauseTimer = setTimer(() => void notify(), Math.max(0, until - now()) + 50);
  }

  async function process(pcm: Uint8Array, probe: boolean): Promise<void> {
    busy = true;
    const controller = new AbortController();
    abort = controller;
    const ex = deps.timing.start(END_SILENCE_MS[cfg.responseSpeed]);
    ex.mark('utterance');
    void notify();
    try {
      const isPrivate = await deps.settings.getPrivate(); // before the audio goes anywhere: private means local only
      const verdict = deps.guard.admit();
      if (!verdict.ok) {
        schedulePauseRefresh();
        return;
      }
      const result = await deps.stt.transcribe(pcm, { allowCloud: cfg.cloudStt && !isPrivate && !stopped(), signal: controller.signal });
      ex.mark('sttDone');
      ex.engines(result.engine, undefined);
      log('voice:stt', { engine: result.engine, private: isPrivate, probe }, 'recognized');
      lastNotice = result.cloudProblem;
      if (controller.signal.aborted || muted || stopped()) return;
      const text = result.text;
      const meaningful = isMeaningful(text);
      deps.guard.report(meaningful);
      schedulePauseRefresh();
      if (probe) {
        if (isStopWord(text)) stopSpeech();
        return;
      }
      if (!meaningful) return;
      if (isStopWord(text)) {
        if (speaking()) stopSpeech();
        return;
      }
      if (speaking()) stopSpeech(); // the owner talks over Magnus (headphones mode)
      const stillPrivate = await deps.settings.getPrivate();
      if (controller.signal.aborted || muted || stopped()) return;
      const command = text.trim();
      log('voice:heard', stillPrivate ? { private: true } : { private: false, length: command.length }, 'received');
      if (cfg.confirmSound !== 'off') deps.onAccepted?.(cfg.confirmSound);
      dropTurn();
      turnPending = true;
      exchange = ex;
      turn = { private: stillPrivate, stream: createSentenceStream(), cancelled: false, exchange: ex, streamed: false };
      reaction?.cancel();
      reaction = setTimer(() => {
        if (turnPending && !stopped() && turn && !turn.session && !turn.cancelled) void sayReaction(stillPrivate);
      }, THINKING_REACTION_MS);
      try {
        ex.mark('sent');
        await deps.onCommand({ text: command, private: stillPrivate });
      } catch {
        turnPending = false;
        dropTurn();
        reaction?.cancel();
        log('voice:error', { stage: 'send' }, 'refused');
      }
    } catch (e) {
      if (!controller.signal.aborted) {
        lastNotice = e instanceof UserFacingError ? e.message : 'Не удалось распознать речь';
        log('voice:error', { stage: 'recognize' }, 'failed');
      }
    } finally {
      busy = false;
      if (abort === controller) abort = undefined;
      void notify();
      const next = queue.shift();
      if (next && !muted && !stopped()) void process(next.pcm, next.probe);
    }
  }

  function feedSentence(t: NonNullable<typeof turn>, sentence: string): void {
    const ex = t.exchange;
    ex?.mark('sentence');
    t.session ??= deps.tts.begin(speakOptions(!t.private), {
      onRequest: () => ex?.mark('ttsRequest'),
      onFallback: (reason, info) => {
        if (reason === undefined) return;
        // the owner must see that the voice changed in the middle of the answer, or that nothing is spoken
        const prefix = info?.silent ? 'Озвучка выключена из-за сбоя (режим «Молчать»). ' : info?.midway ? 'Облако отказало на середине ответа, остаток читает голос Windows. ' : '';
        setTtsProblem(`${prefix}${reason}`);
      },
      onFirstSound: (engine) => {
        if (engine !== 'windows') setTtsProblem(null);
        ex?.mark('ttsChunk');
        ex?.engines(undefined, engine);
        if (playing && exchange === ex) {
          // a short reaction is still playing: the answer follows it at once
          ex?.mark('sound');
          ex?.finish();
          exchange = undefined;
        }
      },
    });
    t.session.push(sentence);
  }

  /** The choices of the owner for speaking: the service, its voice and model (read at the moment of use). */
  function providerOptions(): Omit<SpeakOptions, 'allowCloud'> {
    const p = cfg.ttsProvider;
    return {
      voice: cfg.voice,
      style: cfg.style,
      tempo: cfg.tempo,
      provider: p,
      ...(p !== 'gemini' ? { providerVoice: cfg.ttsVoice[p], providerModel: cfg.ttsModel[p] } : {}),
      yandexAuth: cfg.yandexAuth,
      yandexFolder: cfg.yandexFolder,
      fallback: cfg.fallbackMode,
    };
  }

  function speakOptions(allowCloud: boolean): SpeakOptions {
    return { allowCloud: allowCloud && cfg.cloudTts, ...providerOptions() };
  }

  async function sayReaction(isPrivate: boolean): Promise<void> {
    if (!cfg.speakAnswers || (isPrivate && cfg.quietPrivateTts)) return;
    try {
      await deps.tts.speak('Секунду.', speakOptions(!isPrivate));
    } catch {
      // a reaction is not worth an error
    }
  }

  return {
    /** A fixed phrase of the app about something the owner has to do (the window of Windows). Only with the speech on; never a text of a model. */
    async sayNotice(text: string): Promise<void> {
      if (!cfg.speakAnswers || stopped()) return;
      try {
        await deps.tts.speak(text, speakOptions(false));
      } catch {
        // the banner and the notification are there anyway
      }
    },
    async getState(): Promise<VoiceState> {
      const state = await snapshot();
      maybePrewarm();
      return state;
    },

    /** Answers to voice requests are asked to be short (the chat adds a short instruction to the request of the model). */
    wantsShortAnswers: (): boolean => cfg.shortAnswers,

    getTiming: () => deps.timing.summary(),

    /** Tell the window the state again (a key was set or removed). */
    refresh: notify,

    /** The debug panel: numbers about the edges of the last answer (no text, no keys). */
    async ttsDebugReport() {
      await load();
      return deps.tts.debugReport?.() ?? { available: false };
    },

    /** The debug button: the last answer as a WAV in the temp folder. */
    async ttsDebugSave() {
      await load();
      return deps.tts.debugSave?.() ?? { ok: false, message: 'Отладка недоступна.' };
    },

    /** The check button: one short test request to every route of the Gemini voice (the same path as in work). */
    async checkTts(): Promise<CheckResult> {
      await load();
      if (stopped()) throw new UserFacingError('Всё остановлено: сначала снимите «Остановлено»');
      const result = await deps.tts.check(providerOptions());
      log('voice:tts_check', { ok: result.ok, routes: result.rows.length, working: result.working }, result.ok ? 'works' : 'failed');
      setTtsProblem(result.ok ? null : result.summary);
      return result;
    },

    async setConsent(value: boolean): Promise<VoiceState> {
      await load();
      if (typeof value !== 'boolean') throw new UserFacingError('Некорректное значение');
      consent = value ? 'granted' : 'declined';
      if (value) cfg = { ...cfg, alwaysListen: true, cloudStt: true };
      else abort?.abort();
      if (value) warmed = false;
      log('setting:voice_consent', { value }, 'changed');
      await save();
      maybePrewarm();
      await notify();
      return snapshot();
    },

    async setSettings(patch: VoiceSettingsPatch): Promise<VoiceState> {
      await load();
      const { ttsVoice, ttsModel, ...flat } = patch;
      cfg = { ...cfg, ...flat, ttsVoice: { ...cfg.ttsVoice, ...ttsVoice }, ttsModel: { ...cfg.ttsModel, ...ttsModel } };
      if (patch.alwaysListen === false || patch.cloudStt === false) abort?.abort();
      if (patch.speakAnswers === false) {
        stopSpeech(); // the sound is cut at once and what the model still writes is not spoken
      }
      const voiceChoice = patch.ttsProvider !== undefined || ttsVoice !== undefined || ttsModel !== undefined || patch.yandexAuth !== undefined || patch.yandexFolder !== undefined;
      if (patch.voice !== undefined || patch.style !== undefined || patch.tempo !== undefined || patch.cloudTts === true || patch.speakAnswers === true || voiceChoice) warmed = false;
      for (const [k, v] of Object.entries(patch)) log(`setting:voice_${k}`, k === 'style' || k === 'yandexFolder' ? { length: String(v).length } : k === 'ttsVoice' || k === 'ttsModel' ? { providers: Object.keys(v as object) } : { value: v }, 'changed');
      await save();
      maybePrewarm();
      await notify();
      return snapshot();
    },

    /**
     * The window tells whether the "Чат" tab is shown and the window is visible. Away: the microphone waits (nothing is recorded or recognised, an unfinished
     * recording is dropped); back: listening resumes by itself, unless the owner muted or "Остановить всё" did. The speaking answer follows `awayPolicy`.
     */
    async setPresence(visible: boolean): Promise<VoiceState> {
      await load();
      if (chatVisible !== visible) {
        chatVisible = visible;
        if (!visible) {
          abort?.abort();
          queue = [];
          if (cfg.awayPolicy === 'cut') stopSpeech();
        } else deps.guard.clear();
      }
      await notify();
      return snapshot();
    },

    async ackMigration(): Promise<VoiceState> {
      await load();
      if (migrationPending) {
        migrationPending = false;
        try {
          await deps.settings.setRaw(MIGRATION_KEY, 'done');
        } catch {
          // the notice shows again next start at worst
        }
      }
      return snapshot();
    },

    async ackSpeakHint(): Promise<VoiceState> {
      hintPending = false;
      await notify();
      return snapshot();
    },

    /** The owner's mute (hotkey, button). Un-muting is refused while everything is stopped. */
    async setMuted(value: boolean): Promise<VoiceState> {
      await load();
      if (!value && stopped()) throw new UserFacingError('Всё остановлено: сначала снимите «Остановлено»');
      if (muted !== value) {
        muted = value;
        if (value) {
          abort?.abort();
          queue = [];
        } else deps.guard.clear();
        log('setting:voice_muted', { value }, 'changed');
      }
      await notify();
      return snapshot();
    },

    async toggleMute(): Promise<VoiceState> {
      return this.setMuted(!muted);
    },

    /** One utterance from the window. Ignored unless the microphone is on and nothing is stopped; one recognition at a time, a short queue. */
    async handleUtterance(pcm: Uint8Array, probe = false): Promise<void> {
      await load();
      if (consent !== 'granted' || !cfg.alwaysListen || muted || stopped() || !chatVisible || !validPcm(pcm)) return;
      const talking = speaking();
      if (probe && !talking) return; // a probe is only taken while Magnus speaks
      if (talking && !probe && !cfg.headphones) return; // the microphone is deaf to everything but "стоп" while Magnus speaks
      if (deps.guard.pausedUntil() !== null) return;
      if (busy) {
        if (queue.length < MAX_QUEUE) queue.push({ pcm, probe });
        return;
      }
      await process(pcm, probe);
    },

    /** The window tells whether it is playing sound (the microphone must not hear Magnus). */
    async setPlayback(value: boolean): Promise<void> {
      if (playing === value) return;
      playing = value;
      if (value && exchange?.has('ttsChunk')) {
        exchange.mark('sound'); // the first sound of the answer began
        exchange.finish();
        exchange = undefined;
      }
      await notify();
    },

    stopSpeech(): void {
      stopSpeech();
      void notify();
    },

    /** A piece of the answer while the model writes it: every complete sentence is spoken at once (not at the end). */
    onDelta(text: string): void {
      const t = turn;
      if (!turnPending || !t || t.cancelled || stopped() || !cfg.speakAnswers) return;
      t.exchange?.mark('firstToken');
      t.streamed = true;
      if (t.private && cfg.quietPrivateTts) return;
      for (const sentence of t.stream.push(text)) feedSentence(t, sentence);
    },

    /** The final answer of the agent. Spoken only if it answers a voice command. */
    async onAnswer(a: { text: string; private: boolean; ok: boolean }): Promise<void> {
      await load();
      if (!turnPending) return;
      turnPending = false;
      reaction?.cancel();
      void notify();
      const t = turn;
      turn = undefined;
      if (!t || t.cancelled) return;
      if (!a.ok || stopped()) {
        t.session?.abort();
        exchange = undefined;
        return;
      }
      const isPrivate = t.private || a.private;
      if (!cfg.speakAnswers && !hintShown) {
        hintShown = true;
        hintPending = true;
        void notify();
      }
      if (!cfg.speakAnswers || (isPrivate && cfg.quietPrivateTts)) return;
      try {
        if (!t.streamed) t.exchange?.mark('firstToken');
        const rest = t.streamed ? t.stream.flush() : [...t.stream.push(a.text), ...t.stream.flush()];
        for (const sentence of rest) feedSentence(t, sentence);
        if (!t.session) return;
        const r = await t.session.end();
        // which engine spoke, never what was said
        log('voice:tts', { engine: r.engine, private: isPrivate, sentences: r.sentences, cloud: r.cloudSentences, windows: r.windowsSentences, mixed: r.mixed }, 'spoken');
        if (r.sentences > 0 && !isPrivate && cfg.cloudTts) await countAnswer(r.engine !== 'windows' && r.engine !== 'silent' && !r.mixed);
      } catch {
        log('voice:error', { stage: 'speak' }, 'failed');
      }
      void notify();
    },

    /** "Остановить всё": sound and recognition stop at once, the microphone stays off until "Продолжить слушать". */
    async onKillStopped(): Promise<void> {
      abort?.abort();
      queue = [];
      turnPending = false;
      reaction?.cancel();
      stopSpeech();
      dropTurn();
      muted = true;
      await notify();
    },
  };
}

export type VoiceService = ReturnType<typeof createVoiceService>;
