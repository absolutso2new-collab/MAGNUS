import { describe, expect, it, vi } from 'vitest';
import { createFakeAdapter } from '../src/app/main/voice-adapter.js';
import { createVoiceGuard } from '../src/app/main/voice-guard.js';
import { createVoiceService } from '../src/app/main/voice-service.js';
import { createSttService } from '../src/app/main/voice-stt.js';
import { createTimingLog } from '../src/app/main/voice-timing.js';
import { DEFAULT_VOICE_SETTINGS, voiceSettingsSetSchema, type VoiceState } from '../src/app/shared/voice.js';
import type { SpeakOptions } from '../src/app/main/voice-tts.js';

function make(o: { stored?: string; stopped?: boolean; priv?: boolean; keys?: Record<string, boolean> } = {}) {
  const store = new Map<string, string>();
  if (o.stored) store.set('voice_settings', o.stored);
  let stopped = o.stopped ?? false;
  let priv = o.priv ?? false;
  const log: Array<{ tool: string; args: unknown }> = [];
  const opened: SpeakOptions[] = [];
  const pushed: string[] = [];
  const tts = {
    active: false,
    stop: vi.fn(),
    prewarm: vi.fn(async (): Promise<string | undefined> => undefined),
    check: vi.fn(async (opts: unknown): Promise<any> => ({ ok: true, viaProxy: false, rows: [], working: 'x', summary: 'ok', opts })),
    speak: vi.fn(async (_t: string, opts: SpeakOptions) => (opened.push(opts), { engine: 'windows' as const, sentences: 1 })),
    begin: vi.fn((opts: SpeakOptions) => {
      opened.push(opts);
      return { id: 1, push: (s: string) => void pushed.push(s), end: async () => ({ engine: 'windows' as const, sentences: pushed.length }), abort: vi.fn() };
    }),
  };
  const local = createFakeAdapter([]);
  const states: VoiceState[] = [];
  const stopSpeech = vi.fn();
  const svc = createVoiceService({
    settings: { getRaw: async (k) => store.get(k), setRaw: async (k, v) => void store.set(k, v), getPrivate: async () => priv },
    actionLog: { append: (e) => log.push({ tool: e.tool, args: e.args }) },
    isStopped: () => stopped,
    stt: createSttService({ groqKey: () => 'gsk', baseFetch: (async () => new Response('{"text":"Какая сегодня погода?"}')) as unknown as typeof fetch, local, now: () => 0 }),
    local,
    tts: tts as never,
    timing: createTimingLog({ now: () => 0, record: () => undefined }),
    guard: createVoiceGuard({ now: () => 0 }),
    hasGroqKey: () => true,
    hasGeminiKey: () => true,
    hasTtsKey: (p) => o.keys?.[p] ?? false,
    onCommand: async () => undefined,
    onStateChange: (s) => states.push(s),
    onStopSpeech: stopSpeech,
    now: () => 0,
    setTimer: () => ({ cancel() {} }),
  });
  return { svc, store, log, tts, opened, pushed, states, stopSpeech, setStopped: (v: boolean) => { stopped = v; }, setPrivate: (v: boolean) => { priv = v; } };
}

const pcm = new Uint8Array(6400);
const hear = async (m: ReturnType<typeof make>) => {
  await m.svc.handleUtterance(pcm); // the fake recogniser answers with a command: a voice turn begins
};

describe('"Слушать меня": the microphone switch', () => {
  it('off closes the microphone, is remembered between runs, and on opens it again', async () => {
    const m = make();
    await m.svc.setConsent(true);
    expect((await m.svc.getState()).listening).toBe(true);
    await m.svc.setSettings({ alwaysListen: false });
    expect(await m.svc.getState()).toMatchObject({ listening: false, alwaysListen: false });
    const again = make({ stored: m.store.get('voice_settings')! });
    expect(await again.svc.getState()).toMatchObject({ alwaysListen: false, listening: false, consent: 'granted' });
    await m.svc.setSettings({ alwaysListen: true });
    expect((await m.svc.getState()).listening).toBe(true);
  });
  it('after "Остановить всё" the switch does not open the microphone: only "Продолжить слушать" does', async () => {
    const m = make();
    await m.svc.setConsent(true);
    await m.svc.onKillStopped();
    m.setStopped(true);
    await m.svc.setSettings({ alwaysListen: false });
    await m.svc.setSettings({ alwaysListen: true });
    expect((await m.svc.getState()).listening).toBe(false);
    await expect(m.svc.setMuted(false)).rejects.toThrow();
    m.setStopped(false);
    expect((await m.svc.getState()).listening).toBe(false); // still muted
    await m.svc.setMuted(false);
    expect((await m.svc.getState()).listening).toBe(true);
  });
  it('without the consent the switch does not open anything', async () => {
    const m = make();
    await m.svc.setSettings({ alwaysListen: true });
    expect((await m.svc.getState()).listening).toBe(false);
  });
});

describe('"Озвучивать ответы": the speakers switch', () => {
  it('is OFF by default, on can be chosen, off cuts the sound at once (the window is told) and is remembered', async () => {
    const m = make();
    await m.svc.setConsent(true);
    expect(DEFAULT_VOICE_SETTINGS.speakAnswers).toBe(false);
    expect((await m.svc.getState()).speakAnswers).toBe(false);
    await m.svc.setSettings({ speakAnswers: true });
    expect((await m.svc.getState()).speakAnswers).toBe(true);
    await m.svc.setSettings({ speakAnswers: false });
    expect(m.stopSpeech).toHaveBeenCalled();
    expect(m.tts.stop).toHaveBeenCalled();
    const again = make({ stored: m.store.get('voice_settings')! });
    expect((await again.svc.getState()).speakAnswers).toBe(false);
  });
  it('off: an answer to a voice command is not spoken by anyone (no cloud, no Windows voice), the reactions neither', async () => {
    const m = make();
    await m.svc.setConsent(true);
    await m.svc.setSettings({ speakAnswers: false });
    await hear(m);
    m.svc.onDelta('Первое предложение. ');
    await m.svc.onAnswer({ text: 'Ответ. Ещё.', private: false, ok: true });
    expect(m.tts.begin).not.toHaveBeenCalled();
    expect(m.tts.speak).not.toHaveBeenCalled();
  });
  it('the same toggle works while the mic is off, and the mic toggle does not touch it', async () => {
    const m = make();
    await m.svc.setConsent(true);
    await m.svc.setSettings({ alwaysListen: false });
    expect((await m.svc.getState()).speakAnswers).toBe(false);
    await m.svc.setSettings({ speakAnswers: true });
    expect(await m.svc.getState()).toMatchObject({ alwaysListen: false, speakAnswers: true });
    await m.svc.setSettings({ speakAnswers: false });
    expect(await m.svc.getState()).toMatchObject({ alwaysListen: false, speakAnswers: false });
  });
  it('the journal records the changes (the setting names and booleans only)', async () => {
    const m = make();
    await m.svc.setConsent(true);
    await m.svc.setSettings({ speakAnswers: false, alwaysListen: false });
    const tools = m.log.map((l) => l.tool);
    expect(tools).toContain('setting:voice_speakAnswers');
    expect(tools).toContain('setting:voice_alwaysListen');
  });
});

describe('the voice service choice', () => {
  it('defaults: Gemini, and the chosen service goes into the speaking options', async () => {
    const m = make({ keys: { openai: true } });
    await m.svc.setConsent(true);
    expect((await m.svc.getState()).ttsProvider).toBe('gemini');
    await m.svc.setSettings({ speakAnswers: true, cloudTts: true });
    await m.svc.setSettings({ ttsProvider: 'openai', ttsVoice: { openai: 'cedar' }, ttsModel: { openai: 'tts-1' } });
    const s = await m.svc.getState();
    expect(s).toMatchObject({ ttsProvider: 'openai', ttsKeys: { openai: true, gemini: true, elevenlabs: false, yandex: false } });
    expect(s.ttsVoice).toMatchObject({ openai: 'cedar', yandex: 'filipp' }); // the other voices are kept
    await hear(m);
    m.svc.onDelta('Привет. ');
    await m.svc.onAnswer({ text: 'Привет.', private: false, ok: true });
    expect(m.opened.at(-1)).toMatchObject({ provider: 'openai', providerVoice: 'cedar', providerModel: 'tts-1', allowCloud: true });
    await m.svc.checkTts();
    expect(m.tts.check).toHaveBeenCalledWith(expect.objectContaining({ provider: 'openai', providerVoice: 'cedar', providerModel: 'tts-1' }));
  });
  it('a damaged stored provider / voice falls back to the defaults', async () => {
    const m = make({ stored: JSON.stringify({ consent: 'granted', ttsProvider: 'evil', ttsVoice: { openai: '../x' }, yandexFolder: 'a b' }) });
    const s = await m.svc.getState();
    expect(s.ttsProvider).toBe('gemini');
    expect(s.ttsVoice.openai).toBe('onyx');
    expect(s.yandexFolder).toBe('');
  });
  it('the journal never has the text of a folder id or a key; a change of the provider is logged by name', async () => {
    const m = make();
    await m.svc.setConsent(true);
    await m.svc.setSettings({ ttsProvider: 'yandex', yandexFolder: 'b1gSECRETFOLDER' });
    const text = JSON.stringify(m.log);
    expect(text).not.toContain('b1gSECRETFOLDER');
    expect(text).toContain('voice_ttsProvider');
  });
  it('the check button of a service is refused while everything is stopped', async () => {
    const m = make({ stopped: true });
    await expect(m.svc.checkTts()).rejects.toThrow();
  });
});

describe('settings schema', () => {
  it('accepts the new fields and refuses unsafe identifiers', () => {
    expect(voiceSettingsSetSchema.safeParse({ speakAnswers: false, ttsProvider: 'elevenlabs', ttsVoice: { elevenlabs: 'Abc_123-x' }, ttsModel: { elevenlabs: '' }, yandexAuth: 'iam', yandexFolder: 'b1g-abc' }).success).toBe(true);
    for (const bad of [{ ttsProvider: 'custom' }, { ttsVoice: { elevenlabs: 'a/b' } }, { ttsVoice: { elevenlabs: 'a?b=1' } }, { ttsVoice: { openai: '' } }, { ttsVoice: { other: 'x' } }, { yandexFolder: 'a b' }, { yandexAuth: 'basic' }, { ttsModel: { openai: '../..' } }, { url: 'https://evil' }]) {
      expect(voiceSettingsSetSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });
});
