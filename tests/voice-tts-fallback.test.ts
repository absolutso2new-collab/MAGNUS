import { describe, expect, it, vi } from 'vitest';
import { createVoiceDebug } from '../src/app/main/voice-debug.js';
import { createTtsService, type FallbackMode } from '../src/app/main/voice-tts.js';
import { analyzeEdges } from '../src/app/shared/voice-audio.js';
import type { VoiceAudioChunk, VoiceSayCommand } from '../src/app/shared/voice.js';

const RATE = 24000;
const sinePcm = (ms: number, dc = 0): Uint8Array => {
  const n = Math.round((RATE * ms) / 1000);
  const out = new Uint8Array(n * 2);
  const v = new DataView(out.buffer);
  for (let i = 0; i < n; i++) v.setInt16(i * 2, Math.round(dc + 9000 * Math.sin((2 * Math.PI * 220 * i) / RATE)), true);
  return out;
};
const audioResponse = (pcm: Uint8Array) => new Response(JSON.stringify({ steps: [{ type: 'model_output', content: [{ type: 'audio', mime_type: 'audio/L16;rate=24000', data: Buffer.from(pcm).toString('base64') }] }] }), { status: 200 });
const textOf = (init: RequestInit): string => JSON.parse(String(init.body)).input[0].content[0].text as string;

function make(handler: (text: string, call: number) => Response, extra: { debug?: ReturnType<typeof createVoiceDebug> } = {}) {
  const audio: VoiceAudioChunk[] = [];
  const say: VoiceSayCommand[] = [];
  const calls: string[] = [];
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const t = textOf(init);
    calls.push(t);
    return handler(t, calls.filter((x) => x === t).length);
  });
  const tts = createTtsService({ geminiKey: () => 'AIza-test', baseFetch: fetchMock as unknown as typeof fetch, emitAudio: (c) => audio.push(c), emitSay: (c) => say.push(c), now: () => 0, ...extra });
  return { tts, audio, say, calls };
}
const opts = (fallback?: FallbackMode) => ({ allowCloud: true, voice: 'Charon', style: '', tempo: 1, ...(fallback ? { fallback } : {}) });
const good = () => audioResponse(sinePcm(300, 500));
const server500 = () => new Response('{}', { status: 500 });

describe('fallback: retry once, then Windows (default)', () => {
  it('a failure that passes on the second try keeps the cloud voice for the whole answer', async () => {
    const { tts, audio, say, calls } = make((t, n) => (t.startsWith('Два') && n === 1 ? server500() : good()));
    const r = await tts.speak('Раз. Два. Три.', opts());
    expect(audio).toHaveLength(3);
    expect(say).toEqual([]);
    expect(calls.filter((c) => c.startsWith('Два'))).toHaveLength(2);
    expect(r).toMatchObject({ engine: 'gemini', cloudSentences: 3, windowsSentences: 0, mixed: false });
  });
  it('when the retry fails too, the rest of the answer is ONE other voice (Windows), even if the cloud would answer later sentences', async () => {
    const info: unknown[] = [];
    const { tts, audio, say } = make((t) => (t.startsWith('Два') ? server500() : good()));
    const r = await tts.speak('Раз. Два. Три. Четыре.', opts(), { onFallback: (reason, i) => void info.push([reason, i]) });
    expect(audio).toHaveLength(1); // only "Раз." by the cloud
    expect(say.map((s) => s.text)).toEqual(['Два.', 'Три.', 'Четыре.']);
    expect(r).toMatchObject({ cloudSentences: 1, windowsSentences: 3, mixed: true });
    expect(info).toHaveLength(1);
    expect((info[0] as [string, { midway: boolean; silent: boolean }])[1]).toEqual({ midway: true, silent: false });
  });
  it('a limit (429) is not retried: a second request would only waste the limit', async () => {
    const { tts, calls } = make((t) => (t.startsWith('Два') ? new Response('{}', { status: 429 }) : good()));
    await tts.speak('Раз. Два.', opts());
    expect(calls.filter((c) => c.startsWith('Два'))).toHaveLength(1);
  });
});

describe('fallback: Windows at once', () => {
  it('no retry; the failed sentence and the rest go to Windows', async () => {
    const { tts, audio, say, calls } = make((t) => (t.startsWith('Два') ? server500() : good()));
    await tts.speak('Раз. Два. Три.', opts('windows'));
    expect(calls.filter((c) => c.startsWith('Два'))).toHaveLength(1);
    expect(audio).toHaveLength(1);
    expect(say.map((s) => s.text)).toEqual(['Два.', 'Три.']);
  });
});

describe('fallback: silent (text only)', () => {
  it('after a failure nothing is spoken by any voice, and it is reported as silent', async () => {
    const info: unknown[] = [];
    const { tts, audio, say } = make((t) => (t.startsWith('Два') ? server500() : good()));
    const r = await tts.speak('Раз. Два. Три.', opts('silent'), { onFallback: (_r, i) => void info.push(i) });
    expect(audio).toHaveLength(1);
    expect(say).toEqual([]);
    expect(info).toEqual([{ midway: true, silent: true }]);
    expect(r.windowsSentences).toBe(0);
  });
  it('with no key at all: silent mode says nothing, the default mode uses Windows', async () => {
    const mk = () => {
      const say: VoiceSayCommand[] = [];
      const tts = createTtsService({ geminiKey: () => undefined, emitAudio: () => undefined, emitSay: (c) => say.push(c), now: () => 0 });
      return { tts, say };
    };
    const a = mk();
    const ra = await a.tts.speak('Привет.', opts('silent'));
    expect(a.say).toEqual([]);
    expect(ra.engine).toBe('silent');
    const b = mk();
    await b.tts.speak('Привет.', opts());
    expect(b.say.map((s) => s.text)).toEqual(['Привет.']);
  });
  it('a private answer (no cloud by the owner\'s rule) is still read by Windows even in silent mode: that was not a failure', async () => {
    const say: VoiceSayCommand[] = [];
    const tts = createTtsService({ geminiKey: () => 'k', emitAudio: () => undefined, emitSay: (c) => say.push(c), now: () => 0 });
    await tts.speak('Секрет.', { ...opts('silent'), allowCloud: false });
    expect(say.map((s) => s.text)).toEqual(['Секрет.']);
  });
});

describe('the pieces handed to the window are cleaned, and the debug panel sees them', () => {
  it('a piece with an offset starts and ends at zero, and the debug report has the numbers (no text)', async () => {
    const debug = createVoiceDebug({});
    const { tts, audio } = make(() => audioResponse(sinePcm(400, 4000)), { debug });
    await tts.speak('Одно предложение.', opts());
    const sent = audio[0]!;
    const a = analyzeEdges(sent.pcm, sent.rate);
    expect(Math.abs(a.firstSample)).toBeLessThan(0.001);
    expect(Math.abs(a.lastSample)).toBeLessThan(0.001);
    expect(Math.abs(a.dc)).toBeLessThan(0.002);
    const rep = debug.report();
    expect(rep.available).toBe(true);
    expect(rep.engine).toBe('gemini');
    expect(rep.rawFirst!.dc).toBeGreaterThan(0.05); // the raw piece had the offset the cleaning removed
    expect(JSON.stringify(rep)).not.toContain('предложение');
  });
  it('save writes a WAV with the right header into the given folder; with nothing spoken it says so', async () => {
    const { mkdtempSync, readFileSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const path = await import('node:path');
    const dir = mkdtempSync(path.join(tmpdir(), 'magnus-dbg-'));
    try {
      const debug = createVoiceDebug({ dir });
      expect(debug.save().ok).toBe(false);
      const { tts } = make(() => good(), { debug });
      await tts.speak('Раз.', opts());
      const r = debug.save();
      expect(r.ok).toBe(true);
      expect(r.message).toMatch(/без текста и ключей/);
      const bytes = readFileSync(r.path!);
      expect(bytes.subarray(0, 4).toString()).toBe('RIFF');
      expect(bytes.readUInt32LE(24)).toBe(RATE);
      expect(bytes.length).toBeGreaterThan(44 + 1000);
      expect(r.message).not.toMatch(/AIza/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
