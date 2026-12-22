import type { VoicePhase, VoiceState } from '../shared/voice.js';

export interface VoicePillInput {
  loaded: boolean;
  state: VoiceState;
  phase: VoicePhase;
  phaseText: string;
  /** "Остановить всё" is in force. */
  appStopped: boolean;
  /** The "Чат" tab is shown and the window is visible (this side's own view; undefined: unknown). */
  present?: boolean;
}

export type VoiceTone = 'ok' | 'busy' | 'off' | 'warn';

export interface VoicePillView {
  /** One or two words. The long reasons never go here: they are in `title`. */
  label: string;
  tone: VoiceTone;
  /** What a click does: open the small menu with the two switches, or (no consent yet) open the voice settings. */
  action: 'menu' | 'settings';
  /** The full text for the tooltip (state, hint of main, hotkeys). */
  title: string;
  canStopSpeech: boolean;
  /** "Продолжить слушать" is offered in the menu: the microphone was muted by the owner (or by "Остановить всё") and nothing is stopped now. */
  canResume: boolean;
  /** Answers are not spoken (the sound switch is off): a small badge. */
  silent: boolean;
  /** The voice of Windows speaks instead of the cloud one: a short badge, the reason in its tooltip. */
  fallback: { label: string; title: string } | null;
}

/** The reason of a fallback in plain words, for the hint under the badge. The technical text stays below it. */
export function explainFallback(reason: string): string {
  const r = reason.toLowerCase();
  if (/бесплатного тарифа/.test(r)) return 'Закончился лимит бесплатного тарифа облачной озвучки. Чтобы не тратить лишние запросы, Магнус не обращается к ней до смены дня или перезапуска. Пока говорит голос Windows.';
  if (/лимит|429/.test(r)) return 'Закончился лимит запросов облачного голоса. Подождите несколько минут: потом облако вернётся само. Пока говорит голос Windows.';
  if (/ключ/.test(r)) return 'Нет ключа облачного голоса или сервис его не принял. Проверьте ключ в разделе «Модели и ключи» (Gemini) или в Настройки → Голос → Озвучка.';
  if (/регион|страны|location/.test(r)) return 'Сервис недоступен из вашей страны. Нужен прокси (раздел «Модели и ключи»). Пока говорит голос Windows.';
  if (/прокси|нет соединения|сеть|нет ответа/.test(r)) return 'Нет сети или прокси не отвечает. Проверьте интернет и прокси; облачный голос вернётся, когда связь появится.';
  if (/середине/.test(r)) return 'Облако отказало на середине ответа, остаток прочитал голос Windows, чтобы ответ не оборвался.';
  return 'Облачный голос вернул ошибку. Говорит голос Windows. Нажмите «Проверить озвучку», чтобы увидеть, какая модель отвечает.';
}

const PHASE_LABEL: Record<VoicePhase, string> = {
  waiting: 'Слушаю',
  hearing: 'Слышу',
  recognizing: 'Распознаю',
  thinking: 'Думаю',
  speaking: 'Говорю',
};

/**
 * What the voice pill in the top bar shows. A pure function of the state that main sends: a short status for the bar,
 * everything else (the notice, the reason of a fallback, the hotkeys) in the tooltip. Null while the state is not loaded.
 */
export function voicePill({ loaded, state, phase, appStopped, present }: VoicePillInput): VoicePillView | null {
  if (!loaded) return null;
  const granted = state.consent === 'granted';
  const canStopSpeech = phase === 'speaking';
  const notice = state.notice ? `\n${state.notice}` : '';
  const silent = granted && !state.speakAnswers;
  const fallback = granted && state.speakAnswers && state.ttsFallback ? { label: 'Запасной голос', title: `Облачный голос не сработал, говорит голос Windows. Причина: ${state.ttsFallback}` } : null;

  if (!granted) {
    return {
      label: 'Голос выкл.',
      tone: 'off',
      action: 'settings',
      title: `Голосовое управление выключено. Нажмите, чтобы открыть Настройки → Голос.${notice}`,
      canStopSpeech,
      canResume: false,
      silent: false,
      fallback: null,
    };
  }
  const paused = granted && state.alwaysListen && !state.muted && !appStopped && (state.awayPaused || present === false);
  if (paused) {
    return {
      label: 'Микрофон на паузе',
      tone: 'warn',
      action: 'menu',
      title: 'Микрофон на паузе: откройте вкладку «Чат». Запись не ведётся, ничего не распознаётся и не уходит в сеть; в «Чате» слушание продолжится само.',
      canStopSpeech,
      canResume: false,
      silent,
      fallback,
    };
  }
  if (!state.listening) {
    const switchedOff = !state.alwaysListen;
    const canResume = state.alwaysListen && state.muted && !appStopped;
    const why = appStopped ? 'Сначала снимите «Остановлено»' : switchedOff ? 'Включить: «Слушать меня» в меню' : 'Нажмите, чтобы открыть меню; вернуть микрофон: «Продолжить слушать» (Ctrl+Alt+M)';
    return {
      label: 'Микрофон выключен',
      tone: state.muted || appStopped || switchedOff ? 'off' : 'warn',
      action: 'menu',
      title: `${appStopped ? 'Приложение остановлено: микрофон выключен.' : switchedOff ? 'Микрофон выключен вами в настройках.' : state.muted ? 'Микрофон выключен вами.' : 'Микрофон сейчас не работает.'} ${why}.${notice}`.replace('..', '.'),
      canStopSpeech,
      canResume,
      silent,
      fallback,
    };
  }
  return {
    label: PHASE_LABEL[phase],
    tone: phase === 'waiting' ? 'ok' : 'busy',
    action: 'menu',
    title: `Микрофон включён: ${PHASE_LABEL[phase].toLowerCase()}. Нажмите, чтобы открыть меню голоса (Ctrl+Alt+M: выключить микрофон).${notice}`,
    canStopSpeech,
    canResume: false,
    silent,
    fallback,
  };
}
