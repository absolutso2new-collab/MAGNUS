import { describe, expect, it } from 'vitest';
import { audioFromResponse } from '../src/app/main/voice-gemini.js';
import { analyzeEdges, conditionPcm, decodeAudioBytes, encodeWavAt, FADE_MS } from '../src/app/shared/voice-audio.js';

const RATE = 24000;
const pcmOf = (samples: number[]): Uint8Array => {
  const out = new Uint8Array(samples.length * 2);
  const v = new DataView(out.buffer);
  samples.forEach((s, i) => v.setInt16(i * 2, Math.max(-32768, Math.min(32767, Math.round(s))), true));
  return out;
};
const samplesOf = (pcm: Uint8Array): number[] => {
  const v = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  return Array.from({ length: pcm.length >> 1 }, (_, i) => v.getInt16(i * 2, true));
};
// a small deterministic noise
let seed = 12345;
const rnd = () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff - 0.5;
};
const sine = (ms: number, amp: number, hz = 220, dc = 0): number[] => Array.from({ length: Math.round((RATE * ms) / 1000) }, (_, i) => dc + amp * Math.sin((2 * Math.PI * hz * i) / RATE));
const noise = (ms: number, amp: number, dc = 0): number[] => Array.from({ length: Math.round((RATE * ms) / 1000) }, () => dc + amp * 2 * rnd());

describe('WAV header is never sound', () => {
  const speech = pcmOf(sine(200, 8000));
  it('a WAV is unwrapped: the samples are exactly the data chunk, the header bytes are not in them', () => {
    const wav = encodeWavAt(speech, RATE);
    const d = decodeAudioBytes(wav, 'audio/wav')!;
    expect(d.rate).toBe(RATE);
    expect(d.pcm.length).toBe(speech.length);
    expect(Array.from(d.pcm)).toEqual(Array.from(speech));
  });
  it('the rate comes from the header, not from the mime type', () => {
    const wav = encodeWavAt(speech, 16000);
    expect(decodeAudioBytes(wav, 'audio/L16;codec=pcm;rate=24000')!.rate).toBe(16000);
  });
  it('raw PCM takes the rate from the mime type and is not touched', () => {
    const d = decodeAudioBytes(speech, 'audio/L16;codec=pcm;rate=22050')!;
    expect(d.rate).toBe(22050);
    expect(Array.from(d.pcm)).toEqual(Array.from(speech));
  });
  it('extra chunks before data (LIST) are skipped; a streaming size (0xFFFFFFFF) takes the rest of the file', () => {
    const wav = encodeWavAt(speech, RATE);
    const list = new Uint8Array([0x4c, 0x49, 0x53, 0x54, 4, 0, 0, 0, 1, 2, 3, 4]);
    const withList = new Uint8Array(wav.length + list.length);
    withList.set(wav.slice(0, 36), 0);
    withList.set(list, 36);
    withList.set(wav.slice(36), 36 + list.length);
    expect(Array.from(decodeAudioBytes(withList)!.pcm)).toEqual(Array.from(speech));
    const streaming = wav.slice();
    new DataView(streaming.buffer).setUint32(40, 0xffffffff, true);
    expect(decodeAudioBytes(streaming)!.pcm.length).toBe(speech.length);
  });
  it('a WAV that is not 16-bit mono is converted instead of being played as noise (float32 stereo here)', () => {
    const frames = 2400;
    const data = new Uint8Array(frames * 2 * 4);
    const dv = new DataView(data.buffer);
    for (let i = 0; i < frames; i++) {
      const x = 0.5 * Math.sin((2 * Math.PI * 220 * i) / RATE);
      dv.setFloat32(i * 8, x, true);
      dv.setFloat32(i * 8 + 4, x, true);
    }
    const wav = new Uint8Array(44 + data.length);
    const v = new DataView(wav.buffer);
    const t = (o: number, s: string) => [...s].forEach((c, i) => (wav[o + i] = c.charCodeAt(0)));
    t(0, 'RIFF');
    v.setUint32(4, 36 + data.length, true);
    t(8, 'WAVE');
    t(12, 'fmt ');
    v.setUint32(16, 16, true);
    v.setUint16(20, 3, true);
    v.setUint16(22, 2, true);
    v.setUint32(24, RATE, true);
    v.setUint32(28, RATE * 8, true);
    v.setUint16(32, 8, true);
    v.setUint16(34, 32, true);
    t(36, 'data');
    v.setUint32(40, data.length, true);
    wav.set(data, 44);
    const d = decodeAudioBytes(wav)!;
    expect(d.pcm.length).toBe(frames * 2);
    const peak = Math.max(...samplesOf(d.pcm).map(Math.abs));
    expect(peak).toBeGreaterThan(15000);
    expect(peak).toBeLessThan(17000);
  });
  it('a WAV with no data chunk gives no sound at all', () => {
    expect(decodeAudioBytes(encodeWavAt(new Uint8Array(0), RATE).slice(0, 36))).toBeUndefined();
  });
  it('the Gemini response path (base64 inlineData) gives the same samples', () => {
    const wav = encodeWavAt(speech, RATE);
    const body = { candidates: [{ content: { parts: [{ inlineData: { data: Buffer.from(wav).toString('base64'), mimeType: 'audio/wav' } }] } }] };
    expect(audioFromResponse(body)!.pcm.length).toBe(speech.length);
  });
});

describe('cleaning the edges of a piece', () => {
  const piece = pcmOf([...noise(120, 700, 900), ...sine(400, 9000, 220, 900), ...noise(200, 700, 900)]);
  it('removes the constant offset', () => {
    const before = analyzeEdges(piece, RATE);
    const after = analyzeEdges(conditionPcm(piece, RATE), RATE);
    expect(Math.abs(before.dc)).toBeGreaterThan(0.02);
    expect(Math.abs(after.dc)).toBeLessThan(0.002);
  });
  it('cuts the quiet noise at both edges', () => {
    const out = conditionPcm(piece, RATE);
    const before = analyzeEdges(piece, RATE);
    const after = analyzeEdges(out, RATE);
    expect(out.length).toBeLessThan(piece.length - RATE * 0.2 * 2); // at least 0.2 s of the 0.32 s of noise is gone
    expect(after.seconds).toBeGreaterThan(0.4); // the speech itself stays
    expect(after.endDb).toBeGreaterThan(before.endDb); // the end is no longer mostly noise
  });
  it('the first and the last sample are zero: no click at the start or the end', () => {
    const s = samplesOf(conditionPcm(piece, RATE));
    expect(s[0]).toBe(0);
    expect(s[s.length - 1]).toBe(0);
    const a = analyzeEdges(conditionPcm(piece, RATE), RATE);
    expect(Math.abs(a.firstSample)).toBeLessThan(0.001);
    expect(Math.abs(a.lastSample)).toBeLessThan(0.001);
  });
  it('without the fade the raw piece starts with a jump (the problem the fade removes)', () => {
    const raw = samplesOf(pcmOf(sine(100, 9000, 220, 0).map((x, i) => x + 3000)));
    expect(Math.abs(raw[0]!)).toBeGreaterThan(2000);
  });
  it('the fade is 15 ms: the level rises smoothly over about that long', () => {
    const s = samplesOf(conditionPcm(pcmOf(sine(500, 12000)), RATE));
    const fade = Math.round((RATE * FADE_MS) / 1000);
    expect(Math.abs(s[Math.round(fade / 2)]!)).toBeLessThan(Math.abs(s[fade * 3]!) + 1);
    let maxStep = 0;
    for (let i = 1; i < fade; i++) maxStep = Math.max(maxStep, Math.abs(s[i]! - s[i - 1]!));
    expect(maxStep).toBeLessThan(2500); // a sine of 220 Hz at this amplitude steps by about 700 per sample; a click would be thousands
  });
  it('speech that is quiet all the way is not erased', () => {
    const quiet = pcmOf(sine(300, 900));
    expect(conditionPcm(quiet, RATE).length).toBeGreaterThan(RATE * 0.2);
  });
  it('silence and an empty piece do not break it', () => {
    expect(conditionPcm(pcmOf(new Array(2400).fill(0)), RATE).length).toBeGreaterThan(0);
    expect(conditionPcm(new Uint8Array(0), RATE).length).toBe(0);
  });
});

describe('joints between pieces', () => {
  it('two cleaned pieces joined end to start have no jump at the seam', () => {
    const a = conditionPcm(pcmOf([...noise(80, 500, 700), ...sine(300, 9000, 200, 700), ...noise(80, 500, 700)]), RATE);
    const b = conditionPcm(pcmOf([...noise(80, 500, -600), ...sine(300, 9000, 330, -600), ...noise(80, 500, -600)]), RATE);
    const joined = samplesOf(new Uint8Array([...a, ...b]));
    const seam = samplesOf(a).length;
    const step = Math.abs(joined[seam]! - joined[seam - 1]!);
    expect(step).toBeLessThan(50);
    expect(Math.abs(joined[seam - 1]!)).toBeLessThan(50);
    expect(Math.abs(joined[seam]!)).toBeLessThan(50);
  });
  it('the same two pieces WITHOUT cleaning would jump (the offset differs): the test can fail', () => {
    const a = pcmOf([...sine(100, 9000, 200, 700)]);
    const b = pcmOf([...sine(100, 9000, 330, -600)]);
    const joined = samplesOf(new Uint8Array([...a, ...b]));
    const seam = samplesOf(a).length;
    expect(Math.abs(joined[seam]! - joined[seam - 1]!)).toBeGreaterThan(500);
  });
});

describe('the analysis of the edges', () => {
  it('reports levels of the first and last 300 ms, the offset, the noise floor and the first/last sample', () => {
    const p = pcmOf([...noise(500, 300, 500), ...sine(1000, 10000, 220, 500), ...noise(500, 3000, 500)]);
    const a = analyzeEdges(p, RATE);
    expect(a.seconds).toBeCloseTo(2, 1);
    expect(a.endDb).toBeGreaterThan(a.startDb); // the tail is louder than the start in this synthetic piece
    expect(a.startDb).toBeLessThan(-30);
    expect(a.noiseFloorDb).toBeLessThan(a.peakDb);
    expect(a.dc).toBeGreaterThan(0.01);
  });
});
