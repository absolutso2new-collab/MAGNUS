// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useVoice } from '../../src/app/renderer/useVoice.js';
import type { MagnusBridge } from '../../src/app/shared/chat.js';
import { DEFAULT_VOICE_SETTINGS, type VoiceState } from '../../src/app/shared/voice.js';

afterEach(cleanup);

const STATE: VoiceState = { ...DEFAULT_VOICE_SETTINGS, consent: 'granted', listening: false, muted: false, phase: 'waiting', localReady: true, groqKey: true, geminiKey: true, ttsKeys: { gemini: true, openai: false, elevenlabs: false, yandex: false }, pausedUntil: null, ttsFallback: null, ttsToday: { cloud: 0, fallback: 0 }, notice: null, awayPaused: false, migrationNotice: null, speakHint: false, speakAnswers: true, cloudTts: true };

async function setup(initial: Partial<VoiceState> = {}) {
  let pushState: (s: VoiceState) => void = () => undefined;
  const handlers: Record<string, (...a: any[]) => void> = {};
  const bridge = {
    getVoiceState: vi.fn(async () => ({ ok: true, data: { ...STATE, ...initial } })),
    onVoiceState: (l: (s: VoiceState) => void) => {
      pushState = l;
      return () => undefined;
    },
    onVoiceAudio: (l: any) => ((handlers['audio'] = l), () => undefined),
    onVoiceSay: (l: any) => ((handlers['say'] = l), () => undefined),
    onVoiceAccepted: (l: any) => ((handlers['accepted'] = l), () => undefined),
    onVoiceStop: (l: any) => ((handlers['stop'] = l), () => undefined),
    setVoiceConsent: vi.fn(async (i: { value: boolean }) => ({ ok: true, data: { ...STATE, consent: i.value ? 'granted' : 'declined' } })),
    setVoiceSettings: vi.fn(async (p: object) => ({ ok: true, data: { ...STATE, ...p } })),
    setVoiceMuted: vi.fn(async (i: { value: boolean }) => ({ ok: true, data: { ...STATE, muted: i.value } })),
    setVoicePlayback: vi.fn(async () => ({ ok: true, data: {} })),
    stopVoiceSpeech: vi.fn(async () => ({ ok: true, data: {} })),
    sendVoiceUtterance: vi.fn(async () => ({ ok: true, data: {} })),
  };
  const stop = vi.fn();
  let options: any;
  const start = vi.fn(async (_deps: unknown, o: unknown) => {
    options = o;
    return { stop };
  });
  const player = { enqueue: vi.fn(), say: vi.fn(), tone: vi.fn(), stop: vi.fn(), playing: false };
  const playerDeps = vi.fn(() => ({ createContext: () => ({}) as never }));
  const hook = renderHook((p: { phase: 'idle' | 'stopped' }) => useVoice(bridge as unknown as MagnusBridge, { phase: p.phase, private: false } as never, { start, micDeps: () => ({}) as never, playerDeps }), { initialProps: { phase: 'idle' as 'idle' | 'stopped' } });
  await act(async () => undefined);
  return { bridge, hook, start, stop, handlers, player, push: (s: Partial<VoiceState>) => act(() => pushState({ ...STATE, ...s })), opts: () => options };
}

describe('useVoice: microphone', () => {
  it('does not take the microphone before the consent / while main says not listening', async () => {
    const f = await setup({ consent: 'unknown' });
    await waitFor(() => expect(f.hook.result.current.loaded).toBe(true));
    expect(f.start).not.toHaveBeenCalled();
    expect(f.hook.result.current.capturing).toBe(false);
  });

  it('takes the microphone when main says listening, hands utterances (and probes) to main, with the settings read live', async () => {
    const f = await setup();
    await f.push({ listening: true, sensitivity: 4 });
    await waitFor(() => expect(f.start).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(f.hook.result.current.capturing).toBe(true));
    const pcm = new Uint8Array(3200);
    f.opts().onUtterance(pcm, false);
    f.opts().onUtterance(pcm, true);
    expect(f.bridge.sendVoiceUtterance).toHaveBeenNthCalledWith(1, pcm, false);
    expect(f.bridge.sendVoiceUtterance).toHaveBeenNthCalledWith(2, pcm, true);
    expect(f.opts().sensitivity()).toBe(4);
    await f.push({ listening: true, sensitivity: 2 });
    expect(f.opts().sensitivity()).toBe(2);
  });

  it('releases the microphone when main says not listening (mute, off, kill)', async () => {
    const f = await setup();
    await f.push({ listening: true });
    await waitFor(() => expect(f.hook.result.current.capturing).toBe(true));
    await f.push({ listening: false, muted: true });
    expect(f.stop).toHaveBeenCalled();
    await waitFor(() => expect(f.hook.result.current.capturing).toBe(false));
  });

  it('"Остановлено" releases it even if main has not said so yet', async () => {
    const f = await setup();
    await f.push({ listening: true });
    await waitFor(() => expect(f.hook.result.current.capturing).toBe(true));
    f.hook.rerender({ phase: 'stopped' });
    expect(f.stop).toHaveBeenCalled();
  });

  it('a refused microphone shows the reason in plain words and does not crash', async () => {
    const f = await setup();
    f.start.mockRejectedValueOnce(Object.assign(new Error('x'), { name: 'NotFoundError' }));
    await f.push({ listening: true });
    await waitFor(() => expect(f.hook.result.current.error).toBe('Микрофон не найден.'));
  });
});

describe('useVoice: state and commands', () => {
  it('shows "Слышу" while a recording is in progress, otherwise what main says', async () => {
    const f = await setup();
    await f.push({ listening: true });
    await waitFor(() => expect(f.start).toHaveBeenCalled());
    expect(f.hook.result.current.phaseText).toBe('Жду голос');
    act(() => f.opts().onHearing(true));
    expect(f.hook.result.current.phaseText).toBe('Слышу');
    act(() => f.opts().onHearing(false));
    await f.push({ listening: true, phase: 'recognizing' });
    expect(f.hook.result.current.phaseText).toBe('Распознаю');
    await f.push({ listening: true, phase: 'thinking' });
    expect(f.hook.result.current.phaseText).toBe('Думаю');
    await f.push({ listening: true, phase: 'speaking' });
    expect(f.hook.result.current.phaseText).toBe('Говорю');
  });

  it('barge-in (headphones) cuts the sound here and tells main', async () => {
    const f = await setup();
    await f.push({ listening: true, headphones: true });
    await waitFor(() => expect(f.start).toHaveBeenCalled());
    f.opts().onBargeIn();
    expect(f.bridge.stopVoiceSpeech).toHaveBeenCalled();
  });

  it('consent, settings and mute go through main and update the state', async () => {
    const f = await setup({ consent: 'unknown' });
    await act(async () => void (await f.hook.result.current.setConsent(true)));
    expect(f.bridge.setVoiceConsent).toHaveBeenCalledWith({ value: true });
    expect(f.hook.result.current.state.consent).toBe('granted');
    await act(async () => void (await f.hook.result.current.setSettings({ cloudStt: false })));
    expect(f.bridge.setVoiceSettings).toHaveBeenCalledWith({ cloudStt: false });
    await act(async () => void (await f.hook.result.current.setMuted(true)));
    expect(f.hook.result.current.state.muted).toBe(true);
  });

  it('an error from main is shown, not thrown', async () => {
    const f = await setup();
    f.bridge.setVoiceMuted.mockResolvedValueOnce({ ok: false, error: 'Всё остановлено' } as never);
    await act(async () => void (await f.hook.result.current.setMuted(false)));
    expect(f.hook.result.current.error).toBe('Всё остановлено');
  });
});
