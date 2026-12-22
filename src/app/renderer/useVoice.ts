import { useEffect, useRef, useState } from 'react';
import type { AppState, MagnusBridge } from '../shared/chat.js';
import { DEFAULT_VOICE_SETTINGS, END_SILENCE_MS, type VoiceKeysState, type VoicePhase, type VoiceSettingsPatch, type VoiceState } from '../shared/voice.js';
import type { TtsProviderId } from '../shared/voice-providers.js';
import { browserMicDeps, micErrorText, startMicCapture, type MicDeps, type MicOptions } from './mic-capture.js';
import { browserPlayerDeps, createVoicePlayer, type PlayerDeps, type VoicePlayer } from './voice-player.js';

interface Internals {
  start: (deps: MicDeps, options: MicOptions) => Promise<{ stop(): void }>;
  micDeps: () => MicDeps;
  playerDeps: () => PlayerDeps;
}
const REAL: Internals = { start: startMicCapture, micDeps: browserMicDeps, playerDeps: browserPlayerDeps };

const INITIAL: VoiceState = {
  ...DEFAULT_VOICE_SETTINGS,
  consent: 'unknown',
  listening: false,
  muted: false,
  phase: 'waiting',
  localReady: false,
  groqKey: false,
  geminiKey: false,
  ttsKeys: { gemini: false, openai: false, elevenlabs: false, yandex: false },
  pausedUntil: null,
  ttsFallback: null,
  ttsToday: { cloud: 0, fallback: 0 },
  notice: null,
  awayPaused: false,
  migrationNotice: null,
  speakHint: false,
};

export const PHASE_TEXT: Record<VoicePhase, string> = {
  waiting: 'Жду голос',
  hearing: 'Слышу',
  recognizing: 'Распознаю',
  thinking: 'Думаю',
  speaking: 'Говорю',
};

/**
 * Voice in the chat window: the state from main; the microphone (opened only while main says "listening": consent given, not muted, nothing
 * stopped); the player of what main synthesises. The window decides nothing about private mode, approvals or what is sent where: a recognised
 * command comes back as an ordinary message through main.
 */
export function useVoice(bridge: MagnusBridge, appState?: AppState, internals: Internals = REAL, chatShown = true) {
  const [voiceState, setVoiceState] = useState<VoiceState>(INITIAL);
  const [windowVisible, setWindowVisible] = useState(() => typeof document === 'undefined' || document.visibilityState !== 'hidden');
  const present = chatShown && windowVisible;
  const [loaded, setLoaded] = useState(false);
  const [hearing, setHearing] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [keys, setKeys] = useState<VoiceKeysState | null>(null);
  const [keyError, setKeyError] = useState<string | null>(null);
  const player = useRef<VoicePlayer | undefined>(undefined);
  const live = useRef(voiceState);
  live.current = voiceState;
  const gotEvent = useRef(false);
  const stopped = appState?.phase === 'stopped';

  // the player lives as long as the hook: one AudioContext, created at the first sound
  if (!player.current) {
    player.current = createVoicePlayer(internals.playerDeps(), (playing) => {
      if (typeof bridge?.setVoicePlayback === 'function') void bridge.setVoicePlayback({ playing }).catch(() => undefined);
    });
  }

  useEffect(() => {
    let unmounted = false;
    if (typeof bridge?.getVoiceState === 'function') {
      void bridge.getVoiceState().then((res) => {
        if (unmounted) return;
        if (res?.ok) {
          if (!gotEvent.current) setVoiceState(res.data); // a newer event wins over the first read
          setLoaded(true);
        }
      });
    }
    if (typeof bridge?.getVoiceKeys === 'function') {
      void bridge.getVoiceKeys().then((res) => {
        if (!unmounted && res?.ok) setKeys(res.data);
      });
    }
    const offs = [
      typeof bridge?.onVoiceState === 'function'
        ? bridge.onVoiceState((s) => {
            if (unmounted) return;
            gotEvent.current = true;
            setVoiceState(s);
            setLoaded(true);
          })
        : () => undefined,
      typeof bridge?.onVoiceAudio === 'function' ? bridge.onVoiceAudio((c) => player.current?.enqueue(c)) : () => undefined,
      typeof bridge?.onVoiceSay === 'function' ? bridge.onVoiceSay((c) => player.current?.say(c)) : () => undefined,
      typeof bridge?.onVoiceAccepted === 'function' ? bridge.onVoiceAccepted((level) => player.current?.tone(level)) : () => undefined,
      typeof bridge?.onVoiceStop === 'function' ? bridge.onVoiceStop(() => player.current?.stop()) : () => undefined,
    ];
    return () => {
      unmounted = true;
      for (const off of offs) off();
    };
  }, [bridge]);

  // "Остановить всё": sound is cut at once, on this side too
  useEffect(() => {
    if (stopped) player.current?.stop();
  }, [stopped]);

  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const onChange = () => setWindowVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);

  // main learns whether the chat is shown: away, it drops unfinished recordings and the microphone waits (back: it resumes by itself)
  useEffect(() => {
    if (typeof bridge?.setVoicePresence !== 'function') return;
    void bridge
      .setVoicePresence({ chatVisible: present })
      .then((res) => {
        if (res?.ok) setVoiceState(res.data);
      })
      .catch(() => undefined);
    if (!present && live.current.awayPolicy === 'cut') player.current?.stop();
  }, [bridge, present]);

  // the microphone: only while main says "listening", nothing is stopped and the chat is shown (decided here at once, without waiting for main)
  const wantMic = voiceState.listening && !stopped && present;
  useEffect(() => {
    if (!wantMic) return;
    let cancelled = false;
    let handle: { stop(): void } | undefined;
    void internals
      .start(internals.micDeps(), {
        sensitivity: () => live.current.sensitivity,
        headphones: () => live.current.headphones,
        endSilenceMs: () => END_SILENCE_MS[live.current.responseSpeed],
        isPlaying: () => player.current?.playing ?? false,
        onUtterance: (pcm, probe) => {
          if (!cancelled) void bridge.sendVoiceUtterance(pcm, probe).catch(() => undefined);
        },
        onHearing: (v) => {
          if (!cancelled) setHearing(v);
        },
        onBargeIn: () => {
          player.current?.stop();
          void bridge.stopVoiceSpeech().catch(() => undefined);
        },
      })
      .then((h) => {
        if (cancelled) h.stop();
        else {
          handle = h;
          setCapturing(true);
          setError(null);
        }
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setError(micErrorText(e));
        setCapturing(false);
      });
    return () => {
      cancelled = true;
      handle?.stop();
      setCapturing(false);
      setHearing(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantMic, bridge]);

  const call = async (fn: () => Promise<{ ok: true; data: VoiceState } | { ok: false; error: string }>) => {
    setError(null);
    try {
      const res = await fn();
      if (res.ok) setVoiceState(res.data);
      else setError(res.error);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка голоса');
    }
  };

  const phase: VoicePhase = hearing && voiceState.phase === 'waiting' ? 'hearing' : voiceState.phase;

  return {
    state: voiceState,
    loaded,
    phase,
    phaseText: PHASE_TEXT[phase],
    capturing,
    error,
    setConsent: (value: boolean) => call(() => bridge.setVoiceConsent({ value })),
    setSettings: (patch: VoiceSettingsPatch) => call(() => bridge.setVoiceSettings(patch)),
    setMuted: (value: boolean) => call(() => bridge.setVoiceMuted({ value })),
    ackMigration: () => (typeof bridge?.ackVoiceMigration === 'function' ? call(() => bridge.ackVoiceMigration()) : Promise.resolve()),
    ackHint: () => (typeof bridge?.ackVoiceHint === 'function' ? call(() => bridge.ackVoiceHint()) : Promise.resolve()),
    present,
    checkTts: async () => {
      if (typeof bridge?.checkVoiceTts !== 'function') return undefined;
      const res = await bridge.checkVoiceTts().catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : 'Проверка не удалась' }));
      return res.ok ? { check: res.data } : { error: res.error };
    },
    /** The numbers about the edges of the last cloud answer (the debug panel). */
    debugReport: async () => {
      if (typeof bridge?.getVoiceDebug !== 'function') return undefined;
      const res = await bridge.getVoiceDebug().catch(() => undefined);
      return res?.ok ? res.data : undefined;
    },
    /** Saves the last cloud answer as a WAV in the temp folder; returns the message for the owner. */
    debugSave: async (): Promise<string> => {
      if (typeof bridge?.saveVoiceDebug !== 'function') return 'Недоступно в этой версии.';
      const res = await bridge.saveVoiceDebug().catch(() => undefined);
      return res?.ok ? res.data.message : 'Не удалось сохранить.';
    },
    refreshTiming: async () => {
      if (typeof bridge?.getVoiceTiming !== 'function') return undefined;
      const res = await bridge.getVoiceTiming().catch(() => undefined);
      return res?.ok ? res.data : undefined;
    },
    /** Keys of the voice services: only "set / not set" and the source. The value goes in and never comes back. */
    keys,
    keyError,
    /** The Gemini key is the one of "Модели и ключи" (the existing connection); the others are the voice keys. Returns true when saved. */
    saveKey: async (provider: TtsProviderId, value: string): Promise<boolean> => {
      setKeyError(null);
      try {
        const res = provider === 'gemini' ? await bridge.setConnection({ id: 'gemini_key', value }) : await bridge.setVoiceKey({ provider, value });
        if (!res.ok) {
          setKeyError(res.error);
          return false;
        }
        if (provider !== 'gemini') setKeys(res.data as VoiceKeysState);
        else void bridge.getVoiceState().then((r) => r.ok && setVoiceState(r.data));
        return true;
      } catch (e) {
        setKeyError(e instanceof Error ? e.message : 'Не удалось сохранить ключ');
        return false;
      }
    },
    removeKey: async (provider: TtsProviderId): Promise<boolean> => {
      setKeyError(null);
      try {
        const res = provider === 'gemini' ? await bridge.removeConnection({ id: 'gemini_key' }) : await bridge.removeVoiceKey({ provider });
        if (!res.ok) {
          setKeyError(res.error);
          return false;
        }
        if (provider !== 'gemini') setKeys(res.data as VoiceKeysState);
        else void bridge.getVoiceState().then((r) => r.ok && setVoiceState(r.data));
        return true;
      } catch (e) {
        setKeyError(e instanceof Error ? e.message : 'Не удалось удалить ключ');
        return false;
      }
    },
    stopSpeaking: () => {
      player.current?.stop();
      if (typeof bridge?.stopVoiceSpeech === 'function') void bridge.stopVoiceSpeech().catch(() => undefined);
    },
  };
}
