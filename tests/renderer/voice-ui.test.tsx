// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VoiceCard } from '../../src/app/renderer/components/VoiceCard.js';
import { VoiceConsent } from '../../src/app/renderer/components/VoiceConsent.js';
import { VoiceIndicator } from '../../src/app/renderer/components/VoiceIndicator.js';
import { PHASE_TEXT } from '../../src/app/renderer/useVoice.js';
import { DEFAULT_VOICE_SETTINGS, type VoicePhase, type VoiceState } from '../../src/app/shared/voice.js';

afterEach(cleanup);

const STATE: VoiceState = { ...DEFAULT_VOICE_SETTINGS, consent: 'granted', listening: true, muted: false, phase: 'waiting', localReady: true, groqKey: true, geminiKey: true, ttsKeys: { gemini: true, openai: false, elevenlabs: false, yandex: false }, pausedUntil: null, ttsFallback: null, ttsToday: { cloud: 0, fallback: 0 }, notice: null, awayPaused: false, migrationNotice: null, speakHint: false, speakAnswers: true, cloudTts: true };

function fakeVoice(over: Partial<VoiceState> = {}, extra: Record<string, unknown> = {}) {
  const state = { ...STATE, ...over };
  const phase = (extra['phase'] as VoicePhase | undefined) ?? state.phase;
  return {
    state,
    loaded: true,
    phase,
    phaseText: PHASE_TEXT[phase],
    capturing: true,
    error: null,
    setConsent: vi.fn(),
    setSettings: vi.fn(),
    setMuted: vi.fn(),
    keys: { openai: { set: false, source: 'none' }, elevenlabs: { set: false, source: 'none' }, yandex: { set: false, source: 'none' } },
    keyError: null,
    saveKey: vi.fn(async () => true),
    removeKey: vi.fn(async () => true),
    stopSpeaking: vi.fn(),
    checkTts: vi.fn(async () => ({ check: { ok: false, viaProxy: false, working: null, summary: 'Сеть: Нет соединения', rows: [{ route: 'gemini-3.8-flash-tts (Interactions)', ok: false, stage: 'Сеть', reason: 'Нет соединения с Gemini' }, { route: 'gemini-3.1-flash-tts-preview (generateContent)', ok: true, stage: 'Успех', reason: 'Звук получен: 1.0 с, 24000 Гц', ms: 800 }] } })),
    refreshTiming: vi.fn(async () => ({ count: 1, median: { total: 1500 }, last: [{ vad: 450, total: 1500 }] })),
    ...extra,
  } as never;
}

describe('consent dialog', () => {
  it('asks once, in words, with two mouse buttons; nothing is on before the answer', () => {
    const v = fakeVoice({ consent: 'unknown' });
    render(<VoiceConsent voice={v} />);
    expect(screen.getByRole('dialog').textContent).toContain('слушает постоянно');
    expect(screen.getByRole('dialog').textContent).toContain('в «Приватно» остаётся локально');
    fireEvent.click(screen.getByTestId('voice-consent-yes'));
    expect((v as any).setConsent).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByTestId('voice-consent-no'));
    expect((v as any).setConsent).toHaveBeenCalledWith(false);
  });
  it('is not shown after an answer, nor before the state is known', () => {
    const { container, rerender } = render(<VoiceConsent voice={fakeVoice({ consent: 'granted' })} />);
    expect(container.textContent).toBe('');
    rerender(<VoiceConsent voice={{ ...(fakeVoice({ consent: 'unknown' }) as object), loaded: false } as never} />);
    expect(container.textContent).toBe('');
  });
});

describe('indicator (the voice pill of the top bar)', () => {
  const WORD = { waiting: 'Слушаю', hearing: 'Слышу', recognizing: 'Распознаю', thinking: 'Думаю', speaking: 'Говорю' } as const;
  it('shows the five states in one short word each', () => {
    for (const phase of ['waiting', 'hearing', 'recognizing', 'thinking', 'speaking'] as const) {
      const { unmount } = render(<VoiceIndicator voice={fakeVoice({}, { phase })} appStopped={false} />);
      expect(screen.getByTestId('voice-indicator').textContent).toContain(WORD[phase]);
      expect(screen.getByTestId('voice-indicator').getAttribute('data-phase')).toBe(phase);
      unmount();
    }
    expect(PHASE_TEXT.waiting).toBe('Жду голос'); // the long words are kept for the settings and the tooltip
  });
  it('a click on the pill opens a small menu with the two switches; each one writes its own setting', () => {
    const v = fakeVoice();
    render(<VoiceIndicator voice={v} appStopped={false} />);
    expect(screen.queryByTestId('voice-menu')).toBeNull();
    fireEvent.click(screen.getByTestId('voice-pill-button'));
    expect(screen.getByTestId('voice-menu')).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Слушать меня (микрофон)' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('switch', { name: 'Озвучивать ответы (колонки)' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByTestId('voice-toggle-listen'));
    expect((v as any).setSettings).toHaveBeenCalledWith({ alwaysListen: false });
    fireEvent.click(screen.getByTestId('voice-toggle-speak'));
    expect((v as any).setSettings).toHaveBeenCalledWith({ speakAnswers: false });
    expect((v as any).setMuted).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('voice-menu')).toBeNull();
  });
  it('"Слушать меня" off: the pill says "Микрофон выключен"; sound off: a small badge "Без звука"', () => {
    render(<VoiceIndicator voice={fakeVoice({ alwaysListen: false, listening: false, speakAnswers: false })} appStopped={false} />);
    expect(screen.getByTestId('voice-indicator').textContent).toContain('Микрофон выключен');
    expect(screen.getByTestId('voice-silent').textContent).toBe('Без звука');
    fireEvent.click(screen.getByTestId('voice-pill-button'));
    expect(screen.getByRole('switch', { name: 'Слушать меня (микрофон)' }).getAttribute('aria-checked')).toBe('false');
    expect(screen.queryByTestId('voice-resume')).toBeNull(); // the way back is the switch, not "Продолжить слушать"
  });
  it('muted: says so and "Продолжить слушать" (in the menu) resumes listening; it does nothing while everything is stopped', () => {
    const v = fakeVoice({ listening: false, muted: true });
    const { rerender } = render(<VoiceIndicator voice={v} appStopped={false} />);
    expect(screen.getByTestId('voice-indicator').textContent).toContain('Микрофон выключен');
    fireEvent.click(screen.getByTestId('voice-pill-button'));
    fireEvent.click(screen.getByTestId('voice-resume'));
    expect((v as any).setMuted).toHaveBeenCalledWith(false);
    rerender(<VoiceIndicator voice={v} appStopped={true} />);
    expect((screen.getByTestId('voice-resume') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('voice-pill-button').getAttribute('title')).toMatch(/Остановлено/);
  });
  it('off: "Голос выкл.", the click opens the voice settings and does not touch the microphone', () => {
    const v = fakeVoice({ consent: 'declined', listening: false });
    const open = vi.fn();
    render(<VoiceIndicator voice={v} appStopped={false} onOpenVoiceSettings={open} />);
    expect(screen.getByTestId('voice-indicator').textContent).toBe('Голос выкл.');
    fireEvent.click(screen.getByTestId('voice-indicator').querySelector('button') as HTMLButtonElement);
    expect(open).toHaveBeenCalledTimes(1);
    expect((v as any).setMuted).not.toHaveBeenCalled();
  });
  it('the long reason of main is in the tooltip, not in the bar', () => {
    render(<VoiceIndicator voice={fakeVoice({ notice: 'Пауза: слишком много пустых срабатываний, распознавание отдохнёт минуту' })} appStopped={false} />);
    const pill = screen.getByTestId('voice-indicator');
    expect(pill.textContent).not.toContain('Пауза');
    expect((pill.querySelector('button') as HTMLButtonElement).getAttribute('title')).toContain('Пауза: слишком много');
  });
  it('speaking has a stop button', () => {
    const v = fakeVoice({}, { phase: 'speaking' });
    render(<VoiceIndicator voice={v} appStopped={false} />);
    fireEvent.click(screen.getByTestId('voice-stop-speech'));
    expect((v as any).stopSpeaking).toHaveBeenCalled();
  });
});

describe('settings card', () => {
  it('has every switch and changes them through main', () => {
    const v = fakeVoice();
    render(<VoiceCard voice={v} />);
    for (const name of ['Слушать меня (микрофон)', 'Озвучивать ответы (колонки)', 'Облачное распознавание (Groq)', 'Облачная озвучка (Gemini)', 'Режим наушников', 'Тихая озвучка приватного']) {
      expect(screen.getByRole('switch', { name })).toBeTruthy();
    }
    fireEvent.click(screen.getByRole('switch', { name: 'Облачное распознавание (Groq)' }));
    expect((v as any).setSettings).toHaveBeenCalledWith({ cloudStt: false });
    fireEvent.click(screen.getByRole('switch', { name: 'Режим наушников' }));
    expect((v as any).setSettings).toHaveBeenCalledWith({ headphones: true });
  });
  it('sensitivity, voice and rate', () => {
    const v = fakeVoice();
    render(<VoiceCard voice={v} />);
    fireEvent.change(screen.getByTestId('voice-sensitivity'), { target: { value: '5' } });
    expect((v as any).setSettings).toHaveBeenCalledWith({ sensitivity: 5 });
    fireEvent.change(screen.getByTestId('voice-name'), { target: { value: 'Orus' } });
    expect((v as any).setSettings).toHaveBeenCalledWith({ voice: 'Orus' });
    fireEvent.change(screen.getByTestId('voice-tempo'), { target: { value: '1.5' } });
    expect((v as any).setSettings).toHaveBeenCalledWith({ tempo: 1.5 });
  });
  it('shows the notice and the readiness of keys and the local model', () => {
    render(<VoiceCard voice={fakeVoice({ notice: 'Пауза: шум', groqKey: false, localReady: false })} />);
    expect(screen.getByTestId('voice-notice').textContent).toBe('Пауза: шум');
    expect(screen.getByTestId('settings-voice').textContent).toContain('ключ Groq нет');
    expect(screen.getByTestId('settings-voice').textContent).toContain('не установлена');
  });
});

describe('settings card: speed of the answer', () => {
  it('fast / reliable pause, short answers, tempo', () => {
    const v = fakeVoice();
    render(<VoiceCard voice={v} />);
    expect(screen.getByTestId('voice-speed-fast').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByTestId('voice-speed-reliable'));
    expect((v as any).setSettings).toHaveBeenCalledWith({ responseSpeed: 'reliable' });
    fireEvent.click(screen.getByRole('switch', { name: 'Короткие голосовые ответы' }));
    expect((v as any).setSettings).toHaveBeenCalledWith({ shortAnswers: false });
    expect((screen.getByTestId('voice-tempo') as HTMLInputElement).value).toBe('1.1');
  });
  it('shows the timings on request', async () => {
    const v = fakeVoice();
    render(<VoiceCard voice={v} />);
    fireEvent.click(screen.getByTestId('voice-timing-refresh'));
    await waitFor(() => expect(screen.getByTestId('voice-timing').textContent).toContain('Обменов: 1'));
  });
});

describe('Gemini voice check and the fallback indicator', () => {
  it('the button shows one line per model with the stage and the reason', async () => {
    const v = fakeVoice();
    render(<VoiceCard voice={v} />);
    fireEvent.click(screen.getByTestId('voice-tts-check'));
    await waitFor(() => expect(screen.getByTestId('voice-tts-check-result')).toBeTruthy());
    expect(screen.getByTestId('voice-tts-check-summary').textContent).toContain('Не работает. Сеть: Нет соединения');
    const rows = screen.getAllByTestId('voice-tts-check-row');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain('gemini-3.8-flash-tts (Interactions)');
    expect(rows[0]!.textContent).toContain('Нет соединения с Gemini');
    expect(rows[1]!.getAttribute('data-ok')).toBe('true');
    expect(rows[1]!.textContent).toContain('(800 мс)');
  });
  it('an error of the check call is shown', async () => {
    const v = fakeVoice({}, { checkTts: vi.fn(async () => ({ error: 'Всё остановлено' })) });
    render(<VoiceCard voice={v} />);
    fireEvent.click(screen.getByTestId('voice-tts-check'));
    await waitFor(() => expect(screen.getByTestId('voice-tts-check-error').textContent).toBe('Всё остановлено'));
  });
  it('the top bar says the Windows voice speaks and why, without opening the settings', () => {
    render(<VoiceIndicator voice={fakeVoice({ ttsFallback: 'Ключ: нет ключа Gemini' })} appStopped={false} />);
    // a short badge in the bar; the reason is in its tooltip (and in Настройки → Голос)
    expect(screen.getByTestId('voice-fallback').textContent).toBe('Запасной голос');
    expect(screen.getByTestId('voice-fallback').getAttribute('title')).toContain('голос Windows');
    expect(screen.getByTestId('voice-fallback').getAttribute('title')).toContain('Ключ: нет ключа Gemini');
  });
  it('and says nothing when all is well', () => {
    render(<VoiceIndicator voice={fakeVoice()} appStopped={false} />);
    expect(screen.queryByTestId('voice-fallback')).toBeNull();
  });
});
