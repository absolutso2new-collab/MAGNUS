import { useEffect, useRef, useState } from 'react';
import type { useVoice } from '../useVoice.js';
import { explainFallback, voicePill } from '../voice-pill.js';

const MIC = 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z M6 11a6 6 0 0 0 12 0 M12 17v4';
const MIC_OFF = 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z M6 11a6 6 0 0 0 12 0 M12 17v4 M4 4l16 16';

interface Props {
  voice: ReturnType<typeof useVoice>;
  appStopped: boolean;
  /** Opens Настройки → Голос (the pill does this before the consent; the menu has a link). */
  onOpenVoiceSettings?: () => void;
}

/**
 * The voice pill of the top bar: a microphone button with a short status ("Слушаю", "Говорю", "Микрофон выключен"). A click opens a small menu
 * with the two switches ("Слушать меня", "Озвучивать ответы"), "Продолжить слушать" when the microphone was muted, and a link to the settings.
 * The long reasons are only in the tooltips and in Настройки → Голос. A fallback voice is a small second badge. While Magnus speaks there is a "Стоп".
 */
export function VoiceIndicator({ voice, appStopped, onOpenVoiceSettings }: Props) {
  const [open, setOpen] = useState(false);
  const [hint, setHint] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checkText, setCheckText] = useState('');
  const root = useRef<HTMLSpanElement>(null);
  const view = voicePill({ loaded: voice.loaded, state: voice.state, phase: voice.phase, phaseText: voice.phaseText, appStopped, present: voice.present });

  useEffect(() => {
    if (!open) return undefined;
    const away = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  if (!view) return null;
  const s = voice.state;
  const click = () => {
    if (view.action === 'menu') setOpen((o) => !o);
    else onOpenVoiceSettings?.();
  };
  return (
    <span className="voice-pill" role="status" data-testid="voice-indicator" data-phase={s.listening ? voice.phase : 'off'} ref={root}>
      <button
        type="button"
        className={`pill pill--${view.tone}`}
        data-testid="voice-pill-button"
        data-tone={view.tone}
        title={view.title}
        aria-label={`${view.label}. ${view.title}`}
        aria-haspopup={view.action === 'menu' ? 'menu' : undefined}
        aria-expanded={view.action === 'menu' ? open : undefined}
        onClick={click}
      >
        <span className={`pill__dot pill__dot--${s.listening ? voice.phase : 'off'}`} aria-hidden="true" />
        <svg className="icon icon--small" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d={view.tone === 'off' || view.tone === 'warn' ? MIC_OFF : MIC} />
        </svg>
        <span className="pill__label">{view.label}</span>
      </button>
      {view.silent ? (
        <span className="pill pill--off pill--static" data-testid="voice-silent" title="Озвучка ответов выключена: ответы только текстом. Включить: меню голоса">
          <span className="pill__label">Без звука</span>
        </span>
      ) : null}
      {view.fallback ? (
        <button type="button" className="pill pill--warn" data-testid="voice-fallback" title={view.fallback.title} aria-expanded={hint} onClick={() => setHint((h) => !h)}>
          <span className="pill__label">{view.fallback.label}</span>
        </button>
      ) : null}
      {view.canStopSpeech ? (
        <button type="button" className="pill pill--busy" data-testid="voice-stop-speech" title="Остановить озвучку (Ctrl+Alt+Q или слово «стоп»)" onClick={voice.stopSpeaking}>
          <span className="pill__label">Стоп</span>
        </button>
      ) : null}
      {hint && s.ttsFallback ? (
        <div className="voice-menu voice-hint" role="dialog" aria-label="Запасной голос" data-testid="voice-fallback-hint">
          <p className="voice-menu__name">Почему говорит запасной голос</p>
          <p className="voice-menu__note" data-testid="voice-fallback-plain">{explainFallback(s.ttsFallback)}</p>
          <p className="voice-menu__note">Подробности: {s.ttsFallback}</p>
          <button
            type="button"
            className="btn btn--small"
            data-testid="voice-fallback-check"
            disabled={checking}
            onClick={() => {
              setChecking(true);
              void voice
                .checkTts()
                .then((r) => setCheckText(r && 'check' in r && r.check ? r.check.summary : r && 'error' in r ? String(r.error) : 'Проверка недоступна'))
                .finally(() => setChecking(false));
            }}
          >
            {checking ? 'Проверяю…' : 'Проверить озвучку'}
          </button>
          {checkText ? <p className="voice-menu__note" data-testid="voice-fallback-result">{checkText}</p> : null}
        </div>
      ) : null}
      {open && view.action === 'menu' ? (
        <div className="voice-menu" role="menu" aria-label="Голос" data-testid="voice-menu">
          <div className="voice-menu__row">
            <span className="voice-menu__text">
              <span className="voice-menu__name">Слушать меня (микрофон)</span>
              <span className="voice-menu__note">{s.alwaysListen ? 'Микрофон открыт' : 'Микрофон закрыт'}</span>
            </span>
            <button type="button" role="switch" aria-checked={s.alwaysListen} aria-label="Слушать меня (микрофон)" data-testid="voice-toggle-listen" className={s.alwaysListen ? 'switch switch--on' : 'switch'} onClick={() => void voice.setSettings({ alwaysListen: !s.alwaysListen })}>
              <span className="switch__knob" aria-hidden="true" />
            </button>
          </div>
          <div className="voice-menu__row">
            <span className="voice-menu__text">
              <span className="voice-menu__name">Озвучивать ответы (колонки)</span>
              <span className="voice-menu__note">{s.speakAnswers ? 'Ответы читаются вслух' : 'Ответы только текстом'}</span>
            </span>
            <button type="button" role="switch" aria-checked={s.speakAnswers} aria-label="Озвучивать ответы (колонки)" data-testid="voice-toggle-speak" className={s.speakAnswers ? 'switch switch--on' : 'switch'} onClick={() => void voice.setSettings({ speakAnswers: !s.speakAnswers })}>
              <span className="switch__knob" aria-hidden="true" />
            </button>
          </div>
          {s.alwaysListen && s.muted ? (
            <button type="button" className="btn btn--small voice-menu__resume" data-testid="voice-resume" disabled={!view.canResume} title={appStopped ? 'Сначала снимите «Остановлено»' : 'Включить микрофон после паузы или «Остановить всё»'} onClick={() => void voice.setMuted(false)}>
              Продолжить слушать
            </button>
          ) : null}
          <button
            type="button"
            className="voice-menu__link"
            data-testid="voice-menu-settings"
            onClick={() => {
              setOpen(false);
              onOpenVoiceSettings?.();
            }}
          >
            Настройки голоса
          </button>
        </div>
      ) : null}
    </span>
  );
}
