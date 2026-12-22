import type { useVoice } from '../useVoice.js';

/** The one question at the first start. Mouse only: nothing is on before the owner presses the button. */
export function VoiceConsent({ voice }: { voice: ReturnType<typeof useVoice> }) {
  if (!voice.loaded || voice.state.consent !== 'unknown') return null;
  return (
    <div className="voice-consent" role="dialog" aria-modal="true" aria-labelledby="voice-consent-title" data-testid="voice-consent">
      <div className="voice-consent__box glass">
        <h2 id="voice-consent-title" className="voice-consent__title">Голосовое управление</h2>
        <p className="voice-consent__text">
          Magnus слушает постоянно; громкая речь уходит в облако на распознавание и озвучку; в «Приватно» остаётся локально.
        </p>
        <p className="voice-consent__hint">
          Тишина и фоновый шум никуда не отправляются. Всё можно выключить в Настройках. Остановить всё: ■ Остановить всё.
        </p>
        <div className="voice-consent__buttons">
          <button type="button" className="btn btn--primary" data-testid="voice-consent-yes" onClick={() => void voice.setConsent(true)}>
            Разрешить
          </button>
          <button type="button" className="btn" data-testid="voice-consent-no" onClick={() => void voice.setConsent(false)}>
            Не сейчас
          </button>
        </div>
        {voice.error ? <p className="banner banner--danger" role="alert">{voice.error}</p> : null}
      </div>
    </div>
  );
}
