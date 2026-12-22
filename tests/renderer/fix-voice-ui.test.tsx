// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ModelPickCards } from '../../src/app/renderer/components/ModelPickCards.js';
import { VoiceCard } from '../../src/app/renderer/components/VoiceCard.js';
import { VoiceIndicator } from '../../src/app/renderer/components/VoiceIndicator.js';
import { PHASE_TEXT } from '../../src/app/renderer/useVoice.js';
import { explainFallback } from '../../src/app/renderer/voice-pill.js';
import { createVoicePlayer } from '../../src/app/renderer/voice-player.js';
import { TOPICS } from '../../src/app/renderer/components/HelpScreen.js';
import type { MagnusBridge } from '../../src/app/shared/chat.js';
import { DEFAULT_VOICE_SETTINGS, type VoiceState } from '../../src/app/shared/voice.js';

afterEach(cleanup);

const STATE: VoiceState = { ...DEFAULT_VOICE_SETTINGS, consent: 'granted', listening: true, muted: false, phase: 'waiting', localReady: true, groqKey: true, geminiKey: true, ttsKeys: { gemini: true, openai: false, elevenlabs: false, yandex: false }, pausedUntil: null, ttsFallback: null, ttsToday: { cloud: 3, fallback: 1 }, notice: null, awayPaused: false, migrationNotice: null, speakHint: false, speakAnswers: true, cloudTts: true };
function fakeVoice(over: Partial<VoiceState> = {}, extra: Record<string, unknown> = {}) {
  const state = { ...STATE, ...over };
  return {
    state,
    loaded: true,
    phase: state.phase,
    phaseText: PHASE_TEXT[state.phase],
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
    checkTts: vi.fn(async () => ({ check: { ok: true, viaProxy: false, working: 'gemini-3.8-flash-tts', summary: 'Работает: gemini-3.8-flash-tts (Interactions)', rows: [] } })),
    refreshTiming: vi.fn(async () => undefined),
    debugReport: vi.fn(async () => ({
      available: true,
      engine: 'gemini',
      pieces: 2,
      played: { seconds: 3.2, rate: 24000, startDb: -41.5, endDb: -38.2, dc: 0.0003, noiseFloorDb: -62.1, peakDb: -3, firstSample: 0, lastSample: 0 },
      rawFirst: { seconds: 1.6, rate: 24000, startDb: -18.4, endDb: -30, dc: 0.021, noiseFloorDb: -55, peakDb: -2, firstSample: 0.04, lastSample: 0.001 },
    })),
    debugSave: vi.fn(async () => 'Сохранено: C:\\Temp\\magnus-last-speech.wav. В файле только звук последнего ответа, без текста и ключей.'),
    ...extra,
  } as never;
}

describe('Настройки → Голос: звук подтверждения, запасной голос, счётчик, отладка', () => {
  it('the confirmation sound is OFF by default and the three choices go to main', () => {
    const v = fakeVoice();
    render(<VoiceCard voice={v} />);
    expect(screen.getByTestId('voice-confirm-off').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('voice-confirm-quiet').getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(screen.getByTestId('voice-confirm-quiet'));
    expect((v as any).setSettings).toHaveBeenCalledWith({ confirmSound: 'quiet' });
    fireEvent.click(screen.getByTestId('voice-confirm-normal'));
    expect((v as any).setSettings).toHaveBeenCalledWith({ confirmSound: 'normal' });
  });
  it('"Если облачный голос недоступен": three choices, the default is "Повторить один раз, затем голос Windows"', () => {
    const v = fakeVoice();
    render(<VoiceCard voice={v} />);
    const sel = screen.getByTestId('voice-fallback-mode') as HTMLSelectElement;
    expect(sel.value).toBe('retry');
    expect(Array.from(sel.options).map((o) => o.textContent)).toEqual(['Повторить один раз, затем голос Windows', 'Сразу голос Windows', 'Молчать, только текст']);
    fireEvent.change(sel, { target: { value: 'silent' } });
    expect((v as any).setSettings).toHaveBeenCalledWith({ fallbackMode: 'silent' });
  });
  it('shows today\'s counter: cloud answers and fallback answers', () => {
    render(<VoiceCard voice={fakeVoice()} />);
    expect(screen.getByTestId('voice-today').textContent).toMatch(/облачным голосом 3, запасным 1/);
  });
  it('the debug panel: the numbers of the edges, and the save button with a plain message', async () => {
    const v = fakeVoice();
    render(<VoiceCard voice={v} />);
    fireEvent.click(screen.getByTestId('voice-debug-analyze'));
    await waitFor(() => expect(screen.getByTestId('voice-debug-analysis').textContent).toMatch(/начало -41.5 дБ, конец -38.2 дБ/));
    const t = screen.getByTestId('voice-debug-analysis').textContent ?? '';
    expect(t).toContain('постоянная составляющая 0.021'); // the raw first piece
    expect(t).toMatch(/Первый кусок от облака/);
    fireEvent.click(screen.getByTestId('voice-debug-save'));
    await waitFor(() => expect(screen.getByTestId('voice-debug-saved').textContent).toMatch(/без текста и ключей/));
    expect(screen.getByTestId('voice-debug-save').textContent).toBe('Сохранить последнюю озвучку в WAV');
    expect(screen.getByTestId('voice-debug-analyze').textContent).toBe('Показать анализ краёв');
  });
  it('with nothing spoken yet the analysis says so', async () => {
    render(<VoiceCard voice={fakeVoice({}, { debugReport: vi.fn(async () => ({ available: false })) })} />);
    fireEvent.click(screen.getByTestId('voice-debug-analyze'));
    await waitFor(() => expect(screen.getByTestId('voice-debug-analysis').textContent).toMatch(/ещё не говорила/));
  });
});

describe('плашка «Запасной голос»', () => {
  const withFallback = (reason: string) => fakeVoice({ ttsFallback: reason });
  it('opens a hint in plain words with the reason and the "Проверить озвучку" button', async () => {
    const v = withFallback('Лимит: Лимит запросов Gemini (429), повторить через 30 с');
    render(<VoiceIndicator voice={v} appStopped={false} />);
    expect(screen.queryByTestId('voice-fallback-hint')).toBeNull();
    fireEvent.click(screen.getByTestId('voice-fallback'));
    expect(screen.getByTestId('voice-fallback-plain').textContent).toMatch(/Закончился лимит запросов/);
    expect(screen.getByTestId('voice-fallback-hint').textContent).toContain('429');
    fireEvent.click(screen.getByTestId('voice-fallback-check'));
    await waitFor(() => expect(screen.getByTestId('voice-fallback-result').textContent).toMatch(/Работает: gemini-3.8-flash-tts/));
    expect((v as any).checkTts).toHaveBeenCalledTimes(1);
  });
  it('explains the usual reasons in simple words', () => {
    expect(explainFallback('Лимит: 429')).toMatch(/лимит/i);
    expect(explainFallback('Ключ: нет ключа Gemini')).toMatch(/ключ/i);
    expect(explainFallback('Сеть: Нет соединения с Gemini (нет сети, закрыт доступ или нужен прокси)')).toMatch(/сети или прокси/);
    expect(explainFallback('Регион: Gemini недоступен из вашей страны: нужен прокси')).toMatch(/страны/);
    expect(explainFallback('Облако отказало на середине ответа, остаток читает голос Windows. Сеть: x')).toMatch(/Облако|середине|сети/);
    expect(explainFallback('что-то странное')).toMatch(/ошибк/i);
  });
});

describe('звук подтверждения не играет поверх речи и плавно нарастает', () => {
  function fakeCtx() {
    const oscillators: unknown[] = [];
    const ramps: Array<[number, number]> = [];
    const ctx = {
      currentTime: 1,
      destination: {},
      createBuffer: () => ({ getChannelData: () => new Float32Array(10) }),
      createBufferSource: () => ({ buffer: null, connect() {}, start() {}, stop() {}, onended: null as (() => void) | null }),
      createOscillator: () => {
        const o = { frequency: { value: 0 }, type: '', connect() {}, start() {}, stop() {} };
        oscillators.push(o);
        return o;
      },
      createGain: () => ({ gain: { value: 0, setValueAtTime() {}, linearRampToValueAtTime: (v: number, t: number) => void ramps.push([v, t]) }, connect() {} }),
    };
    return { ctx, oscillators, ramps };
  }
  it('plays at the chosen level with a ramp up and a ramp down (no click), quiet is quieter than normal', () => {
    const f = fakeCtx();
    const p = createVoicePlayer({ createContext: () => f.ctx as never }, () => undefined);
    p.tone('normal');
    p.tone('quiet');
    expect(f.oscillators).toHaveLength(2);
    expect(f.ramps[0]![0]).toBeGreaterThan(f.ramps[2]![0]); // the peak of "normal" over the peak of "quiet"
    expect(f.ramps[1]![0]).toBe(0); // and back to silence
  });
  it('is not played while speech is playing', () => {
    const f = fakeCtx();
    const p = createVoicePlayer({ createContext: () => f.ctx as never }, () => undefined);
    p.enqueue({ id: 1, rate: 24000, pcm: new Uint8Array(480) });
    expect(p.playing).toBe(true);
    p.tone('normal');
    expect(f.oscillators).toHaveLength(0);
  });
});

describe('модели Groq и Gemini', () => {
  function bridge(chosen: Record<string, string> = {}) {
    const info = { chosen, lists: {}, known: { groq: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'llama-3.3-70b-versatile'], gemini: ['gemini-flash-lite-latest', 'gemini-3.8-flash'] } };
    return {
      getModels: vi.fn(async () => ({ ok: true, data: info })),
      setModel: vi.fn(async (i: { provider: string; model: string | null }) => ({ ok: true, data: { ...info, chosen: i.model ? { [i.provider]: i.model } : {} } })),
    } as unknown as MagnusBridge & { setModel: ReturnType<typeof vi.fn> };
  }
  it('Groq: gpt-oss-120b is the default; the choice list, the limits text with the numbers of the official page', async () => {
    const b = bridge();
    render(<ModelPickCards bridge={b} />);
    const box = await screen.findByTestId('modelpick-groq');
    expect(screen.getByTestId('modelpick-groq-current').textContent).toContain('openai/gpt-oss-120b (по умолчанию)');
    const lim = screen.getByTestId('modelpick-groq-limits').textContent ?? '';
    for (const n of ['30 запросов в минуту', '1 000 в день', '8 000 токенов в минуту', '200 000 токенов в день']) expect(lim).toContain(n);
    expect(lim).toMatch(/не подписывает их как бесплатные/);
    const select = box.querySelector('select') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'llama-3.3-70b-versatile' } });
    fireEvent.click(box.querySelector('button.ds-btn--primary') as HTMLButtonElement);
    await waitFor(() => expect(b.setModel).toHaveBeenCalledWith({ provider: 'groq', model: 'llama-3.3-70b-versatile' }));
  });
  it('Gemini: says that the page of limits gives no numbers and points to AI Studio', async () => {
    render(<ModelPickCards bridge={bridge()} />);
    await screen.findByTestId('modelpick-gemini');
    const lim = screen.getByTestId('modelpick-gemini-limits').textContent ?? '';
    expect(lim).toMatch(/не даёт чисел/);
    expect(lim).toContain('aistudio.google.com/rate-limit');
  });
});

describe('«Вопросы»', () => {
  it('has the topic about the permission for a click in the browser', () => {
    const topic = TOPICS.find((x) => x.title === 'Почему Магнус спрашивает разрешение на клик');
    expect(topic).toBeTruthy();
    expect(topic!.body.join(' ')).toMatch(/окне одобрения/);
    expect(topic!.body.join(' ')).toMatch(/чужие данные/);
  });
});
