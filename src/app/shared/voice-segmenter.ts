import { SAMPLE_RATE } from './voice-pcm.js';

/** Float samples (-1..1) to 16-bit little-endian PCM bytes, clipped. */
export function floatToPcm16(samples: Float32Array): Uint8Array {
  const out = new Uint8Array(samples.length * 2);
  const v = new DataView(out.buffer);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    v.setInt16(i * 2, s < 0 ? Math.round(s * 32768) : Math.round(s * 32767), true);
  }
  return out;
}

/** Linear resampling to 16 kHz (the input is already band-limited by the browser's own processing; speech needs little more). */
export function resampleTo16k(samples: Float32Array, rate: number): Float32Array {
  if (rate === SAMPLE_RATE) return samples;
  const length = Math.floor((samples.length * SAMPLE_RATE) / rate);
  const out = new Float32Array(length);
  const ratio = rate / SAMPLE_RATE;
  for (let i = 0; i < length; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(i0 + 1, samples.length - 1);
    const t = pos - i0;
    out[i] = samples[i0]! * (1 - t) + samples[i1]! * t;
  }
  return out;
}

/** "Sensitivity" 1..5 of the settings to the loudness (RMS, 0..1) a frame must exceed to start a recording. 3 is the default. */
export const SENSITIVITY_THRESHOLDS: Readonly<Record<number, number>> = { 1: 0.06, 2: 0.035, 3: 0.02, 4: 0.012, 5: 0.007 };
export const DEFAULT_SENSITIVITY = 3;
export const thresholdFor = (sensitivity: number): number => SENSITIVITY_THRESHOLDS[sensitivity] ?? SENSITIVITY_THRESHOLDS[DEFAULT_SENSITIVITY]!;

export interface SegmenterOptions {
  /** RMS above this starts a recording (a louder room floor raises it: see `floorFactor`). */
  threshold?: number;
  /** A pause this long ends the utterance. */
  endSilenceMs?: number;
  /** Less voiced sound than this is a click or a clap, not speech. */
  minSpeechMs?: number;
  /** What comes before the first loud frame is kept (the start of a word is quiet). */
  preRollMs?: number;
  /** An utterance is cut at this length. */
  maxMs?: number;
  /** To start, a frame must also be this many times louder than the measured room floor. */
  floorFactor?: number;
}

const rms = (s: Float32Array): number => {
  let sum = 0;
  for (let i = 0; i < s.length; i++) sum += s[i]! * s[i]!;
  return Math.sqrt(sum / Math.max(1, s.length));
};

/**
 * Cuts a stream of audio frames into utterances by loudness alone. Pure (no timers, no audio API) and cheap while waiting:
 * a quiet frame costs one pass for the RMS and is only kept in a short ring (the pre-roll); resampling happens once, for a finished utterance.
 * Hysteresis: a recording starts above `start` and goes on while above `stop` (60% of the threshold), so the end of a word does not flicker.
 * The floor of the room follows slowly while nothing is recorded. `feed` returns the finished utterance (16 kHz PCM bytes) or undefined.
 */
export function createSegmenter(options: SegmenterOptions = {}) {
  let threshold = options.threshold ?? thresholdFor(DEFAULT_SENSITIVITY);
  let endSilenceMs = options.endSilenceMs ?? 450;
  const minSpeechMs = options.minSpeechMs ?? 250;
  const preRollMs = options.preRollMs ?? 400;
  const maxMs = options.maxMs ?? 30000;
  const floorFactor = options.floorFactor ?? 4;

  let floor = 0.003;
  let ring: Float32Array[] = [];
  let ringMs = 0;
  let chunks: Float32Array[] = [];
  let totalMs = 0;
  let speechMs = 0;
  let silenceMs = 0;
  let sumRms = 0;
  let frames = 0;
  let active = false;

  const resetRecording = () => {
    chunks = [];
    totalMs = 0;
    speechMs = 0;
    silenceMs = 0;
    sumRms = 0;
    frames = 0;
    active = false;
  };
  const reset = () => {
    ring = [];
    ringMs = 0;
    resetRecording();
  };

  const finish = (rate: number, cutByLength: boolean): Uint8Array | undefined => {
    const enough = speechMs >= minSpeechMs;
    if (cutByLength && frames > 0) floor = Math.max(floor, sumRms / frames / floorFactor); // steady noise must not start the next recording at once
    const joined = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
    let o = 0;
    for (const c of chunks) {
      joined.set(c, o);
      o += c.length;
    }
    resetRecording();
    return enough ? floatToPcm16(resampleTo16k(joined, rate)) : undefined;
  };

  return {
    reset,
    /** A recording is in progress (the indicator shows "Слышу"). */
    get active(): boolean {
      return active;
    },
    setEndSilence(ms: number) {
      if (Number.isFinite(ms) && ms > 0) endSilenceMs = ms;
    },
    setThreshold(value: number) {
      if (Number.isFinite(value) && value > 0) threshold = value;
    },
    feed(samples: Float32Array, rate: number): Uint8Array | undefined {
      const level = rms(samples);
      const ms = (samples.length * 1000) / rate;
      const startLevel = Math.max(threshold, floor * floorFactor);
      const stopLevel = Math.max(threshold * 0.6, floor * 2.5);
      if (!active) {
        if (level <= startLevel) {
          floor = Math.max(0.0005, floor * 0.98 + level * 0.02);
          ring.push(samples);
          ringMs += ms;
          while (ring.length > 1 && ringMs - (ring[0]!.length * 1000) / rate >= preRollMs) ringMs -= (ring.shift()!.length * 1000) / rate;
          return undefined;
        }
        active = true;
        chunks = ring;
        totalMs = ringMs;
        ring = [];
        ringMs = 0;
      }
      chunks.push(samples);
      totalMs += ms;
      sumRms += level;
      frames++;
      if (level > stopLevel) {
        speechMs += ms;
        silenceMs = 0;
      } else {
        silenceMs += ms;
      }
      if (silenceMs >= endSilenceMs) return finish(rate, false);
      if (totalMs >= maxMs) return finish(rate, true);
      return undefined;
    },
  };
}
