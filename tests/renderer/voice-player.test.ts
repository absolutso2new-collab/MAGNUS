import { describe, expect, it, vi } from 'vitest';
import { createVoicePlayer } from '../../src/app/renderer/voice-player.js';

function make() {
  const sources: Array<{ start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>; onended: (() => void) | null; buffer: any; connect: any }> = [];
  const ctx = {
    currentTime: 1,
    destination: {},
    createBuffer: (_c: number, length: number, rate: number) => ({ length, rate, data: new Float32Array(length), getChannelData() { return this.data; } }),
    createBufferSource: () => {
      const s = { start: vi.fn(), stop: vi.fn(), onended: null as (() => void) | null, buffer: null as any, connect: vi.fn() };
      sources.push(s);
      return s;
    },
  };
  const spoken: any[] = [];
  const speech = { speaking: false, cancel: vi.fn(), speak: (u: any) => spoken.push(u), getVoices: () => [{ lang: 'ru-RU', localService: true }, { lang: 'ru-RU', localService: false }] };
  const states: boolean[] = [];
  const player = createVoicePlayer({ createContext: () => ctx as never, speech, makeUtterance: (text) => ({ text, lang: '', rate: 1, voice: null, onend: null, onerror: null }) as never }, (p) => states.push(p));
  return { player, sources, ctx, speech, spoken, states };
}
const pcm = (n: number) => {
  const b = new Uint8Array(n * 2);
  new DataView(b.buffer).setInt16(0, 16384, true);
  return b;
};

describe('voice player', () => {
  it('plays chunks one after another, tells when sound starts and ends', () => {
    const f = make();
    f.player.enqueue({ id: 1, rate: 24000, pcm: pcm(2400) });
    f.player.enqueue({ id: 1, rate: 24000, pcm: pcm(2400) });
    expect(f.sources).toHaveLength(2);
    expect(f.sources[1]!.start.mock.calls[0]![0]).toBeCloseTo(f.sources[0]!.start.mock.calls[0]![0] + 0.1, 5);
    expect(f.sources[0]!.buffer.data[0]).toBeCloseTo(0.5, 3);
    expect(f.states).toEqual([true]);
    f.sources[0]!.onended!();
    expect(f.player.playing).toBe(true);
    f.sources[1]!.onended!();
    expect(f.player.playing).toBe(false);
    expect(f.states).toEqual([true, false]);
  });
  it('stop() cuts everything at once and ignores what is still on its way for those answers', () => {
    const f = make();
    f.player.enqueue({ id: 3, rate: 24000, pcm: pcm(2400) });
    f.player.say({ id: 3, text: 'хвост', rate: 1 });
    f.player.stop();
    expect(f.sources[0]!.stop).toHaveBeenCalled();
    expect(f.speech.cancel).toHaveBeenCalled();
    expect(f.player.playing).toBe(false);
    f.player.enqueue({ id: 3, rate: 24000, pcm: pcm(2400) });
    expect(f.sources).toHaveLength(1);
    f.player.enqueue({ id: 4, rate: 24000, pcm: pcm(2400) }); // a newer answer plays
    expect(f.sources).toHaveLength(2);
  });
  it('the Windows voice: a local Russian voice only, with the rate from the settings', () => {
    const f = make();
    f.player.say({ id: 1, text: 'Привет', rate: 1.3 });
    expect(f.spoken[0]).toMatchObject({ text: 'Привет', lang: 'ru-RU', rate: 1.3 });
    expect(f.player.playing).toBe(true);
    f.spoken[0].onend();
    expect(f.player.playing).toBe(false);
  });
});

describe('voice player: order of the answer', () => {
  it('Windows speech that follows Gemini sentences waits until they have been played', () => {
    const f = make();
    f.player.enqueue({ id: 1, rate: 24000, pcm: pcm(2400) });
    f.player.say({ id: 1, text: 'Остальное', rate: 1.1 });
    expect(f.spoken).toHaveLength(0);
    expect(f.player.playing).toBe(true);
    f.sources[0]!.onended!();
    expect(f.spoken.map((u) => u.text)).toEqual(['Остальное']);
    expect(f.player.playing).toBe(true);
    f.spoken[0].onend();
    expect(f.player.playing).toBe(false);
  });
  it('stop() drops what is held', () => {
    const f = make();
    f.player.enqueue({ id: 1, rate: 24000, pcm: pcm(2400) });
    f.player.say({ id: 1, text: 'Остальное', rate: 1 });
    f.player.stop();
    expect(f.player.playing).toBe(false);
    expect(f.spoken).toHaveLength(0);
  });
});
