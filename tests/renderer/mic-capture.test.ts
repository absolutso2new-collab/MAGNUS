import { describe, expect, it, vi } from 'vitest';
import { micErrorText, startMicCapture, type MicOptions } from '../../src/app/renderer/mic-capture.js';

// The microphone in the window: audio goes only to the segmenter and, as finished utterances, to main. Nothing else touches it.

function fakes(opts: { reject?: Error; rate?: number } = {}) {
  const track = { stop: vi.fn() };
  const stream = { getTracks: () => [track] };
  const getUserMedia = vi.fn(async (_c: unknown) => {
    if (opts.reject) throw opts.reject;
    return stream;
  });
  let onaudio: ((e: { inputBuffer: { getChannelData(n: number): Float32Array } }) => void) | undefined;
  const node = { connect: vi.fn(), disconnect: vi.fn() };
  const proc = {
    connect: vi.fn(),
    disconnect: vi.fn(),
    set onaudioprocess(f: typeof onaudio) {
      onaudio = f;
    },
    get onaudioprocess() {
      return onaudio;
    },
  };
  const rate = opts.rate ?? 16000;
  const ctx = { sampleRate: rate, createMediaStreamSource: vi.fn(() => node), createScriptProcessor: vi.fn(() => proc), destination: {}, close: vi.fn(async () => undefined) };
  const deps = { mediaDevices: { getUserMedia }, createAudioContext: () => ctx };
  const frameLen = Math.round(rate / 10); // 100 ms
  const feed = (amp: number, frames: number) => {
    for (let i = 0; i < frames; i++) onaudio!({ inputBuffer: { getChannelData: () => Float32Array.from({ length: frameLen }, (_, k) => amp * Math.sin(k / 5)) } });
  };
  return { deps, track, getUserMedia, ctx, proc, node, feed };
}

function options(over: Partial<MicOptions> = {}) {
  const utterances: Array<{ pcm: Uint8Array; probe: boolean }> = [];
  const o: MicOptions = {
    sensitivity: () => 3,
    headphones: () => false,
    isPlaying: () => false,
    onUtterance: (pcm, probe) => utterances.push({ pcm, probe }),
    ...over,
  };
  return { o, utterances };
}

describe('startMicCapture', () => {
  it('asks for audio only (never video), mono, with echo cancellation and without automatic gain', async () => {
    const f = fakes();
    await startMicCapture(f.deps as never, options().o);
    expect(f.getUserMedia).toHaveBeenCalledTimes(1);
    const c = f.getUserMedia.mock.calls[0]![0] as { audio: Record<string, unknown>; video?: unknown };
    expect(c.video).toBeUndefined();
    expect(c.audio).toMatchObject({ channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: false });
  });

  it('sends a finished utterance (speech, then a pause) and nothing for silence or a clap', async () => {
    const f = fakes();
    const { o, utterances } = options();
    await startMicCapture(f.deps as never, o);
    f.feed(0, 10);
    f.feed(0.9, 1); // a clap
    f.feed(0, 10);
    expect(utterances).toHaveLength(0);
    f.feed(0.3, 8);
    f.feed(0, 12);
    expect(utterances).toHaveLength(1);
    expect(utterances[0]!.probe).toBe(false);
    expect(utterances[0]!.pcm.length % 2).toBe(0);
  });

  it('reports "hearing" while a recording is in progress', async () => {
    const f = fakes();
    const hearing: boolean[] = [];
    await startMicCapture(f.deps as never, options({ onHearing: (v) => hearing.push(v) }).o);
    f.feed(0, 5);
    f.feed(0.3, 3);
    f.feed(0, 10);
    expect(hearing).toEqual([true, false]);
  });

  it('the sensitivity is read at every frame: a lower one needs louder speech', async () => {
    const f = fakes();
    let sens = 5;
    const { o, utterances } = options({ sensitivity: () => sens });
    await startMicCapture(f.deps as never, o);
    f.feed(0.02, 8); // quiet speech, sensitive setting: taken
    f.feed(0, 12);
    expect(utterances).toHaveLength(1);
    sens = 1;
    f.feed(0.02, 8); // the same, strict setting: ignored
    f.feed(0, 12);
    expect(utterances).toHaveLength(1);
  });

  it('while Magnus speaks (no headphones) ordinary speech is ignored; only a loud short probe goes out', async () => {
    const f = fakes();
    const { o, utterances } = options({ isPlaying: () => true });
    await startMicCapture(f.deps as never, o);
    f.feed(0.04, 8); // about twice the room threshold: not enough while Magnus speaks
    f.feed(0, 12);
    expect(utterances).toHaveLength(0);
    f.feed(0.4, 5);
    f.feed(0, 12);
    expect(utterances).toHaveLength(1);
    expect(utterances[0]!.probe).toBe(true);
  });

  it('headphones: speech over Magnus calls onBargeIn and is a normal utterance', async () => {
    const f = fakes();
    let playing = true;
    const barge = vi.fn(() => {
      playing = false;
    });
    const { o, utterances } = options({ headphones: () => true, isPlaying: () => playing, onBargeIn: barge });
    await startMicCapture(f.deps as never, o);
    f.feed(0.3, 6);
    f.feed(0, 12);
    expect(barge).toHaveBeenCalled();
    expect(utterances).toHaveLength(1);
    expect(utterances[0]!.probe).toBe(false);
  });

  it('the pause that ends a phrase follows the setting: 450 ms closes it, 700 ms does not yet', async () => {
    const run = async (endMs: number, silenceFrames: number) => {
      const f = fakes();
      const { o, utterances } = options({ endSilenceMs: () => endMs });
      await startMicCapture(f.deps as never, o);
      f.feed(0.3, 8);
      f.feed(0, silenceFrames); // frames of 100 ms
      return utterances.length;
    };
    expect(await run(450, 5)).toBe(1);
    expect(await run(700, 5)).toBe(0);
    expect(await run(700, 7)).toBe(1);
  });

  it('stop releases the microphone: the tracks, the nodes and the audio context', async () => {
    const f = fakes();
    const cap = await startMicCapture(f.deps as never, options().o);
    cap.stop();
    expect(f.track.stop).toHaveBeenCalled();
    expect(f.proc.disconnect).toHaveBeenCalled();
    expect(f.node.disconnect).toHaveBeenCalled();
    expect(f.ctx.close).toHaveBeenCalled();
    cap.stop(); // twice is fine
    expect(f.ctx.close).toHaveBeenCalledTimes(1);
  });

  it('after stop no frame is processed', async () => {
    const f = fakes();
    const { o, utterances } = options();
    const cap = await startMicCapture(f.deps as never, o);
    cap.stop();
    expect(f.proc.onaudioprocess).toBeUndefined();
    expect(utterances).toHaveLength(0);
  });

  it('works at 48 kHz (the usual rate of a microphone) and sends 16 kHz audio', async () => {
    const f = fakes({ rate: 48000 });
    const { o, utterances } = options();
    await startMicCapture(f.deps as never, o);
    f.feed(0.3, 8);
    f.feed(0, 12);
    expect(utterances).toHaveLength(1);
    const ms = utterances[0]!.pcm.length / 2 / 16;
    expect(ms).toBeGreaterThan(1000);
    expect(ms).toBeLessThan(2500);
  });

  it('a refused microphone rejects and leaves nothing open', async () => {
    const f = fakes({ reject: Object.assign(new Error('x'), { name: 'NotAllowedError' }) });
    await expect(startMicCapture(f.deps as never, options().o)).rejects.toThrow();
    expect(f.ctx.createScriptProcessor).not.toHaveBeenCalled();
  });
});

describe('micErrorText', () => {
  it('speaks plainly and shows no internals', () => {
    expect(micErrorText({ name: 'NotAllowedError', message: 'secret path' })).toMatch(/Нет доступа к микрофону/);
    expect(micErrorText({ name: 'NotFoundError' })).toBe('Микрофон не найден.');
    expect(micErrorText(new Error('C:\\Users\\x\\y'))).toBe('Не удалось включить микрофон.');
  });
});
