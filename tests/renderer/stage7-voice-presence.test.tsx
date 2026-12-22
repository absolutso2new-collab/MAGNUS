// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useVoice } from '../../src/app/renderer/useVoice.js';
import { voicePill } from '../../src/app/renderer/voice-pill.js';
import type { MagnusBridge } from '../../src/app/shared/chat.js';
import { DEFAULT_VOICE_SETTINGS, type VoiceState } from '../../src/app/shared/voice.js';

afterEach(cleanup);

const STATE: VoiceState = { ...DEFAULT_VOICE_SETTINGS, consent: 'granted', listening: true, muted: false, phase: 'waiting', localReady: true, groqKey: true, geminiKey: true, ttsKeys: { gemini: true, openai: false, elevenlabs: false, yandex: false }, pausedUntil: null, ttsFallback: null, ttsToday: { cloud: 0, fallback: 0 }, notice: null, awayPaused: false, migrationNotice: null, speakHint: false };

async function setup(chatShown: boolean) {
  const bridge = {
    getVoiceState: vi.fn(async () => ({ ok: true, data: STATE })),
    onVoiceState: () => () => undefined,
    onVoiceAudio: () => () => undefined,
    onVoiceSay: () => () => undefined,
    onVoiceAccepted: () => () => undefined,
    onVoiceStop: () => () => undefined,
    setVoicePresence: vi.fn(async (i: { chatVisible: boolean }) => ({ ok: true, data: { ...STATE, listening: i.chatVisible, awayPaused: !i.chatVisible } })),
    setVoicePlayback: vi.fn(async () => ({ ok: true, data: {} })),
    stopVoiceSpeech: vi.fn(async () => ({ ok: true, data: {} })),
    sendVoiceUtterance: vi.fn(async () => ({ ok: true, data: {} })),
  };
  const stop = vi.fn();
  const start = vi.fn(async () => ({ stop }));
  const hook = renderHook((p: { shown: boolean }) => useVoice(bridge as unknown as MagnusBridge, { phase: 'idle', private: false } as never, { start, micDeps: () => ({}) as never, playerDeps: () => ({ createContext: () => ({}) as never }) }, p.shown), { initialProps: { shown: chatShown } });
  await act(async () => undefined);
  return { bridge, hook, start, stop };
}

describe('the microphone follows the "Чат" tab', () => {
  it('in the chat: main is told, the microphone is taken', async () => {
    const f = await setup(true);
    await waitFor(() => expect(f.start).toHaveBeenCalledTimes(1));
    expect(f.bridge.setVoicePresence).toHaveBeenCalledWith({ chatVisible: true });
  });
  it('another tab: the recording is released at once (without waiting for main) and main is told', async () => {
    const f = await setup(true);
    await waitFor(() => expect(f.hook.result.current.capturing).toBe(true));
    f.hook.rerender({ shown: false });
    await waitFor(() => expect(f.stop).toHaveBeenCalled());
    await waitFor(() => expect(f.bridge.setVoicePresence).toHaveBeenLastCalledWith({ chatVisible: false }));
    expect(f.hook.result.current.capturing).toBe(false);
    expect(f.hook.result.current.present).toBe(false);
  });
  it('back to the chat: the microphone is taken again by itself', async () => {
    const f = await setup(true);
    await waitFor(() => expect(f.start).toHaveBeenCalledTimes(1));
    f.hook.rerender({ shown: false });
    await waitFor(() => expect(f.stop).toHaveBeenCalled());
    f.hook.rerender({ shown: true });
    await waitFor(() => expect(f.bridge.setVoicePresence).toHaveBeenLastCalledWith({ chatVisible: true }));
    await waitFor(() => expect(f.start).toHaveBeenCalledTimes(2));
  });
  it('a hidden or minimised window counts as away', async () => {
    const f = await setup(true);
    await waitFor(() => expect(f.hook.result.current.capturing).toBe(true));
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    await waitFor(() => expect(f.bridge.setVoicePresence).toHaveBeenLastCalledWith({ chatVisible: false }));
    await waitFor(() => expect(f.hook.result.current.capturing).toBe(false));
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    await waitFor(() => expect(f.bridge.setVoicePresence).toHaveBeenLastCalledWith({ chatVisible: true }));
  });
  it('the owner\'s mute or "Остановлено" is not undone by changing the tab: while main says not listening nothing is taken', async () => {
    const f = await setup(true);
    await waitFor(() => expect(f.start).toHaveBeenCalledTimes(1));
    f.bridge.setVoicePresence.mockImplementation(async (i: { chatVisible: boolean }) => ({ ok: true, data: { ...STATE, listening: false, muted: true, awayPaused: false, ...(i.chatVisible ? {} : {}) } }));
    f.hook.rerender({ shown: false });
    await waitFor(() => expect(f.stop).toHaveBeenCalled());
    f.hook.rerender({ shown: true });
    await waitFor(() => expect(f.bridge.setVoicePresence).toHaveBeenLastCalledWith({ chatVisible: true }));
    await act(async () => undefined);
    expect(f.start).toHaveBeenCalledTimes(1);
  });
});

describe('the pill when the microphone waits', () => {
  const base = { loaded: true, phase: 'waiting' as const, phaseText: 'Жду голос', appStopped: false };
  it('says it plainly and is not a button to resume (it resumes by itself)', () => {
    const v = voicePill({ ...base, state: { ...STATE, listening: false, awayPaused: true } })!;
    expect(v.label).toBe('Микрофон на паузе');
    expect(v.title).toContain('Микрофон на паузе: откройте вкладку «Чат»');
    expect(v.canResume).toBe(false);
  });
  it('this side\'s own knowledge is enough (present=false) before main answers', () => {
    expect(voicePill({ ...base, state: STATE, present: false })!.label).toBe('Микрофон на паузе');
  });
  it('a muted microphone is not shown as a pause: it stays "Микрофон выключен" with the resume button', () => {
    const v = voicePill({ ...base, state: { ...STATE, listening: false, muted: true, awayPaused: true }, present: false })!;
    expect(v.label).toBe('Микрофон выключен');
    expect(v.canResume).toBe(true);
  });
  it('"Остановлено" is not a pause either', () => {
    expect(voicePill({ ...base, appStopped: true, state: { ...STATE, listening: false, awayPaused: true }, present: false })!.label).toBe('Микрофон выключен');
  });
});
