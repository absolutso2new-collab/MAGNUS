import { describe, expect, it } from 'vitest';
import { createSegmenter, floatToPcm16, resampleTo16k } from '../src/app/shared/voice-segmenter.js';

const RATE = 16000;
const frame = (amp: number, ms = 100): Float32Array => Float32Array.from({ length: (RATE * ms) / 1000 }, (_, i) => amp * Math.sin(i / 5));

function run(seg: ReturnType<typeof createSegmenter>, parts: Array<[number, number]>) {
  const out: Uint8Array[] = [];
  for (const [amp, count] of parts) for (let i = 0; i < count; i++) {
    const u = seg.feed(frame(amp), RATE);
    if (u) out.push(u);
  }
  return out;
}

describe('segmenter', () => {
  it('stays silent for silence and quiet noise', () => {
    const seg = createSegmenter();
    expect(run(seg, [[0, 30], [0.002, 30]])).toEqual([]);
  });

  it('cuts one utterance after the speech ends with a pause', () => {
    const seg = createSegmenter();
    const out = run(seg, [[0, 5], [0.3, 12], [0, 12]]);
    expect(out).toHaveLength(1);
    const ms = out[0]!.length / 2 / 16;
    expect(ms).toBeGreaterThan(1200); // the speech, plus a little before it
    expect(ms).toBeLessThan(2600);
  });

  it('ignores a click that is too short to be speech', () => {
    const seg = createSegmenter();
    expect(run(seg, [[0.4, 1], [0, 15]])).toEqual([]);
  });

  it('cuts a very long speech at the limit instead of growing without end', () => {
    const seg = createSegmenter({ maxMs: 3000 });
    const out = run(seg, [[0.3, 40]]);
    expect(out.length).toBeGreaterThanOrEqual(1);
    for (const u of out) expect(u.length / 2 / 16).toBeLessThanOrEqual(3200);
  });

  it('two utterances in a row give two chunks', () => {
    const seg = createSegmenter();
    expect(run(seg, [[0.3, 8], [0, 12], [0.3, 8], [0, 12]])).toHaveLength(2);
  });

  it('reset drops what is collected', () => {
    const seg = createSegmenter();
    run(seg, [[0.3, 8]]);
    seg.reset();
    expect(run(seg, [[0, 20]])).toEqual([]);
  });
});

describe('floatToPcm16 and resampleTo16k', () => {
  it('converts and clips', () => {
    const b = floatToPcm16(Float32Array.from([0, 1, -1, 2, -2, 0.5]));
    const s = new Int16Array(b.buffer, b.byteOffset, b.byteLength / 2);
    expect([...s]).toEqual([0, 32767, -32768, 32767, -32768, 16384]);
  });
  it('resamples 48 kHz to 16 kHz by length', () => {
    expect(resampleTo16k(new Float32Array(4800), 48000)).toHaveLength(1600);
    expect(resampleTo16k(new Float32Array(1600), 16000)).toHaveLength(1600);
  });
});

describe('segmenter: noise, claps, speech (synthetic audio)', () => {
  const noise = (amp: number, ms = 85): Float32Array => Float32Array.from({ length: (16000 * ms) / 1000 }, () => (Math.random() * 2 - 1) * amp);
  const feedAll = (seg: ReturnType<typeof createSegmenter>, frames: Float32Array[]) => frames.map((f) => seg.feed(f, 16000)).filter((u): u is Uint8Array => u !== undefined);

  it('white noise of a quiet room and a steady hum never start a recording', () => {
    const seg = createSegmenter();
    const frames = Array.from({ length: 800 }, () => noise(0.02)); // about a minute, RMS about 0.012
    expect(feedAll(seg, frames)).toEqual([]);
    expect(seg.active).toBe(false);
  });

  it('a clap (one very loud short frame) and keyboard clicks are cut off', () => {
    const seg = createSegmenter();
    const frames = [...Array.from({ length: 10 }, () => noise(0.005)), noise(0.9, 60), ...Array.from({ length: 15 }, () => noise(0.005))];
    expect(feedAll(seg, frames)).toEqual([]);
    const clicks = Array.from({ length: 40 }, (_, i) => (i % 8 === 0 ? noise(0.5, 20) : noise(0.004)));
    expect(feedAll(seg, clicks)).toEqual([]);
  });

  it('loud speech starts at once and keeps the quiet start (pre-roll)', () => {
    const seg = createSegmenter();
    const quiet = Array.from({ length: 12 }, () => noise(0.005, 100));
    const speech = Array.from({ length: 12 }, () => frame(0.3, 100));
    const out = feedAll(seg, [...quiet, ...speech, ...Array.from({ length: 10 }, () => noise(0.005, 100))]);
    expect(out).toHaveLength(1);
    const ms = out[0]!.length / 32;
    expect(ms).toBeGreaterThan(1200 + 350); // speech + pre-roll
    expect(ms).toBeLessThan(1200 + 450 + 800);
  });

  it('active turns on with the first loud frame', () => {
    const seg = createSegmenter();
    seg.feed(noise(0.003), 16000);
    expect(seg.active).toBe(false);
    seg.feed(frame(0.3, 100), 16000);
    expect(seg.active).toBe(true);
  });

  it('hysteresis: a dip between words does not end the recording, a long pause does', () => {
    const seg = createSegmenter();
    const parts = [frame(0.3, 100), frame(0.3, 100), frame(0.3, 100), frame(0.02, 300), frame(0.3, 200)];
    expect(feedAll(seg, parts)).toEqual([]);
    expect(seg.active).toBe(true);
    expect(feedAll(seg, Array.from({ length: 8 }, () => noise(0.003, 100)))).toHaveLength(1);
  });

  it('a higher threshold needs louder speech', () => {
    const seg = createSegmenter({ threshold: 0.2 });
    expect(feedAll(seg, [...Array.from({ length: 8 }, () => frame(0.15, 100)), ...Array.from({ length: 10 }, () => noise(0.001, 100))])).toEqual([]);
  });

  it('waiting costs almost nothing: a minute of quiet audio is processed in a few milliseconds', () => {
    const seg = createSegmenter();
    const frames = Array.from({ length: 700 }, () => noise(0.004, 85));
    const t0 = performance.now();
    feedAll(seg, frames);
    expect(performance.now() - t0).toBeLessThan(500);
  });
});

describe('segmenter: the pause is configurable, 450 ms by default', () => {
  it('450 ms by default, 700 ms when set, changeable on the fly', () => {
    const count = (seg: ReturnType<typeof createSegmenter>, silence: number) => run(seg, [[0.3, 8], [0, silence]]).length;
    expect(count(createSegmenter(), 5)).toBe(1);
    expect(count(createSegmenter({ endSilenceMs: 700 }), 5)).toBe(0);
    const seg = createSegmenter({ endSilenceMs: 700 });
    seg.setEndSilence(450);
    expect(count(seg, 5)).toBe(1);
  });
});
