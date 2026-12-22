import { CONFIRM_GAIN, type VoiceAudioChunk, type VoiceSayCommand } from '../shared/voice.js';

interface SourceLike {
  buffer: unknown;
  connect(to: unknown): unknown;
  start(when?: number): void;
  stop(): void;
  onended: (() => void) | null;
}
interface PlayerContext {
  currentTime: number;
  destination: unknown;
  state?: string;
  resume?(): Promise<unknown>;
  createBuffer(channels: number, length: number, rate: number): { getChannelData(c: number): Float32Array };
  createBufferSource(): SourceLike;
  createOscillator?(): { frequency: { value: number }; type: string; connect(to: unknown): unknown; start(when?: number): void; stop(when?: number): void };
  createGain?(): { gain: { value: number; setValueAtTime?(v: number, t: number): void; linearRampToValueAtTime?(v: number, t: number): void }; connect(to: unknown): unknown };
  sampleRate?: number;
}
interface SpeechLike {
  speaking: boolean;
  cancel(): void;
  speak(u: unknown): void;
  getVoices(): Array<{ lang: string; localService: boolean }>;
}
export interface PlayerDeps {
  createContext(): PlayerContext;
  speech?: SpeechLike;
  makeUtterance?: (text: string) => { lang: string; rate: number; voice: unknown; onend: (() => void) | null; onerror: (() => void) | null };
}

/**
 * Plays what main sends: synthesised PCM in order (AudioContext, no network, no files), the voice of Windows as the fallback, and the short
 * tone that says "recording taken". `onPlaying` is told when sound starts and when it is over (main uses it to keep the microphone deaf to Magnus).
 */
export function createVoicePlayer(deps: PlayerDeps, onPlaying: (playing: boolean) => void) {
  let ctx: PlayerContext | undefined;
  let sources: SourceLike[] = [];
  let nextStart = 0;
  let sayPending = 0;
  let playing = false;
  let ignoreUpTo = 0;
  let held: VoiceSayCommand[] = [];
  let highestId = 0;

  const context = (): PlayerContext => {
    ctx ??= deps.createContext();
    if (ctx.state === 'suspended') void ctx.resume?.().catch(() => undefined);
    return ctx;
  };
  function speakNow(cmd: VoiceSayCommand): void {
    const speech = deps.speech;
    if (!speech || !deps.makeUtterance) return;
    try {
      const u = deps.makeUtterance(cmd.text);
      u.lang = 'ru-RU';
      u.rate = cmd.rate;
      const ru = speech.getVoices().find((v) => v.lang.startsWith('ru') && v.localService); // a local voice only: nothing is sent anywhere
      if (ru) u.voice = ru;
      sayPending++;
      const done = () => {
        sayPending = Math.max(0, sayPending - 1);
        refresh();
      };
      u.onend = done;
      u.onerror = done;
      speech.speak(u);
    } catch {
      // silent if there is no voice
    }
  }
  const refresh = (): void => {
    const now = sources.length > 0 || sayPending > 0 || held.length > 0;
    if (sources.length === 0 && held.length > 0) {
      const next = held.shift()!;
      speakNow(next);
      refresh();
      return;
    }
    if (now !== playing) {
      playing = now;
      onPlaying(now);
    }
  };

  return {
    get playing(): boolean {
      return playing;
    },
    enqueue(chunk: VoiceAudioChunk): void {
      if (chunk.id <= ignoreUpTo) return;
      highestId = Math.max(highestId, chunk.id);
      const c = context();
      const samples = chunk.pcm.length >> 1;
      if (samples === 0) return;
      const buffer = c.createBuffer(1, samples, chunk.rate);
      const data = buffer.getChannelData(0);
      const view = new DataView(chunk.pcm.buffer, chunk.pcm.byteOffset, samples * 2);
      for (let i = 0; i < samples; i++) data[i] = view.getInt16(i * 2, true) / 32768;
      const src = c.createBufferSource();
      src.buffer = buffer;
      src.connect(c.destination);
      const at = Math.max(c.currentTime + 0.03, nextStart);
      nextStart = at + samples / chunk.rate;
      sources.push(src);
      src.onended = () => {
        sources = sources.filter((s) => s !== src);
        refresh();
      };
      src.start(at);
      refresh();
    },
    say(cmd: VoiceSayCommand): void {
      if (!deps.speech || !deps.makeUtterance || cmd.id <= ignoreUpTo) return;
      highestId = Math.max(highestId, cmd.id);
      if (sources.length > 0 || held.length > 0) {
        held.push(cmd); // the sentences made by Gemini before it play first: the order of the answer is kept
        refresh();
      } else {
        speakNow(cmd);
        refresh();
      }
    },
    /** A short soft tone (fades in and out, so it does not click): the recording was taken as a command. Only called when the owner chose a level. */
    tone(level: 'quiet' | 'normal' = 'normal'): void {
      if (playing) return; // never on top of speech
      try {
        const c = context();
        if (!c.createOscillator || !c.createGain) return;
        const osc = c.createOscillator();
        const gain = c.createGain();
        osc.type = 'sine';
        osc.frequency.value = 880;
        const peak = CONFIRM_GAIN[level];
        const t0 = c.currentTime;
        if (gain.gain.setValueAtTime && gain.gain.linearRampToValueAtTime) {
          gain.gain.setValueAtTime(0, t0);
          gain.gain.linearRampToValueAtTime(peak, t0 + 0.02);
          gain.gain.linearRampToValueAtTime(0, t0 + 0.12);
        } else gain.gain.value = peak;
        osc.connect(gain);
        gain.connect(c.destination);
        osc.start(t0);
        osc.stop(t0 + 0.12);
      } catch {
        // no sound card: no tone
      }
    },
    /** Everything stops at once; what main still sends for the answers heard so far is ignored. */
    stop(): void {
      ignoreUpTo = highestId;
      const old = sources;
      sources = [];
      for (const s of old) {
        s.onended = null;
        try {
          s.stop();
        } catch {
          // already finished
        }
      }
      nextStart = 0;
      sayPending = 0;
      held = [];
      try {
        deps.speech?.cancel();
      } catch {
        // no speech
      }
      refresh();
    },
  };
}
export type VoicePlayer = ReturnType<typeof createVoicePlayer>;

/** The real browser objects. */
export function browserPlayerDeps(): PlayerDeps {
  const speech = typeof window !== 'undefined' && window.speechSynthesis ? (window.speechSynthesis as unknown as SpeechLike) : undefined;
  return {
    // 24 kHz is the rate of the cloud voices: the browser resamples the whole output once, not every piece on its own
    createContext: () => new AudioContext({ sampleRate: 24000 }) as unknown as PlayerContext,
    ...(speech ? { speech } : {}),
    makeUtterance: (text) => new SpeechSynthesisUtterance(text) as unknown as ReturnType<NonNullable<PlayerDeps['makeUtterance']>>,
  };
}
