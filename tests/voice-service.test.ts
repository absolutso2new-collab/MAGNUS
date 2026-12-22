import { describe, expect, it, vi } from 'vitest';
import { createFakeAdapter } from '../src/app/main/voice-adapter.js';
import { createVoiceGuard } from '../src/app/main/voice-guard.js';
import { createVoiceService } from '../src/app/main/voice-service.js';
import { createTimingLog } from '../src/app/main/voice-timing.js';
import { createSttService } from '../src/app/main/voice-stt.js';
import type { VoiceState } from '../src/app/shared/voice.js';

const pcm = new Uint8Array(6400);
const groq = (text: string) => new Response(JSON.stringify({ text }), { status: 200 });

function make(o: { cloudTexts?: string[]; localTexts?: string[]; priv?: boolean; stopped?: boolean; groqKey?: boolean; cloudFail?: boolean; stored?: string; speaking?: boolean; migrated?: boolean } = {}) {
  const store = new Map<string, string>();
  if (o.stored) store.set('voice_settings', o.stored);
  if (o.migrated) store.set('voice_speak_off_v7', 'done');
  let priv = o.priv ?? false;
  let stopped = o.stopped ?? false;
  const cloud = [...(o.cloudTexts ?? [])];
  const fetchMock = vi.fn(async () => (o.cloudFail ? new Response('{}', { status: 429 }) : groq(cloud.shift() ?? '')));
  const local = createFakeAdapter(o.localTexts ?? []);
  let t = 0;
  const stt = createSttService({ groqKey: () => (o.groqKey === false ? undefined : 'gsk'), baseFetch: fetchMock as unknown as typeof fetch, local, now: () => t });
  const spoken: Array<{ text: string; allowCloud: boolean }> = [];
  const sessionHooks: Array<{ onRequest?: () => void; onFirstSound?: (e: 'gemini' | 'windows') => void; onFallback?: (r: string | undefined) => void }> = [];
  let ttsActive = o.speaking ?? false;
  const aborted = vi.fn();
  const tts = {
    get active() {
      return ttsActive;
    },
    stop: vi.fn(() => {
      ttsActive = false;
    }),
    prewarm: vi.fn(async (): Promise<string | undefined> => undefined),
    check: vi.fn(async (): Promise<any> => ({ ok: false, viaProxy: false, rows: [{ route: 'm', ok: false, stage: 'Сеть', reason: 'Нет соединения' }], working: null, summary: 'Сеть: Нет соединения' })),
    speak: vi.fn(async (text: string, opts: { allowCloud: boolean }) => {
      spoken.push({ text, allowCloud: opts.allowCloud });
      return { engine: 'gemini' as const, sentences: 1 };
    }),
    begin: vi.fn((opts: { allowCloud: boolean }, hooks: any = {}) => {
      const entry = { text: '', allowCloud: opts.allowCloud };
      spoken.push(entry);
      sessionHooks.push(hooks);
      let n = 0;
      return {
        id: 1,
        push: (sentence: string) => {
          entry.text = entry.text === '' ? sentence : `${entry.text} ${sentence}`;
          n++;
        },
        end: async () => ({ engine: 'gemini' as const, sentences: n }),
        abort: aborted,
      };
    }),
  };
  let clock = 0;
  const timing = createTimingLog({ now: () => clock, record: (row) => log.push({ tool: 'voice:timing', args: row }) });
  const commands: Array<{ text: string; private: boolean }> = [];
  const log: Array<{ tool: string; args: unknown }> = [];
  const states: VoiceState[] = [];
  const stopSpeech = vi.fn();
  const accepted = vi.fn();
  const svc = createVoiceService({
    settings: { getRaw: async (k) => store.get(k), setRaw: async (k, v) => void store.set(k, v), getPrivate: async () => priv },
    actionLog: { append: (e) => log.push({ tool: e.tool, args: e.args }) },
    isStopped: () => stopped,
    stt,
    local,
    tts: tts as never,
    timing,
    guard: createVoiceGuard({ now: () => t, maxEmptyStreak: 3 }),
    hasGroqKey: () => o.groqKey !== false,
    hasGeminiKey: () => true,
    onCommand: async (c) => void commands.push(c),
    onStateChange: (s) => states.push(s),
    onAccepted: accepted,
    onStopSpeech: stopSpeech,
    now: () => t,
    setTimer: () => ({ cancel() {} }),
  });
  return {
    svc, fetchMock, local, aborted, sessionHooks, timing, setClock: (v: number) => { clock = v; }, commands, spoken, tts, log, stopSpeech, accepted, store, states,
    setPrivate: (v: boolean) => { priv = v; },
    setStopped: (v: boolean) => { stopped = v; },
    setTtsActive: (v: boolean) => { ttsActive = v; },
    tick: (ms: number) => { t += ms; },
  };
}
const consented = async (m: ReturnType<typeof make>) => {
  await m.svc.setConsent(true);
  await m.svc.setSettings({ speakAnswers: true, cloudTts: true });
  return m;
};

describe('consent and defaults', () => {
  it('before the consent nothing listens and nothing is sent', async () => {
    const m = make({ cloudTexts: ['открой файл'] });
    expect((await m.svc.getState()).listening).toBe(false);
    await m.svc.handleUtterance(pcm);
    expect(m.fetchMock).not.toHaveBeenCalled();
    expect(m.commands).toEqual([]);
  });
  it('after the consent the microphone is on but speaking is OFF (text only, no cloud voice) and it is remembered', async () => {
    const m = make();
    await m.svc.setConsent(true);
    const s = await m.svc.getState();
    expect(s).toMatchObject({ consent: 'granted', alwaysListen: true, cloudStt: true, cloudTts: false, speakAnswers: false, listening: true, phase: 'waiting', headphones: false });
    const again = make({ stored: m.store.get('voice_settings')!, migrated: true });
    expect(await again.svc.getState()).toMatchObject({ consent: 'granted', listening: true, speakAnswers: false, cloudTts: false });
  });
  it('the defaults of speaking are OFF; the Windows voice speaks when speaking is switched on without the cloud voice', async () => {
    const { DEFAULT_VOICE_SETTINGS } = await import('../src/app/shared/voice.js');
    expect(DEFAULT_VOICE_SETTINGS).toMatchObject({ speakAnswers: false, cloudTts: false, awayPolicy: 'finish' });
    const m = make();
    await m.svc.setConsent(true);
    await m.svc.setSettings({ speakAnswers: true });
    await m.svc.onAnswer({ text: 'Не голосовой.', private: false, ok: true });
    expect(m.spoken).toEqual([]);
  });
  it('Windows voice: speaking on, cloud voice off, a voice request is answered without the cloud', async () => {
    const m = make({ cloudTexts: ['привет'] });
    await m.svc.setConsent(true);
    await m.svc.setSettings({ speakAnswers: true });
    await m.svc.handleUtterance(pcm);
    await m.svc.onAnswer({ text: 'Ответ', private: false, ok: true });
    expect(m.spoken).toEqual([{ text: 'Ответ', allowCloud: false }]);
  });
  it('nothing is spoken while speaking is off, and the hint is offered once per session', async () => {
    const m = make({ cloudTexts: ['раз', 'два'] });
    await m.svc.setConsent(true);
    expect((await m.svc.getState()).speakHint).toBe(false);
    await m.svc.handleUtterance(pcm);
    await m.svc.onAnswer({ text: 'Ответ', private: false, ok: true });
    expect(m.spoken).toEqual([]);
    expect((await m.svc.getState()).speakHint).toBe(true);
    await m.svc.ackSpeakHint();
    expect((await m.svc.getState()).speakHint).toBe(false);
    await m.svc.handleUtterance(pcm);
    await m.svc.onAnswer({ text: 'Ответ два', private: false, ok: true });
    expect((await m.svc.getState()).speakHint).toBe(false);
  });
});

describe('one-time migration: speaking is switched off for stored settings', () => {
  const oldSettings = JSON.stringify({ consent: 'granted', alwaysListen: true, cloudStt: true, cloudTts: true, speakAnswers: true, sensitivity: 4 });
  it('stored settings with speaking ON are reset to OFF once, with a notice; other settings stay', async () => {
    const m = make({ stored: oldSettings });
    const s = await m.svc.getState();
    expect(s).toMatchObject({ speakAnswers: false, cloudTts: false, sensitivity: 4, consent: 'granted', migrationNotice: 'Озвучка выключена по умолчанию, включить: Настройки → Голос' });
    expect(m.store.get('voice_speak_off_v7')).toBe('pending');
    expect(JSON.parse(m.store.get('voice_settings')!)).toMatchObject({ speakAnswers: false, cloudTts: false });
  });
  it('after the acknowledgement the notice is gone and a later choice of the owner is not reset again', async () => {
    const m = make({ stored: oldSettings });
    await m.svc.getState();
    await m.svc.ackMigration();
    expect((await m.svc.getState()).migrationNotice).toBeNull();
    await m.svc.setSettings({ speakAnswers: true });
    const again = make({ stored: m.store.get('voice_settings')!, migrated: true });
    expect(await again.svc.getState()).toMatchObject({ speakAnswers: true, migrationNotice: null });
  });
  it('the notice stays until acknowledged, across restarts', async () => {
    const m = make({ stored: oldSettings });
    await m.svc.getState();
    const again = make({ stored: m.store.get('voice_settings')!, migrated: false });
    again.store.set('voice_speak_off_v7', 'pending');
    expect((await again.svc.getState()).migrationNotice).not.toBeNull();
  });
  it('a fresh install has no notice and is marked as done', async () => {
    const m = make();
    expect((await m.svc.getState()).migrationNotice).toBeNull();
    expect(m.store.get('voice_speak_off_v7')).toBe('done');
  });
});

describe('the microphone listens only while the "Чат" tab is shown', () => {
  it('away: nothing is recognised or sent, the state says paused with the plain words; back: it resumes by itself', async () => {
    const m = await consented(make({ cloudTexts: ['раз'], localTexts: ['раз'] }));
    expect(await m.svc.getState()).toMatchObject({ listening: true, awayPaused: false });
    await m.svc.setPresence(false);
    const s = await m.svc.getState();
    expect(s).toMatchObject({ listening: false, awayPaused: true, muted: false, notice: 'Микрофон на паузе: откройте вкладку «Чат»' });
    await m.svc.handleUtterance(pcm);
    expect(m.fetchMock).not.toHaveBeenCalled();
    expect(m.commands).toEqual([]);
    await m.svc.setPresence(true);
    expect(await m.svc.getState()).toMatchObject({ listening: true, awayPaused: false });
    await m.svc.handleUtterance(pcm);
    expect(m.commands).toHaveLength(1);
  });
  it('an unfinished recognition and the queue are dropped when the owner leaves', async () => {
    let release: () => void = () => undefined;
    const m = await consented(make({ cloudTexts: ['один', 'два'] }));
    m.fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { release = () => resolve(groq('один')); }));
    const first = m.svc.handleUtterance(pcm);
    await m.svc.handleUtterance(pcm);
    await m.svc.setPresence(false);
    release();
    await first;
    expect(m.commands).toEqual([]);
    expect(m.fetchMock).toHaveBeenCalledTimes(1);
  });
  it('"Остановлено" and the owner\'s mute stay when the owner changes the tab: back in the chat the microphone does not wake up', async () => {
    const m = await consented(make());
    await m.svc.onKillStopped();
    await m.svc.setPresence(false);
    await m.svc.setPresence(true);
    expect(await m.svc.getState()).toMatchObject({ listening: false, muted: true });
    const n = make();
    await n.svc.setConsent(true);
    await n.svc.setMuted(true);
    await n.svc.setPresence(false);
    await n.svc.setPresence(true);
    expect((await n.svc.getState()).muted).toBe(true);
    expect((await n.svc.getState()).listening).toBe(false);
  });
  it('speech in progress: by default it goes on to the end of the answer; with "cut" it is stopped', async () => {
    const keep = await consented(make({ cloudTexts: ['привет'] }));
    await keep.svc.handleUtterance(pcm);
    await keep.svc.setPresence(false);
    expect(keep.stopSpeech).not.toHaveBeenCalled();
    await keep.svc.onAnswer({ text: 'Ответ.', private: false, ok: true });
    expect(keep.spoken).toHaveLength(1);
    const cut = await consented(make({ cloudTexts: ['привет'] }));
    await cut.svc.setSettings({ awayPolicy: 'cut' });
    await cut.svc.handleUtterance(pcm);
    await cut.svc.setPresence(false);
    expect(cut.stopSpeech).toHaveBeenCalled();
  });
});

describe('consent and defaults (rest)', () => {
  it('declined: stays off', async () => {
    const m = make();
    await m.svc.setConsent(false);
    expect(await m.svc.getState()).toMatchObject({ consent: 'declined', listening: false });
  });
  it('damaged stored settings: no consent, nothing listens', async () => {
    expect(await make({ stored: '{not json' }).svc.getState()).toMatchObject({ consent: 'unknown', listening: false });
  });
  it('no key and no local model: a clear message, the microphone is not opened', async () => {
    const m = make({ groqKey: false });
    m.local.isAvailable = async () => false;
    await m.svc.setConsent(true);
    const s = await m.svc.getState();
    expect(s.listening).toBe(false);
    expect(s.notice).toMatch(/ключа Groq/);
  });
  it('everything can be switched off in the settings', async () => {
    const m = await consented(make());
    await m.svc.setSettings({ alwaysListen: false });
    expect((await m.svc.getState()).listening).toBe(false);
  });
});

describe('recognition and commands', () => {
  it('recognised speech goes at once as a command with the private flag; the tone is OFF by default and plays at the chosen level', async () => {
    const m = await consented(make({ cloudTexts: ['Какая сегодня погода?', 'Ещё вопрос'] }));
    await m.svc.handleUtterance(pcm);
    expect(m.commands).toEqual([{ text: 'Какая сегодня погода?', private: false }]);
    expect(m.accepted).not.toHaveBeenCalled(); // default: no tone
    await m.svc.setSettings({ confirmSound: 'quiet' });
    await m.svc.handleUtterance(pcm);
    expect(m.accepted).toHaveBeenCalledTimes(1);
    expect(m.accepted).toHaveBeenCalledWith('quiet');
    await m.svc.setMuted(true);
    await m.svc.setMuted(false); // "Продолжить слушать": no tone
    expect(m.accepted).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(m.log)).not.toContain('погода');
  });
  it('empty and invented results are dropped and are not commands', async () => {
    const m = await consented(make({ cloudTexts: ['', 'Продолжение следует...', 'э', 'Субтитры сделал DimaTorzok'] }));
    for (let i = 0; i < 4; i++) await m.svc.handleUtterance(pcm);
    expect(m.commands).toEqual([]);
  });
  it('private mode: no audio to the cloud, local recognition, command marked private', async () => {
    const m = await consented(make({ priv: true, localTexts: ['секретная команда'] }));
    await m.svc.handleUtterance(pcm);
    expect(m.fetchMock).not.toHaveBeenCalled();
    expect(m.commands).toEqual([{ text: 'секретная команда', private: true }]);
    expect(JSON.stringify(m.log)).not.toContain('секретная');
  });
  it('"Облако" off: local only, no network', async () => {
    const m = await consented(make({ localTexts: ['привет'] }));
    await m.svc.setSettings({ cloudStt: false });
    await m.svc.handleUtterance(pcm);
    expect(m.fetchMock).not.toHaveBeenCalled();
    expect(m.commands).toHaveLength(1);
  });
  it('"Остановлено": nothing is recognised or sent, even a late utterance', async () => {
    const m = await consented(make({ cloudTexts: ['открой'] }));
    m.setStopped(true);
    await m.svc.handleUtterance(pcm);
    expect(m.fetchMock).not.toHaveBeenCalled();
    expect(m.commands).toEqual([]);
  });
  it('a cloud error or 429 falls back to the local recogniser', async () => {
    const m = await consented(make({ cloudFail: true, localTexts: ['запасной текст'] }));
    await m.svc.handleUtterance(pcm);
    expect(m.commands).toEqual([{ text: 'запасной текст', private: false }]);
    expect((await m.svc.getState()).notice).toMatch(/на этом компьютере/);
  });
  it('limits fuse: after a run of empty results recognition pauses with a note, and no more requests go out', async () => {
    const m = await consented(make({ cloudTexts: ['', '', ''] }));
    for (let i = 0; i < 3; i++) await m.svc.handleUtterance(pcm);
    const s = await m.svc.getState();
    expect(s.pausedUntil).not.toBeNull();
    expect(s.notice).toMatch(/Пауза/);
    const calls = m.fetchMock.mock.calls.length;
    await m.svc.handleUtterance(pcm);
    expect(m.fetchMock.mock.calls.length).toBe(calls);
  });
  it('audio that is not valid PCM is ignored', async () => {
    const m = await consented(make({ cloudTexts: ['х'] }));
    await m.svc.handleUtterance(new Uint8Array(3));
    expect(m.fetchMock).not.toHaveBeenCalled();
  });
});

describe('speaking, muting, stop', () => {
  it('while Magnus speaks the microphone is deaf (no headphones): utterances are not recognised', async () => {
    const m = await consented(make({ cloudTexts: ['что-то'], speaking: true }));
    await m.svc.handleUtterance(pcm);
    expect(m.fetchMock).not.toHaveBeenCalled();
  });
  it('the word "стоп" (a short probe while speaking) cuts the speech and is not a command', async () => {
    const m = await consented(make({ cloudTexts: ['Стоп.'], speaking: true }));
    await m.svc.handleUtterance(pcm, true);
    expect(m.tts.stop).toHaveBeenCalled();
    expect(m.stopSpeech).toHaveBeenCalled();
    expect(m.commands).toEqual([]);
  });
  it('a probe that is not "стоп" does nothing; a probe outside of speech is ignored', async () => {
    const m = await consented(make({ cloudTexts: ['Давай поговорим'], speaking: true }));
    await m.svc.handleUtterance(pcm, true);
    expect(m.commands).toEqual([]);
    expect(m.tts.stop).not.toHaveBeenCalled();
    m.setTtsActive(false);
    await m.svc.handleUtterance(pcm, true);
    expect(m.fetchMock).toHaveBeenCalledTimes(1);
  });
  it('headphones mode: the owner talks over Magnus, speech is cut and the new command goes on', async () => {
    const m = await consented(make({ cloudTexts: ['Нет, сделай другое'], speaking: true }));
    await m.svc.setSettings({ headphones: true });
    await m.svc.handleUtterance(pcm);
    expect(m.tts.stop).toHaveBeenCalled();
    expect(m.commands).toEqual([{ text: 'Нет, сделай другое', private: false }]);
  });
  it('"Остановить всё": speech cut, microphone off and it stays off until "Продолжить слушать"', async () => {
    const m = await consented(make({ cloudTexts: ['команда'] }));
    m.setStopped(true);
    await m.svc.onKillStopped();
    expect(m.stopSpeech).toHaveBeenCalled();
    m.setStopped(false); // "Продолжить" of the app
    expect(await m.svc.getState()).toMatchObject({ listening: false, muted: true });
    await m.svc.handleUtterance(pcm);
    expect(m.fetchMock).not.toHaveBeenCalled();
    await m.svc.setMuted(false);
    expect((await m.svc.getState()).listening).toBe(true);
  });
  it('cannot un-mute while stopped', async () => {
    const m = await consented(make());
    m.setStopped(true);
    await m.svc.onKillStopped();
    await expect(m.svc.setMuted(false)).rejects.toThrow(/Остановлено/);
  });
  it('the hotkey mute toggles', async () => {
    const m = await consented(make());
    await m.svc.toggleMute();
    expect((await m.svc.getState()).listening).toBe(false);
    await m.svc.toggleMute();
    expect((await m.svc.getState()).listening).toBe(true);
  });
});

describe('answers are spoken', () => {
  it('only the answer to a voice command is spoken, in the cloud for a normal request', async () => {
    const m = await consented(make({ cloudTexts: ['Скажи привет'] }));
    await m.svc.onAnswer({ text: 'не голосовой', private: false, ok: true });
    expect(m.spoken).toEqual([]);
    await m.svc.handleUtterance(pcm);
    await m.svc.onAnswer({ text: 'Привет!', private: false, ok: true });
    expect(m.spoken).toEqual([{ text: 'Привет!', allowCloud: true }]);
    await m.svc.onAnswer({ text: 'второй', private: false, ok: true });
    expect(m.spoken).toHaveLength(1);
  });
  it('a private answer is not spoken (quiet setting) and never reaches the cloud voice even when the setting is off', async () => {
    const m = await consented(make({ priv: true, localTexts: ['тайна', 'тайна два'] }));
    await m.svc.handleUtterance(pcm);
    await m.svc.onAnswer({ text: 'Приватный ответ', private: true, ok: true });
    expect(m.spoken).toEqual([]);
    await m.svc.setSettings({ quietPrivateTts: false });
    await m.svc.handleUtterance(pcm);
    await m.svc.onAnswer({ text: 'Приватный ответ', private: true, ok: true });
    expect(m.spoken).toEqual([{ text: 'Приватный ответ', allowCloud: false }]);
  });
  it('"Облако" off: the answer is spoken without the cloud', async () => {
    const m = await consented(make({ cloudTexts: ['привет'] }));
    await m.svc.setSettings({ cloudTts: false });
    await m.svc.handleUtterance(pcm);
    await m.svc.onAnswer({ text: 'Ответ', private: false, ok: true });
    expect(m.spoken[0]!.allowCloud).toBe(false);
  });
  it('a failed or stopped answer is not spoken', async () => {
    const m = await consented(make({ cloudTexts: ['привет'] }));
    await m.svc.handleUtterance(pcm);
    await m.svc.onAnswer({ text: 'Ошибка', private: false, ok: false });
    expect(m.spoken).toEqual([]);
  });
});

describe('streamed answer: speaking starts with the first complete sentence', () => {
  it('the first sentence is spoken while the model still writes; the rest follows; the end flushes', async () => {
    const m = await consented(make({ cloudTexts: ['Который час'] }));
    await m.svc.handleUtterance(pcm);
    m.svc.onDelta('Сейчас пять ');
    expect(m.spoken).toEqual([]);
    m.svc.onDelta('часов. Но это ');
    expect(m.spoken).toEqual([{ text: 'Сейчас пять часов.', allowCloud: true }]);
    m.svc.onDelta('не точно.');
    await m.svc.onAnswer({ text: 'Сейчас пять часов. Но это не точно.', private: false, ok: true });
    expect(m.spoken).toEqual([{ text: 'Сейчас пять часов. Но это не точно.', allowCloud: true }]);
    expect(m.tts.begin).toHaveBeenCalledTimes(1);
  });
  it('a private answer is spoken (if at all) without the cloud, sentence by sentence', async () => {
    const m = await consented(make({ priv: true, localTexts: ['тайна'] }));
    await m.svc.setSettings({ quietPrivateTts: false });
    await m.svc.handleUtterance(pcm);
    m.svc.onDelta('Секрет номер один. Второй ');
    await m.svc.onAnswer({ text: 'Секрет номер один. Второй секрет.', private: true, ok: true });
    expect(m.spoken.every((s) => s.allowCloud === false)).toBe(true);
    expect(m.fetchMock).not.toHaveBeenCalled();
  });
  it('a quiet private answer never opens a speaking session', async () => {
    const m = await consented(make({ priv: true, localTexts: ['тайна'] }));
    await m.svc.handleUtterance(pcm);
    m.svc.onDelta('Секрет номер один. Второй секрет. ');
    await m.svc.onAnswer({ text: 'Секрет номер один. Второй секрет.', private: true, ok: true });
    expect(m.tts.begin).not.toHaveBeenCalled();
    expect(m.spoken).toEqual([]);
  });
  it('"стоп" mid-answer: the speech is cut and the rest of the answer is not spoken', async () => {
    const m = await consented(make({ cloudTexts: ['Расскажи', 'Стоп'] }));
    await m.svc.handleUtterance(pcm);
    m.svc.onDelta('Первое предложение. Второе ');
    m.setTtsActive(true);
    await m.svc.handleUtterance(pcm, true);
    expect(m.aborted).toHaveBeenCalled();
    expect(m.stopSpeech).toHaveBeenCalled();
    m.svc.onDelta('предложение. Третье предложение. ');
    await m.svc.onAnswer({ text: 'Первое предложение. Второе предложение. Третье предложение.', private: false, ok: true });
    expect(m.spoken).toEqual([{ text: 'Первое предложение.', allowCloud: true }]);
  });
  it('"Остановить всё" mid-answer: speech cut, later text is not spoken, nothing is sent', async () => {
    const m = await consented(make({ cloudTexts: ['Расскажи'] }));
    await m.svc.handleUtterance(pcm);
    m.svc.onDelta('Первое. Второе ');
    m.setStopped(true);
    await m.svc.onKillStopped();
    expect(m.aborted).toHaveBeenCalled();
    m.svc.onDelta('предложение. Третье. ');
    await m.svc.onAnswer({ text: 'x', private: false, ok: true });
    expect(m.spoken).toHaveLength(1);
    expect(m.fetchMock).toHaveBeenCalledTimes(1); // only the recognition that was sent before the stop
  });
  it('a failed answer aborts what was started', async () => {
    const m = await consented(make({ cloudTexts: ['Расскажи'] }));
    await m.svc.handleUtterance(pcm);
    m.svc.onDelta('Первое предложение. Второе ');
    await m.svc.onAnswer({ text: 'Ошибка', private: false, ok: false });
    expect(m.aborted).toHaveBeenCalled();
  });
  it('deltas that do not belong to a voice request are ignored', async () => {
    const m = await consented(make());
    m.svc.onDelta('Первое. Второе. ');
    expect(m.tts.begin).not.toHaveBeenCalled();
  });
  it('"Облако" off: the session is opened without the cloud', async () => {
    const m = await consented(make({ cloudTexts: ['привет'] }));
    await m.svc.setSettings({ cloudTts: false });
    await m.svc.handleUtterance(pcm);
    m.svc.onDelta('Первое предложение. Второе ');
    expect(m.spoken[0]!.allowCloud).toBe(false);
  });
});

describe('timings and warm-up', () => {
  it('every voice exchange gets numbers by stage in the journal (no text, no audio) and a summary', async () => {
    const m = await consented(make({ cloudTexts: ['Какая погода сегодня'] }));
    m.setClock(1000);
    await m.svc.handleUtterance(pcm);
    m.setClock(1300); // the model answered 300 ms after the request
    m.svc.onDelta('Тепло. ');
    m.setClock(1350);
    m.sessionHooks[0]!.onRequest?.();
    m.setClock(1700);
    m.sessionHooks[0]!.onFirstSound?.('gemini');
    m.setClock(1760);
    await m.svc.setPlayback(true);
    const row = m.log.find((l) => l.tool === 'voice:timing')!.args as Record<string, unknown>;
    expect(row).toMatchObject({ vad: 450, model: 300, sentence: 0, tts: 350, play: 60, ttsEngine: 'gemini', sttEngine: 'groq' });
    expect(row['total']).toBe(1760 - 1000 + 450);
    const sum = m.svc.getTiming();
    expect(sum.count).toBe(1);
    expect(sum.median.total).toBe(1210);
    expect(JSON.stringify(m.log)).not.toContain('погода');
  });
  it('the pause that closes a phrase follows the setting (450 fast, 700 reliable)', async () => {
    const m = await consented(make({ cloudTexts: ['а раз', 'и два'] }));
    expect((await m.svc.getState()).responseSpeed).toBe('fast');
    await m.svc.setSettings({ responseSpeed: 'reliable' });
    await m.svc.handleUtterance(pcm);
    m.svc.onDelta('Раз. ');
    m.sessionHooks[0]!.onFirstSound?.('windows');
    await m.svc.setPlayback(true);
    expect((m.log.find((l) => l.tool === 'voice:timing')!.args as { vad: number }).vad).toBe(700);
  });
  it('defaults: short voice answers on, tempo a little faster than normal', async () => {
    const m = await consented(make());
    expect(m.svc.wantsShortAnswers()).toBe(true);
    expect(await m.svc.getState()).toMatchObject({ tempo: 1.1, shortAnswers: true });
    await m.svc.setSettings({ shortAnswers: false });
    expect(m.svc.wantsShortAnswers()).toBe(false);
  });
  it('the reactions are warmed up once after the consent, only when the cloud voice is on', async () => {
    const m = make();
    await m.svc.setConsent(true);
    await m.svc.getState();
    expect(m.tts.prewarm).not.toHaveBeenCalled();
    await m.svc.setSettings({ speakAnswers: true, cloudTts: true });
    await m.svc.getState();
    expect(m.tts.prewarm).toHaveBeenCalledTimes(1);
    const off = make();
    await off.svc.setConsent(false);
    await off.svc.getState();
    expect(off.tts.prewarm).not.toHaveBeenCalled();
    const noCloud = make();
    await noCloud.svc.setConsent(true);
    await noCloud.svc.setSettings({ cloudTts: false });
    noCloud.tts.prewarm.mockClear();
    await noCloud.svc.getState();
    expect(noCloud.tts.prewarm).not.toHaveBeenCalled();
  });
  it('tempo and the other new settings are validated in the stored copy too (damaged value = default)', async () => {
    const m = make({ stored: JSON.stringify({ consent: 'granted', tempo: 99, responseSpeed: 'x', shortAnswers: 'no' }) });
    expect(await m.svc.getState()).toMatchObject({ tempo: 1.1, responseSpeed: 'fast', shortAnswers: true });
  });
});

describe('why the cloud voice is not used (indicator) and the check button', () => {
  const answer = async (m: ReturnType<typeof make>) => {
    await m.svc.handleUtterance(pcm);
    m.svc.onDelta('Первое предложение. Второе ');
  };
  it('a real failure of the cloud voice is shown in the state until the next success', async () => {
    const m = await consented(make({ cloudTexts: ['привет'] }));
    expect((await m.svc.getState()).ttsFallback).toBeNull();
    await answer(m);
    m.sessionHooks[0]!.onFallback?.('Сеть: Нет соединения с Gemini');
    expect((await m.svc.getState()).ttsFallback).toBe('Сеть: Нет соединения с Gemini');
    m.sessionHooks[0]!.onFirstSound?.('gemini');
    expect((await m.svc.getState()).ttsFallback).toBeNull();
  });
  it('the choice of the owner (reason undefined) is not a problem; with the cloud voice off nothing is shown', async () => {
    const m = await consented(make({ cloudTexts: ['привет'] }));
    await answer(m);
    m.sessionHooks[0]!.onFallback?.(undefined);
    expect((await m.svc.getState()).ttsFallback).toBeNull();
    m.sessionHooks[0]!.onFallback?.('Ключ: нет ключа Gemini');
    await m.svc.setSettings({ cloudTts: false });
    expect((await m.svc.getState()).ttsFallback).toBeNull();
  });
  it('a failed warm-up shows its reason at once', async () => {
    const m = make();
    m.tts.prewarm.mockResolvedValueOnce('Ключ: нет ключа Gemini (раздел «Модели и ключи»)');
    await m.svc.setConsent(true);
    await m.svc.setSettings({ speakAnswers: true, cloudTts: true });
    await new Promise((r) => setTimeout(r, 0));
    expect((await m.svc.getState()).ttsFallback).toMatch(/нет ключа Gemini/);
  });
  it('the check button asks the voice service, journals only counts, and shows the result as the state', async () => {
    const m = await consented(make());
    const r = await m.svc.checkTts();
    expect(r.ok).toBe(false);
    expect(m.tts.check).toHaveBeenCalledWith(expect.objectContaining({ voice: 'Charon', style: expect.any(String), tempo: 1.1, provider: 'gemini' }));
    expect(m.log.find((l) => l.tool === 'voice:tts_check')!.args).toEqual({ ok: false, routes: 1, working: null });
    expect((await m.svc.getState()).ttsFallback).toBe('Сеть: Нет соединения');
    m.tts.check.mockResolvedValueOnce({ ok: true, viaProxy: false, rows: [], working: 'm', summary: 'Работает: m' });
    await m.svc.checkTts();
    expect((await m.svc.getState()).ttsFallback).toBeNull();
  });
  it('"Остановлено": the check sends nothing', async () => {
    const m = await consented(make());
    m.setStopped(true);
    await expect(m.svc.checkTts()).rejects.toThrow(/Остановлено/);
    expect(m.tts.check).not.toHaveBeenCalled();
  });
});
