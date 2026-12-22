/**
 * Pure audio helpers for the answers of the cloud voices: reading a WAV or raw PCM into 16-bit mono samples, cleaning the edges of a
 * piece (constant offset, quiet noise, a short fade in and out so that no piece starts or ends with a click) and measuring the edges
 * for the debug panel. No Electron, no files, no network.
 */

export interface DecodedAudio {
  pcm: Uint8Array;
  rate: number;
}

export interface WavInfo {
  /** 1 = integer PCM, 3 = IEEE float. */
  format: number;
  channels: number;
  bits: number;
  rate: number;
  /** The sample bytes only (never the header). */
  data: Uint8Array;
}

const tag = (b: Uint8Array, at: number): string => String.fromCharCode(b[at] ?? 0, b[at + 1] ?? 0, b[at + 2] ?? 0, b[at + 3] ?? 0);

/** Reads a RIFF/WAVE file. Returns undefined if it is not one. The `data` chunk may be cut short or have a streaming size (0 or 0xFFFFFFFF): the rest of the file is taken. */
export function parseWav(bytes: Uint8Array): WavInfo | undefined {
  if (bytes.length < 12 || tag(bytes, 0) !== 'RIFF' || tag(bytes, 8) !== 'WAVE') return undefined;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let format = 1;
  let channels = 1;
  let bits = 16;
  let rate = 24000;
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const id = tag(bytes, offset);
    const size = v.getUint32(offset + 4, true);
    if (id === 'fmt ' && offset + 24 <= bytes.length) {
      format = v.getUint16(offset + 8, true);
      channels = v.getUint16(offset + 10, true);
      rate = v.getUint32(offset + 12, true);
      bits = v.getUint16(offset + 22, true);
      // a sloppy header (zeros) means plain 16-bit mono PCM
      if (format === 0) format = 1;
      if (channels === 0) channels = 1;
      if (bits === 0) bits = 16;
      if (format === 0xfffe && offset + 34 <= bytes.length) format = v.getUint16(offset + 32, true); // WAVE_FORMAT_EXTENSIBLE: the real code is in the sub-format
    }
    if (id === 'data') {
      const start = offset + 8;
      const end = size === 0 || size === 0xffffffff || start + size > bytes.length ? bytes.length : start + size;
      return { format, channels, bits, rate, data: bytes.slice(start, end) };
    }
    offset += 8 + size + (size % 2);
  }
  return undefined; // no data chunk: nothing to play (the header must never be played as sound)
}

/** Any WAV sample layout (8/16/24/32-bit integer, 32-bit float, any channel count) to 16-bit little-endian mono. */
export function wavToPcm16Mono(w: WavInfo): Uint8Array | undefined {
  const bytesPer = w.bits >> 3;
  const ch = Math.max(1, w.channels);
  const supported = (w.format === 1 && (w.bits === 8 || w.bits === 16 || w.bits === 24 || w.bits === 32)) || (w.format === 3 && w.bits === 32);
  if (!supported) return undefined;
  const frames = Math.floor(w.data.length / (bytesPer * ch));
  if (frames === 0) return undefined;
  const v = new DataView(w.data.buffer, w.data.byteOffset, w.data.byteLength);
  const out = new Uint8Array(frames * 2);
  const o = new DataView(out.buffer);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    for (let c = 0; c < ch; c++) {
      const at = (i * ch + c) * bytesPer;
      let x: number;
      if (w.format === 3) x = v.getFloat32(at, true);
      else if (w.bits === 16) x = v.getInt16(at, true) / 32768;
      else if (w.bits === 8) x = (v.getUint8(at) - 128) / 128;
      else if (w.bits === 24) x = (((v.getUint8(at + 2) << 16) | (v.getUint8(at + 1) << 8) | v.getUint8(at)) << 8 >> 8) / 8388608;
      else x = v.getInt32(at, true) / 2147483648;
      sum += x;
    }
    const s = Math.max(-1, Math.min(1, sum / ch));
    o.setInt16(i * 2, Math.round(s * 32767), true);
  }
  return out;
}

/** 16-bit mono PCM out of base64 bytes: a WAV is unwrapped (rate and layout from the header), raw PCM takes the rate from the mime type (24 kHz by default). */
export function decodeAudioBytes(raw: Uint8Array, mimeType?: string): DecodedAudio | undefined {
  const mimeRate = Number(/rate=(\d{4,6})/.exec(mimeType ?? '')?.[1] ?? 24000);
  let bytes = raw;
  let rate = mimeRate;
  if (raw.length >= 12 && tag(raw, 0) === 'RIFF') {
    const w = parseWav(raw);
    const pcm = w ? wavToPcm16Mono(w) : undefined;
    if (!w || !pcm) return undefined;
    bytes = pcm;
    rate = w.rate;
  }
  if (bytes.length < 2) return undefined;
  if (bytes.length % 2 !== 0) bytes = bytes.slice(0, bytes.length - 1);
  return { pcm: bytes, rate: Number.isFinite(rate) && rate >= 8000 && rate <= 96000 ? rate : 24000 };
}

const toSamples = (pcm: Uint8Array): Int16Array => {
  const n = pcm.length >> 1;
  const out = new Int16Array(n);
  const v = new DataView(pcm.buffer, pcm.byteOffset, n * 2);
  for (let i = 0; i < n; i++) out[i] = v.getInt16(i * 2, true);
  return out;
};
const fromSamples = (s: Int16Array): Uint8Array => {
  const out = new Uint8Array(s.length * 2);
  const v = new DataView(out.buffer);
  for (let i = 0; i < s.length; i++) v.setInt16(i * 2, s[i]!, true);
  return out;
};

export const FADE_MS = 15;
const WINDOW_MS = 5;
const PAD_BEFORE_MS = 15;
const PAD_AFTER_MS = 40;
/** A window counts as sound when it is louder than this share of the loudest window, and than this absolute level (full scale = 1). */
const REL_THRESHOLD = 0.08;
const ABS_THRESHOLD = 0.01;

function windowRms(s: Int16Array, from: number, len: number): number {
  let sum = 0;
  const to = Math.min(s.length, from + len);
  for (let i = from; i < to; i++) sum += (s[i]! / 32768) ** 2;
  return Math.sqrt(sum / Math.max(1, to - from));
}

/**
 * Makes one piece of speech safe to join with its neighbours: the constant offset is removed, quiet noise and silence at both
 * edges are cut (by a threshold), and a 15 ms fade in and out makes the first and the last sample zero. Returns a new array.
 */
export function conditionPcm(pcm: Uint8Array, rate: number): Uint8Array {
  const s = toSamples(pcm);
  if (s.length === 0) return pcm;
  let sum = 0;
  for (let i = 0; i < s.length; i++) sum += s[i]!;
  const mean = Math.round(sum / s.length);
  const x = new Int16Array(s.length);
  for (let i = 0; i < s.length; i++) x[i] = Math.max(-32768, Math.min(32767, s[i]! - mean));

  const win = Math.max(1, Math.round((rate * WINDOW_MS) / 1000));
  let peak = 0;
  for (let i = 0; i + win <= x.length; i += win) peak = Math.max(peak, windowRms(x, i, win));
  const thr = Math.max(ABS_THRESHOLD, REL_THRESHOLD * peak);
  let first = -1;
  let last = -1;
  if (peak >= ABS_THRESHOLD) {
    for (let i = 0; i + win <= x.length; i += win) {
      if (windowRms(x, i, win) >= thr) {
        if (first < 0) first = i;
        last = i + win;
      }
    }
  }
  let from = 0;
  let to = x.length;
  if (first >= 0) {
    from = Math.max(0, first - Math.round((rate * PAD_BEFORE_MS) / 1000));
    to = Math.min(x.length, last + Math.round((rate * PAD_AFTER_MS) / 1000));
  }
  const y = x.slice(from, to);
  const fade = Math.min(Math.round((rate * FADE_MS) / 1000), y.length >> 1);
  for (let i = 0; i < fade; i++) {
    const g = i / fade;
    y[i] = Math.round(y[i]! * g);
    y[y.length - 1 - i] = Math.round(y[y.length - 1 - i]! * g);
  }
  return fromSamples(y);
}

export interface EdgeAnalysis {
  seconds: number;
  rate: number;
  /** Level of the first and the last 300 ms in dBFS (-120 = silence). */
  startDb: number;
  endDb: number;
  /** Constant offset (mean of the samples), share of full scale. */
  dc: number;
  /** Level of the quietest 50 ms window in dBFS: the noise floor. */
  noiseFloorDb: number;
  peakDb: number;
  /** The first and the last sample, share of full scale: a click shows here (should be about 0). */
  firstSample: number;
  lastSample: number;
}

const db = (x: number): number => (x <= 1e-6 ? -120 : Math.round(20 * Math.log10(x) * 10) / 10);

/** Numbers about the edges of a piece of speech, for the debug panel. */
export function analyzeEdges(pcm: Uint8Array, rate: number): EdgeAnalysis {
  const s = toSamples(pcm);
  const n = s.length;
  if (n === 0) return { seconds: 0, rate, startDb: -120, endDb: -120, dc: 0, noiseFloorDb: -120, peakDb: -120, firstSample: 0, lastSample: 0 };
  const edge = Math.min(n, Math.round(rate * 0.3));
  let sum = 0;
  let peak = 0;
  for (let i = 0; i < n; i++) {
    sum += s[i]!;
    peak = Math.max(peak, Math.abs(s[i]!));
  }
  const win = Math.max(1, Math.round(rate * 0.05));
  let quiet = Infinity;
  for (let i = 0; i + win <= n; i += win) quiet = Math.min(quiet, windowRms(s, i, win));
  if (!Number.isFinite(quiet)) quiet = windowRms(s, 0, n);
  return {
    seconds: Math.round((n / rate) * 100) / 100,
    rate,
    startDb: db(windowRms(s, 0, edge)),
    endDb: db(windowRms(s, n - edge, edge)),
    dc: Math.round((sum / n / 32768) * 10000) / 10000,
    noiseFloorDb: db(quiet),
    peakDb: db(peak / 32768),
    firstSample: Math.round((s[0]! / 32768) * 10000) / 10000,
    lastSample: Math.round((s[n - 1]! / 32768) * 10000) / 10000,
  };
}

/** A mono 16-bit WAV file with the given rate (for the debug button). */
export function encodeWavAt(pcm: Uint8Array, rate: number): Uint8Array {
  const out = new Uint8Array(44 + pcm.length);
  const v = new DataView(out.buffer);
  const t = (o: number, str: string) => {
    for (let i = 0; i < str.length; i++) out[o + i] = str.charCodeAt(i);
  };
  t(0, 'RIFF');
  v.setUint32(4, 36 + pcm.length, true);
  t(8, 'WAVE');
  t(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  t(36, 'data');
  v.setUint32(40, pcm.length, true);
  out.set(pcm, 44);
  return out;
}
