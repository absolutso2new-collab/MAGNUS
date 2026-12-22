import { describe, expect, it, vi } from 'vitest';
import { createTtsService } from '../src/app/main/voice-tts.js';
import type { VoiceAudioChunk, VoiceSayCommand } from '../src/app/shared/voice.js';

const quota = () => new Response(JSON.stringify({ error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'You exceeded your current quota (free tier), per day limit reached' } }), { status: 429 });
const plain429 = () => new Response('{}', { status: 429 });
const opts = { allowCloud: true, voice: 'Charon', style: '', tempo: 1 };

function make(handler: () => Response, clock = { t: Date.UTC(2026, 10, 2, 12) }) {
  const say: VoiceSayCommand[] = [];
  const audio: VoiceAudioChunk[] = [];
  const fetchMock = vi.fn(async () => handler());
  const tts = createTtsService({ geminiKey: () => 'AIza-test', baseFetch: fetchMock as unknown as typeof fetch, emitAudio: (c) => audio.push(c), emitSay: (c) => say.push(c), now: () => clock.t });
  return { tts, say, fetchMock, clock };
}

describe('the daily quota of the free tier is not hit again', () => {
  it('the reason is "лимит бесплатного тарифа" and Windows speaks', async () => {
    const reasons: Array<string | undefined> = [];
    const m = make(quota);
    await m.tts.speak('Привет.', opts, { onFallback: (r) => void reasons.push(r) });
    expect(m.say.map((s) => s.text)).toEqual(['Привет.']);
    expect(reasons[0]).toMatch(/Лимит бесплатного тарифа/);
  });
  it('no more requests the same day, even after the short wait of an ordinary 429 would have passed', async () => {
    const m = make(quota);
    await m.tts.speak('Раз.', opts);
    const calls = m.fetchMock.mock.calls.length;
    expect(calls).toBeGreaterThan(0);
    m.clock.t += 6 * 3600_000;
    const reasons: Array<string | undefined> = [];
    await m.tts.speak('Два.', opts, { onFallback: (r) => void reasons.push(r) });
    expect(m.fetchMock.mock.calls.length).toBe(calls);
    expect(reasons[0]).toMatch(/Лимит бесплатного тарифа/);
    expect(m.say.map((s) => s.text)).toEqual(['Раз.', 'Два.']);
  });
  it('the next day it tries again', async () => {
    const m = make(quota);
    await m.tts.speak('Раз.', opts);
    const calls = m.fetchMock.mock.calls.length;
    m.clock.t += 24 * 3600_000;
    await m.tts.speak('Два.', opts);
    expect(m.fetchMock.mock.calls.length).toBeGreaterThan(calls);
  });
  it('the warm-up does not ask either', async () => {
    const m = make(quota);
    await m.tts.speak('Раз.', opts);
    const calls = m.fetchMock.mock.calls.length;
    const reason = await m.tts.prewarm({ voice: 'Charon', style: '', tempo: 1 });
    expect(reason).toMatch(/Лимит бесплатного тарифа/);
    expect(m.fetchMock.mock.calls.length).toBe(calls);
  });
  it('an ordinary 429 (a minute limit) is still only a short wait', async () => {
    const m = make(plain429);
    await m.tts.speak('Раз.', opts);
    const calls = m.fetchMock.mock.calls.length;
    m.clock.t += 61_000;
    await m.tts.speak('Два.', opts);
    expect(m.fetchMock.mock.calls.length).toBeGreaterThan(calls);
  });
});
