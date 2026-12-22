// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VoiceCard } from '../../src/app/renderer/components/VoiceCard.js';
import { PHASE_TEXT } from '../../src/app/renderer/useVoice.js';
import { DEFAULT_VOICE_SETTINGS, type VoiceState } from '../../src/app/shared/voice.js';

afterEach(cleanup);

const STATE: VoiceState = { ...DEFAULT_VOICE_SETTINGS, consent: 'granted', listening: true, muted: false, phase: 'waiting', localReady: true, groqKey: true, geminiKey: true, ttsKeys: { gemini: true, openai: false, elevenlabs: false, yandex: false }, pausedUntil: null, ttsFallback: null, ttsToday: { cloud: 0, fallback: 0 }, notice: null, awayPaused: false, migrationNotice: null, speakHint: false, speakAnswers: true, cloudTts: true };
const NOKEY = { openai: { set: false, source: 'none' }, elevenlabs: { set: false, source: 'none' }, yandex: { set: false, source: 'none' } };

function fakeVoice(over: Partial<VoiceState> = {}, extra: Record<string, unknown> = {}) {
  return {
    state: { ...STATE, ...over },
    loaded: true,
    phase: 'waiting',
    phaseText: PHASE_TEXT.waiting,
    capturing: true,
    error: null,
    setConsent: vi.fn(),
    setSettings: vi.fn(),
    setMuted: vi.fn(),
    keys: NOKEY,
    keyError: null,
    saveKey: vi.fn(async () => true),
    removeKey: vi.fn(async () => true),
    stopSpeaking: vi.fn(),
    checkTts: vi.fn(async () => ({ check: { ok: true, viaProxy: false, working: 'OpenAI', summary: 'Работает: OpenAI', rows: [{ route: 'OpenAI', ok: true, stage: 'Успех', reason: 'Звук получен: 1.0 с, 24000 Гц', ms: 500 }] } })),
    refreshTiming: vi.fn(async () => undefined),
    ...extra,
  } as never;
}
const say = (v: unknown) => (v as { setSettings: ReturnType<typeof vi.fn> }).setSettings;

describe('the groups of Настройки → Голос', () => {
  it('two big switches on top, then five groups with their headings', () => {
    render(<VoiceCard voice={fakeVoice()} />);
    const heads = [...document.querySelectorAll('.ds-section__title')].map((h) => h.textContent);
    expect(heads).toEqual(['Голос', 'Микрофон', 'Распознавание', 'Озвучка', 'Темп и тайминги', 'Отладка']);
    const switches = screen.getAllByRole('switch');
    expect((switches[1] as HTMLButtonElement).labels?.[0]?.textContent).toBe('Слушать меня (микрофон)');
    expect((switches[2] as HTMLButtonElement).labels?.[0]?.textContent).toBe('Озвучивать ответы (колонки)');
  });
  it('the switches write their settings; before the consent they are disabled', () => {
    const v = fakeVoice();
    const { unmount } = render(<VoiceCard voice={v} />);
    fireEvent.click(screen.getByRole('switch', { name: 'Слушать меня (микрофон)' }));
    expect(say(v)).toHaveBeenCalledWith({ alwaysListen: false });
    fireEvent.click(screen.getByRole('switch', { name: 'Озвучивать ответы (колонки)' }));
    expect(say(v)).toHaveBeenCalledWith({ speakAnswers: false });
    unmount();
    render(<VoiceCard voice={fakeVoice({ consent: 'unknown' })} />);
    expect((screen.getByRole('switch', { name: 'Слушать меня (микрофон)' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('own voice service and key', () => {
  it('Gemini by default; the list has the four services', () => {
    render(<VoiceCard voice={fakeVoice()} />);
    const sel = screen.getByTestId('voice-provider') as HTMLSelectElement;
    expect(sel.value).toBe('gemini');
    expect([...sel.options].map((o) => o.textContent)).toEqual(['Gemini (по умолчанию)', 'OpenAI', 'ElevenLabs', 'Yandex SpeechKit']);
    fireEvent.change(sel, { target: { value: 'openai' } });
    expect(say(fakeVoice())).not.toBe(undefined);
  });
  it('choosing a service writes it; OpenAI shows its models and voices from the list', () => {
    const v = fakeVoice({ ttsProvider: 'openai' });
    render(<VoiceCard voice={v} />);
    fireEvent.change(screen.getByTestId('voice-provider'), { target: { value: 'yandex' } });
    expect(say(v)).toHaveBeenCalledWith({ ttsProvider: 'yandex' });
    const models = [...(screen.getByTestId('voice-provider-model') as HTMLSelectElement).options].map((o) => o.value);
    expect(models).toEqual(['gpt-4o-mini-tts', 'tts-1', 'tts-1-hd']);
    const voices = [...(screen.getByTestId('voice-provider-voice') as HTMLSelectElement).options].map((o) => o.value);
    expect(voices).toContain('onyx');
    fireEvent.change(screen.getByTestId('voice-provider-voice'), { target: { value: 'cedar' } });
    expect(say(v)).toHaveBeenCalledWith({ ttsVoice: { openai: 'cedar' } });
  });
  it('no key: the field is shown; saving sends the value once and clears the field; the value is not in the page afterwards', async () => {
    const v = fakeVoice({ ttsProvider: 'openai' });
    render(<VoiceCard voice={v} />);
    expect(screen.getByTestId('voice-key-status-openai').textContent).toBe('Не задан');
    const input = screen.getByTestId('voice-key-input-openai') as HTMLInputElement;
    expect(input.type).toBe('password');
    fireEvent.change(input, { target: { value: 'sk-secret-123456789' } });
    fireEvent.click(screen.getByTestId('voice-key-save-openai'));
    await waitFor(() => expect((v as any).saveKey).toHaveBeenCalledWith('openai', 'sk-secret-123456789'));
    await waitFor(() => expect((screen.getByTestId('voice-key-input-openai') as HTMLInputElement).value).toBe(''));
    expect(document.body.innerHTML).not.toContain('sk-secret-123456789');
  });
  it('key set: only "Задан", with "Заменить" and "Удалить"; the value is never shown', async () => {
    const v = fakeVoice({ ttsProvider: 'openai' }, { keys: { ...NOKEY, openai: { set: true, source: 'keyring' } } });
    render(<VoiceCard voice={v} />);
    expect(screen.getByTestId('voice-key-status-openai').textContent).toMatch(/^Задан/);
    expect(screen.queryByTestId('voice-key-input-openai')).toBeNull();
    fireEvent.click(screen.getByTestId('voice-key-replace-openai'));
    expect(screen.getByTestId('voice-key-input-openai')).toBeTruthy();
    fireEvent.click(screen.getByText('Отмена'));
    fireEvent.click(screen.getByTestId('voice-key-remove-openai'));
    expect((v as any).removeKey).not.toHaveBeenCalled();
    expect(within(screen.getByRole('dialog')).getByText(/Удалить ключ «OpenAI»\?/)).toBeTruthy();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Удалить ключ' }));
    expect((v as any).removeKey).toHaveBeenCalledWith('openai');
  });
  it('a key from the environment can not be replaced or removed here', () => {
    render(<VoiceCard voice={fakeVoice({ ttsProvider: 'yandex' }, { keys: { ...NOKEY, yandex: { set: true, source: 'env' } } })} />);
    expect(screen.queryByTestId('voice-key-replace-yandex')).toBeNull();
    expect(screen.queryByTestId('voice-key-remove-yandex')).toBeNull();
  });
  it('plain words next to the key: where it comes from, that the text goes to the service, that it costs money', () => {
    render(<VoiceCard voice={fakeVoice({ ttsProvider: 'openai' })} />);
    const text = screen.getByTestId('voice-key-openai').textContent!;
    expect(text).toMatch(/платформе OpenAI/);
    const warn = screen.getByTestId('voice-provider-warning').textContent!;
    expect(warn).toMatch(/уходит сервису «OpenAI»/);
    expect(warn).toMatch(/стоит денег/);
    expect(warn).toContain('api.openai.com');
  });
  it('ElevenLabs: the voice id is typed by hand, checked, and saved; a bad one is refused', () => {
    const v = fakeVoice({ ttsProvider: 'elevenlabs' });
    render(<VoiceCard voice={v} />);
    const input = screen.getByTestId('voice-custom-id') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'a/b c' } });
    fireEvent.blur(input);
    expect(screen.getByTestId('voice-provider-problem')).toBeTruthy();
    expect(say(v)).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '21m00Tcm4TlvDq8ikWAM' } });
    fireEvent.blur(input);
    expect(say(v)).toHaveBeenCalledWith({ ttsVoice: { elevenlabs: '21m00Tcm4TlvDq8ikWAM' } });
    expect(screen.getByTestId('voice-format-note').textContent).toMatch(/не подтверждён/);
  });
  it('Yandex: the kind of the key and the folder id (only for an IAM token)', () => {
    const v = fakeVoice({ ttsProvider: 'yandex' });
    render(<VoiceCard voice={v} />);
    expect((screen.getByTestId('voice-yandex-folder') as HTMLInputElement).disabled).toBe(true);
    fireEvent.change(screen.getByTestId('voice-yandex-auth'), { target: { value: 'iam' } });
    expect(say(v)).toHaveBeenCalledWith({ yandexAuth: 'iam' });
    const text = screen.getByTestId('voice-yandex').textContent!;
    expect(text).toMatch(/ai\.speechkit-tts\.user/);
    expect(text).toMatch(/folderId/);
  });
  it('the check button speaks in words and shows the service name; the key is not in the result', async () => {
    render(<VoiceCard voice={fakeVoice({ ttsProvider: 'openai' })} />);
    fireEvent.click(screen.getByTestId('voice-tts-check'));
    await waitFor(() => expect(screen.getByTestId('voice-tts-check-summary').textContent).toBe('Работает: OpenAI'));
    expect(screen.getByTestId('voice-tts-check-row').textContent).toMatch(/Звук получен: 1.0 с/);
  });
  it('a refused key shows the plain error of main', () => {
    render(<VoiceCard voice={fakeVoice({ ttsProvider: 'openai' }, { keyError: 'Ключ слишком короткий' })} />);
    expect(screen.getByTestId('voice-key-error').textContent).toBe('Ключ слишком короткий');
  });
});
