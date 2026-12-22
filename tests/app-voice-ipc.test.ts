import { describe, expect, it, vi } from 'vitest';
import { CH, INVOKE_CHANNELS } from '../src/app/shared/channels.js';
import { registerIpc } from '../src/app/main/ipc.js';

const WIN = { id: 'win' };
const good = { sender: WIN, senderFrame: { url: 'magnus://app/index.html', parent: null } };
const evil = [
  { name: 'foreign origin', event: { sender: WIN, senderFrame: { url: 'https://evil.example/', parent: null } } },
  { name: 'sub frame', event: { sender: WIN, senderFrame: { url: 'magnus://app/index.html', parent: {} } } },
  { name: 'another window', event: { sender: { id: 'other' }, senderFrame: { url: 'magnus://app/index.html', parent: null } } },
  { name: 'no frame', event: { sender: WIN, senderFrame: null } },
];

function setup() {
  const handlers = new Map<string, (e: any, payload: unknown) => Promise<any>>();
  const state = { consent: 'granted', listening: true };
  const voice = {
    getState: vi.fn(async () => state),
    setConsent: vi.fn(async () => state),
    setSettings: vi.fn(async () => state),
    setMuted: vi.fn(async () => state),
    setPlayback: vi.fn(async () => undefined),
    stopSpeech: vi.fn(() => undefined),
    handleUtterance: vi.fn(async () => undefined),
    checkTts: vi.fn(async () => ({ ok: true, rows: [] })),
    getTiming: vi.fn(() => ({ count: 0, median: {}, last: [] })),
  };

  registerIpc({
    ipcMain: { handle: (ch: string, fn: any) => void handlers.set(ch, fn) },
    trust: { getWebContents: () => WIN, origins: ['magnus://app'] },
    log: { error: vi.fn() },
    chat: { send: vi.fn(), stop: vi.fn(), history: vi.fn(), newDialog: vi.fn(), state: vi.fn() } as never,
    openExternal: vi.fn() as never,
    settings: { getPrivate: vi.fn(), setPrivate: vi.fn() } as never,
    approvalWindow: { show: vi.fn() },
    permissions: { state: vi.fn(), set: vi.fn() } as never,
    limits: { panel: vi.fn(), set: vi.fn(), setProviderOrder: vi.fn() } as never,
    kill: { state: vi.fn(), kill: vi.fn(), resume: vi.fn(), retryHotkey: vi.fn(), continueWithoutHotkey: vi.fn() } as never,
    connections: { panel: vi.fn(), set: vi.fn(), remove: vi.fn(), probe: vi.fn() } as never,
    logs: { list: vi.fn(), read: vi.fn() } as never,
    access: { state: vi.fn(), stop: vi.fn() } as never,
    accessWindow: { show: vi.fn() },
    memory: {} as never,
    consent: {} as never,
    usage: {} as never,
    models: {} as never,
    autostart: {} as never,
    voice: voice as never,
  });

  return { handlers, voice, state };
}

const ALL = [CH.voiceTtsCheck, CH.voiceTimingGet, CH.voiceGet, CH.voiceConsentSet, CH.voiceSettingsSet, CH.voiceMuteSet, CH.voicePlayback, CH.voiceStopSpeech, CH.voiceUtterance];

describe('the voice IPC channels', () => {
  it('are all in the closed list of invoke channels for the chat window', () => {
    for (const ch of ALL) expect(INVOKE_CHANNELS as readonly string[]).toContain(ch);
  });

  it('voiceGet returns the state from the voice service', async () => {
    const { handlers, voice, state } = setup();
    expect(await handlers.get(CH.voiceGet)!(good, {})).toEqual({ ok: true, data: state });
    expect(voice.getState).toHaveBeenCalled();
  });

  it('consent, mute and playback validate the input', async () => {
    const { handlers, voice } = setup();
    expect((await handlers.get(CH.voiceConsentSet)!(good, { value: true })).ok).toBe(true);
    expect(voice.setConsent).toHaveBeenCalledWith(true);
    expect((await handlers.get(CH.voiceMuteSet)!(good, { value: true })).ok).toBe(true);
    expect(voice.setMuted).toHaveBeenCalledWith(true);
    expect((await handlers.get(CH.voicePlayback)!(good, { playing: true })).ok).toBe(true);
    expect(voice.setPlayback).toHaveBeenCalledWith(true);
    for (const ch of [CH.voiceConsentSet, CH.voiceMuteSet]) {
      expect((await handlers.get(ch)!(good, { value: 'yes' })).ok).toBe(false);
      expect((await handlers.get(ch)!(good, {})).ok).toBe(false);
    }
    expect((await handlers.get(CH.voicePlayback)!(good, { playing: 1 })).ok).toBe(false);
  });

  it('settings accept only known fields in their ranges', async () => {
    const { handlers, voice } = setup();
    expect((await handlers.get(CH.voiceSettingsSet)!(good, { cloudStt: false, sensitivity: 4, voice: 'Orus', tempo: 1.2, responseSpeed: 'reliable' as const, shortAnswers: false })).ok).toBe(true);
    expect(voice.setSettings).toHaveBeenCalledWith({ cloudStt: false, sensitivity: 4, voice: 'Orus', tempo: 1.2, responseSpeed: 'reliable', shortAnswers: false });
    voice.setSettings.mockClear();
    for (const bad of [{ sensitivity: 9 }, { sensitivity: 2.5 }, { voice: 'Nobody' }, { tempo: 5 }, { tempo: 0.5 }, { responseSpeed: 'turbo' }, { shortAnswers: 1 }, { style: 'x'.repeat(201) }, { cloudTts: 'yes' }, { extra: true }]) {
      expect((await handlers.get(CH.voiceSettingsSet)!(good, bad)).ok, JSON.stringify(bad)).toBe(false);
    }
    expect(voice.setSettings).not.toHaveBeenCalled();
  });

  for (const { name, event } of evil) {
    it(`rejects unauthorized call from ${name}`, async () => {
      const { handlers, voice } = setup();
      const payloads: Record<string, unknown> = {
        [CH.voiceGet]: {},
        [CH.voiceTimingGet]: {},
        [CH.voiceTtsCheck]: {},
        [CH.voiceConsentSet]: { value: true },
        [CH.voiceSettingsSet]: { cloudStt: false },
        [CH.voiceMuteSet]: { value: false },
        [CH.voicePlayback]: { playing: true },
        [CH.voiceStopSpeech]: {},
        [CH.voiceUtterance]: { pcm: new Uint8Array(4) },
      };
      for (const ch of ALL) expect((await handlers.get(ch)!(event, payloads[ch])).ok, ch).toBe(false);
      for (const fn of Object.values(voice)) expect(fn).not.toHaveBeenCalled();
    });
  }

  it('the timing summary is read through its own channel, with an empty request only', async () => {
    const { handlers, voice } = setup();
    expect(await handlers.get(CH.voiceTimingGet)!(good, {})).toEqual({ ok: true, data: { count: 0, median: {}, last: [] } });
    expect(voice.getTiming).toHaveBeenCalled();
    expect((await handlers.get(CH.voiceTimingGet)!(good, { x: 1 })).ok).toBe(false);
  });

  it('the Gemini voice check has its own channel and takes no input', async () => {
    const { handlers, voice } = setup();
    expect((await handlers.get(CH.voiceTtsCheck)!(good, {})).ok).toBe(true);
    expect(voice.checkTts).toHaveBeenCalledTimes(1);
    expect((await handlers.get(CH.voiceTtsCheck)!(good, { text: 'x' })).ok).toBe(false);
    expect(voice.checkTts).toHaveBeenCalledTimes(1);
  });

  it('the utterance channel passes valid audio (and the probe flag) to the service', async () => {
    const { handlers, voice } = setup();
    const pcm = new Uint8Array(3200);
    expect((await handlers.get(CH.voiceUtterance)!(good, { pcm })).ok).toBe(true);
    expect(voice.handleUtterance).toHaveBeenCalledWith(pcm, false);
    expect((await handlers.get(CH.voiceUtterance)!(good, { pcm, probe: true })).ok).toBe(true);
    expect(voice.handleUtterance).toHaveBeenLastCalledWith(pcm, true);
  });

  it('the utterance channel refuses anything that is not valid audio', async () => {
    const { handlers, voice } = setup();
    for (const payload of [{}, { pcm: new Uint8Array(0) }, { pcm: new Uint8Array(3) }, { pcm: new Uint8Array(2_000_000) }, { pcm: 'x' }, { pcm: [1, 2] }, { pcm: new Uint8Array(4), extra: 1 }, undefined]) {
      expect((await handlers.get(CH.voiceUtterance)!(good, payload)).ok, String(payload && Object.keys(payload))).toBe(false);
    }
    expect(voice.handleUtterance).not.toHaveBeenCalled();
  });
});
