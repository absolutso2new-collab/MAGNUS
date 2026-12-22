import { z } from 'zod';
import { validPcm } from './voice-pcm.js';
import type { EdgeAnalysis } from './voice-audio.js';
import { OWN_KEY_PROVIDER_IDS, PROVIDER_ID_RE, TTS_PROVIDER_IDS, TTS_PROVIDERS, YANDEX_FOLDER_RE, type OwnKeyProviderId, type TtsProviderId } from './voice-providers.js';

/** What the indicator shows. "hearing" is decided in the window (a recording is in progress); the rest comes from main. */
export type VoicePhase = 'waiting' | 'hearing' | 'recognizing' | 'thinking' | 'speaking';

export type VoiceConsent = 'unknown' | 'granted' | 'declined';

export const GEMINI_VOICES = ['Charon', 'Orus', 'Algieba', 'Schedar', 'Alnilam', 'Iapetus'] as const;
export const DEFAULT_VOICE = 'Charon';
export const DEFAULT_STYLE = 'Спокойный, вежливый, уверенный, чуть ироничный голос ИИ-ассистента, говорит по-русски, чётко';
export const MAX_STYLE_CHARS = 200;

/** What the owner can change. Everything is on after the consent. */
export interface VoiceSettings {
  /** The microphone is always open and listens (after the consent). */
  alwaysListen: boolean;
  /** Speech recognition in the cloud (Groq). Off: local only. */
  cloudStt: boolean;
  /** Speaking in the cloud (Gemini). Off: the voice of Windows. */
  cloudTts: boolean;
  /** Headphones: the owner may interrupt Magnus by voice (no echo problem). */
  headphones: boolean;
  /** Answers are spoken at all. Off: text only, no sound of any kind (the Windows voice too). */
  speakAnswers: boolean;
  /** The cloud voice service that speaks (Gemini by default). Fallback: the voice of Windows. */
  ttsProvider: TtsProviderId;
  /** The voice and the model chosen for each service that has its own key (Gemini keeps `voice` above). */
  ttsVoice: Record<OwnKeyProviderId, string>;
  ttsModel: Record<OwnKeyProviderId, string>;
  /** Yandex: the kind of the key ("Api-Key" of a service account, or an IAM token) and the folder id (only for an IAM token of a user account). */
  yandexAuth: 'apikey' | 'iam';
  yandexFolder: string;
  /** Do not read aloud answers to private requests. */
  quietPrivateTts: boolean;
  /** 1 (needs loud speech) .. 5 (very sensitive). */
  sensitivity: number;
  voice: string;
  style: string;
  /** Speed of speech, 0.7 .. 1.5: said to Gemini in the style, and the rate of the Windows voice. */
  tempo: number;
  /** How long a pause ends a phrase: 'fast' 450 ms, 'reliable' 700 ms. */
  responseSpeed: 'fast' | 'reliable';
  /** Answers to voice requests are asked to be short (one or two phrases). */
  shortAnswers: boolean;
  /** The short tone when a command is taken: off (default), quiet or normal. Nothing else plays it. */
  confirmSound: ConfirmSound;
  /** When the cloud voice cannot speak: try the sentence once more and then use Windows (default), use Windows at once, or stay silent. */
  fallbackMode: FallbackModeSetting;
  /** What a spoken answer does when the owner leaves the "Чат" tab: 'finish' speaks the current answer to the end (default), 'cut' stops it. */
  awayPolicy: AwayPolicy;
}

export type AwayPolicy = 'finish' | 'cut';
export const AWAY_POLICIES: readonly AwayPolicy[] = ['finish', 'cut'];

export type ConfirmSound = 'off' | 'quiet' | 'normal';
export const CONFIRM_SOUNDS: readonly ConfirmSound[] = ['off', 'quiet', 'normal'];
export type FallbackModeSetting = 'retry' | 'windows' | 'silent';
export const FALLBACK_MODES: readonly FallbackModeSetting[] = ['retry', 'windows', 'silent'];
/** Volume of the confirmation tone (gain) per level. */
export const CONFIRM_GAIN: Readonly<Record<Exclude<ConfirmSound, 'off'>, number>> = { quiet: 0.03, normal: 0.08 };

/** A change of the settings: the voice and model maps may name only some services. */
export type VoiceSettingsPatch = Omit<Partial<VoiceSettings>, 'ttsVoice' | 'ttsModel'> & { ttsVoice?: Partial<VoiceSettings['ttsVoice']>; ttsModel?: Partial<VoiceSettings['ttsModel']> };

export const DEFAULT_VOICE_SETTINGS: VoiceSettings = {
  alwaysListen: true,
  cloudStt: true,
  cloudTts: false,
  headphones: false,
  quietPrivateTts: true,
  speakAnswers: false,
  awayPolicy: 'finish',
  ttsProvider: 'gemini',
  ttsVoice: { openai: TTS_PROVIDERS.openai.defaultVoice, elevenlabs: '', yandex: TTS_PROVIDERS.yandex.defaultVoice },
  ttsModel: { openai: TTS_PROVIDERS.openai.defaultModel, elevenlabs: '', yandex: '' },
  yandexAuth: 'apikey',
  yandexFolder: '',
  sensitivity: 3,
  voice: DEFAULT_VOICE,
  style: DEFAULT_STYLE,
  tempo: 1.1,
  responseSpeed: 'fast',
  shortAnswers: true,
  confirmSound: 'off',
  fallbackMode: 'retry',
};

export const END_SILENCE_MS: Readonly<Record<'fast' | 'reliable', number>> = { fast: 450, reliable: 700 };

export interface VoiceState extends VoiceSettings {
  consent: VoiceConsent;
  /** The microphone is open right now (consent, always-listen, not muted, nothing stopped). */
  listening: boolean;
  /** The owner switched listening off (hotkey, button) or "Остановить всё" did; stays so until "Продолжить слушать". */
  muted: boolean;
  phase: VoicePhase;
  /** The local recogniser (program and model) is installed. */
  localReady: boolean;
  /** Keys of the two cloud services are there. */
  groqKey: boolean;
  geminiKey: boolean;
  /** Which voice services have a key (the one selected is the one that matters). */
  ttsKeys: Record<TtsProviderId, boolean>;
  /** Recognition is paused (too many empty triggers or too many requests) until this time (ms), with the reason. */
  pausedUntil: number | null;
  /** The cloud voice failed and the voice of Windows speaks instead: why, in words. Null while all is well or when the choice was the owner's. */
  ttsFallback: string | null;
  /** Today's answers: spoken by the cloud voice, and by a fallback (Windows voice or silence). Numbers only. */
  ttsToday: { cloud: number; fallback: number };
  /** A plain-words problem or hint ("нет ключа, распознаю локально"); null when all is well. */
  notice: string | null;
  /** The microphone waits because the window shows another tab or is hidden. */
  awayPaused: boolean;
  /** Shown once after the one-time migration that switched spoken answers off. */
  migrationNotice: string | null;
  /** A voice answer came while speaking is off: the chat may offer a quiet "switch on" hint (once per session). */
  speakHint: boolean;
}

export const SPEAK_OFF_MIGRATION_NOTICE = 'Озвучка выключена по умолчанию, включить: Настройки → Голос';
export const voicePresenceSchema = z.strictObject({ chatVisible: z.boolean() });
export const voiceMigrationAckSchema = z.strictObject({});
export const voiceHintAckSchema = z.strictObject({});

export const voiceGetSchema = z.strictObject({});
export const voiceConsentSetSchema = z.strictObject({ value: z.boolean() });
export const voiceMuteSetSchema = z.strictObject({ value: z.boolean() });
export const voicePlaybackSchema = z.strictObject({ playing: z.boolean() });
export const voiceTtsCheckSchema = z.strictObject({});
export const voiceDebugSchema = z.strictObject({});
export const voiceTimingGetSchema = z.strictObject({});
export const voiceStopSpeechSchema = z.strictObject({});
/** A voice or a model per service: letters, digits and `_ . : -` only (an empty model means "the default of the service"). */
function ttsChoiceSchema(allowEmpty: boolean) {
  const id = allowEmpty ? z.union([z.literal(''), z.string().regex(PROVIDER_ID_RE)]) : z.string().regex(PROVIDER_ID_RE);
  return z.strictObject(Object.fromEntries(OWN_KEY_PROVIDER_IDS.map((p) => [p, id])) as Record<OwnKeyProviderId, typeof id>);
}
export const voiceKeySetSchema = z.strictObject({ provider: z.enum(OWN_KEY_PROVIDER_IDS), value: z.string().max(2000) });
export const voiceKeyRemoveSchema = z.strictObject({ provider: z.enum(OWN_KEY_PROVIDER_IDS) });
export const voiceKeysGetSchema = z.strictObject({});

/** Which of the own keys are set; only "set / not set" and where it comes from. The value never comes back. */
export type VoiceKeysState = Record<OwnKeyProviderId, { set: boolean; source: 'env' | 'keyring' | 'none' }>;

export const voiceSettingsSetSchema = z
  .strictObject({
    alwaysListen: z.boolean(),
    cloudStt: z.boolean(),
    cloudTts: z.boolean(),
    headphones: z.boolean(),
    quietPrivateTts: z.boolean(),
    speakAnswers: z.boolean(),
    ttsProvider: z.enum(TTS_PROVIDER_IDS),
    ttsVoice: ttsChoiceSchema(false).partial(),
    ttsModel: ttsChoiceSchema(true).partial(),
    yandexAuth: z.enum(['apikey', 'iam']),
    yandexFolder: z.string().regex(YANDEX_FOLDER_RE),
    sensitivity: z.number().int().min(1).max(5),
    voice: z.enum(GEMINI_VOICES),
    style: z.string().max(MAX_STYLE_CHARS),
    tempo: z.number().min(0.7).max(1.5),
    responseSpeed: z.enum(['fast', 'reliable']),
    shortAnswers: z.boolean(),
    confirmSound: z.enum(['off', 'quiet', 'normal']),
    fallbackMode: z.enum(['retry', 'windows', 'silent']),
    awayPolicy: z.enum(['finish', 'cut']),
  })
  .partial();
/** One utterance: 16 kHz mono 16-bit PCM bytes, at most 30 s. `probe`: recorded while Magnus speaks; only the word "стоп" is taken from it. */
export const voiceUtteranceSchema = z.strictObject({ pcm: z.custom<Uint8Array>(validPcm, 'invalid audio'), probe: z.boolean().optional() });

/** main -> window: a piece of synthesised speech (16-bit mono PCM), played in order. `id` is the answer it belongs to. */
export interface VoiceAudioChunk {
  id: number;
  rate: number;
  pcm: Uint8Array;
}
/** main -> window: speak this with the voice of Windows (fallback). */
export interface VoiceSayCommand {
  id: number;
  text: string;
  rate: number;
}

/** Timings of one voice exchange, in milliseconds (no audio, no text). A missing stage was not reached. */
export interface VoiceTimingRow {
  vad: number;
  stt?: number;
  model?: number;
  sentence?: number;
  tts?: number;
  play?: number;
  total?: number;
  sttEngine?: string;
  ttsEngine?: string;
}
export type VoiceStage = 'vad' | 'stt' | 'model' | 'sentence' | 'tts' | 'play' | 'total';
export interface VoiceTimingSummary {
  count: number;
  /** Median per stage over the kept exchanges. */
  median: Partial<Record<VoiceStage, number>>;
  /** The last 10, newest last. */
  last: VoiceTimingRow[];
}

/** The numbers of the debug panel: the edges of the last cloud answer. No text, no keys. */
export interface VoiceDebugReport {
  available: boolean;
  played?: EdgeAnalysis;
  rawFirst?: EdgeAnalysis;
  rawLast?: EdgeAnalysis;
  pieces?: number;
  engine?: string;
}

/** The result of the "Проверить озвучку Gemini" button: one row per route (model and API). Words and numbers only. */
export interface VoiceTtsCheck {
  ok: boolean;
  viaProxy: boolean;
  working: string | null;
  summary: string;
  rows: Array<{ route: string; ok: boolean; stage: string; reason: string; ms?: number; audioSec?: number }>;
}
