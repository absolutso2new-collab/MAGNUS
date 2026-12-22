/**
 * The voice services the owner can pick for speaking answers. Plain data (no Node, no network): the window shows it, main uses it.
 * Every address is fixed here; nothing in the app takes an address typed by the owner.
 * Names, addresses, formats and the lists of voices come from the official documentation read on 2026-10-29 (see docs/VOICE-PROVIDERS.md).
 * What could not be confirmed is marked `verified: false` and shown as "не проверено": the check button tells the truth.
 */

export const TTS_PROVIDER_IDS = ['gemini', 'openai', 'elevenlabs', 'yandex'] as const;
export type TtsProviderId = (typeof TTS_PROVIDER_IDS)[number];
/** The providers whose keys live in the voice key store (the Gemini key is the one of "Модели и ключи"). */
export const OWN_KEY_PROVIDER_IDS = ['openai', 'elevenlabs', 'yandex'] as const;
export type OwnKeyProviderId = (typeof OWN_KEY_PROVIDER_IDS)[number];

export interface ProviderChoice {
  id: string;
  label: string;
  /** Confirmed in the official documentation. */
  verified: boolean;
}

export interface TtsProviderInfo {
  id: TtsProviderId;
  label: string;
  /** The one host the key may go to (https). */
  host: string;
  /** Name of the secret in the environment and in the keyring (service "magnus"). */
  keyName: string;
  keyLabel: string;
  /** Where to get the key, in plain words (the name of the service, no addresses). */
  keyHelp: string;
  models: readonly ProviderChoice[];
  defaultModel: string;
  voices: readonly ProviderChoice[];
  defaultVoice: string;
  /** The owner may type an identifier of a voice by hand. */
  customVoice: boolean;
  /** Whether the audio format and the request format are confirmed by the official documentation. */
  formatVerified: boolean;
  /** One short line about the audio format, for the window. */
  formatNote: string;
  /** Plain words about the price: what is known. */
  priceNote: string;
}

const GEMINI_VOICE_IDS = ['Charon', 'Orus', 'Algieba', 'Schedar', 'Alnilam', 'Iapetus'] as const;

export const TTS_PROVIDERS: Readonly<Record<TtsProviderId, TtsProviderInfo>> = {
  gemini: {
    id: 'gemini',
    label: 'Gemini',
    host: 'generativelanguage.googleapis.com',
    keyName: 'GEMINI_API_KEY',
    keyLabel: 'Ключ Gemini',
    keyHelp: 'Тот же ключ Gemini, что в «Модели и ключи» (Google AI Studio).',
    models: [],
    defaultModel: '',
    voices: GEMINI_VOICE_IDS.map((v) => ({ id: v, label: v, verified: true })),
    defaultVoice: 'Charon',
    customVoice: false,
    formatVerified: true,
    formatNote: 'Звук приходит готовым (PCM 24 кГц); модели перебираются по цепочке сами.',
    priceNote: 'У части моделей есть бесплатный уровень с лимитами; цены смотрите в тарифе Google.',
  },
  openai: {
    id: 'openai',
    label: 'OpenAI',
    host: 'api.openai.com',
    keyName: 'MAGNUS_VOICE_OPENAI_KEY',
    keyLabel: 'Ключ OpenAI',
    keyHelp: 'Личный ключ API на платформе OpenAI (не подписка ChatGPT).',
    models: [
      { id: 'gpt-4o-mini-tts', label: 'gpt-4o-mini-tts (понимает стиль речи)', verified: true },
      { id: 'tts-1', label: 'tts-1 (быстрее, проще)', verified: true },
      { id: 'tts-1-hd', label: 'tts-1-hd (качественнее)', verified: true },
    ],
    defaultModel: 'gpt-4o-mini-tts',
    voices: ['alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer', 'verse', 'marin', 'cedar'].map((v) => ({ id: v, label: v, verified: true })),
    defaultVoice: 'onyx',
    customVoice: false,
    formatVerified: true,
    formatNote: 'Звук без сжатия (PCM 24 кГц, 16 бит). Эти три модели OpenAI объявил устаревшими: отключение 6 января 2027.',
    priceNote: 'Платно по тарифу OpenAI (цена на странице документации не указана).',
  },
  elevenlabs: {
    id: 'elevenlabs',
    label: 'ElevenLabs',
    host: 'api.elevenlabs.io',
    keyName: 'MAGNUS_VOICE_ELEVENLABS_KEY',
    keyLabel: 'Ключ ElevenLabs',
    keyHelp: 'Ключ API в личном кабинете ElevenLabs. Голос выбирается там же: скопируйте его идентификатор (voice_id).',
    models: [
      { id: '', label: 'по умолчанию у сервиса', verified: true },
      { id: 'eleven_multilingual_v2', label: 'eleven_multilingual_v2 (не проверено)', verified: false },
      { id: 'eleven_flash_v2_5', label: 'eleven_flash_v2_5 (не проверено)', verified: false },
    ],
    defaultModel: '',
    voices: [],
    defaultVoice: '',
    customVoice: true,
    formatVerified: false,
    formatNote: 'Формат не подтверждён документацией, проверьте кнопкой. Запрашивается PCM 24 кГц.',
    priceNote: 'Платно по тарифу ElevenLabs; у сервиса есть региональные ограничения доступа.',
  },
  yandex: {
    id: 'yandex',
    label: 'Yandex SpeechKit',
    host: 'tts.api.cloud.yandex.net',
    keyName: 'MAGNUS_VOICE_YANDEX_KEY',
    keyLabel: 'Ключ Yandex SpeechKit',
    keyHelp: 'Лучше API-ключ сервисного аккаунта Yandex Cloud с ролью ai.speechkit-tts.user. Запасной вариант: IAM-токен, но он живёт около 12 часов.',
    models: [],
    defaultModel: '',
    voices: ['filipp', 'ermil', 'zahar', 'madi_ru', 'jane', 'omazh', 'marina'].map((v) => ({ id: v, label: v, verified: true })),
    defaultVoice: 'filipp',
    customVoice: true,
    formatVerified: true,
    formatNote: 'Звук без сжатия (PCM 48 кГц, 16 бит, моно). Русский язык.',
    priceNote: 'Платно по тарифу Yandex Cloud (цена на прочитанных страницах не указана).',
  },
};

export const isTtsProviderId = (v: unknown): v is TtsProviderId => typeof v === 'string' && (TTS_PROVIDER_IDS as readonly string[]).includes(v);

/** Every host a voice key may go to: the list for the host guard and for the audit. */
export const VOICE_HOSTS: readonly string[] = TTS_PROVIDER_IDS.map((id) => TTS_PROVIDERS[id].host);

/** A voice or model identifier typed by hand: letters, digits and `_ . : -` only, so it can never change the address of a request. */
export const PROVIDER_ID_RE = /^[A-Za-z0-9_.:-]{1,80}$/;
export const YANDEX_FOLDER_RE = /^[A-Za-z0-9_-]{0,50}$/;
