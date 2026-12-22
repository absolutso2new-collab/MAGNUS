import { describe, expect, it } from 'vitest';
import { createTimingLog } from '../src/app/main/voice-timing.js';
import { timingText } from '../src/app/renderer/voice-timing-text.js';

describe('voice timing log', () => {
  it('computes the stages, keeps the last exchanges and the median', () => {
    let t = 0;
    const recorded: unknown[] = [];
    const log = createTimingLog({ now: () => t, record: (r) => recorded.push(r) });
    for (const [stt, model] of [[200, 400], [300, 600], [400, 500]] as const) {
      const ex = log.start(450);
      t = 0;
      ex.mark('utterance');
      t = stt;
      ex.mark('sttDone');
      ex.mark('sent');
      t += model;
      ex.mark('firstToken');
      ex.mark('sentence');
      ex.mark('ttsRequest');
      t += 300;
      ex.mark('ttsChunk');
      t += 50;
      ex.mark('sound');
      expect(ex.finish()).toMatchObject({ vad: 450, stt, model, tts: 300, play: 50, total: stt + model + 350 + 450 });
    }
    const s = log.summary();
    expect(s.count).toBe(3);
    expect(s.median).toMatchObject({ vad: 450, stt: 300, model: 500, tts: 300, play: 50 });
    expect(s.last).toHaveLength(3);
    expect(recorded).toHaveLength(3);
  });
  it('a stage that was not reached is left out; a mark counts once; a finished exchange is closed', () => {
    let t = 0;
    const log = createTimingLog({ now: () => t });
    const ex = log.start(700);
    ex.mark('utterance');
    t = 100;
    ex.mark('sttDone');
    t = 900;
    ex.mark('sttDone'); // the second one is ignored
    expect(ex.finish()).toEqual({ vad: 700, stt: 100 });
    expect(ex.finish()).toBeUndefined();
    ex.mark('sound');
    expect(log.summary().count).toBe(1);
  });
  it('keeps only the last 50 and shows the last 10', () => {
    const log = createTimingLog({ now: () => 0 });
    for (let i = 0; i < 60; i++) log.start(450).finish();
    expect(log.summary().count).toBe(50);
    expect(log.summary().last).toHaveLength(10);
  });
  it('the text for the window holds only numbers and engine names', () => {
    const log = createTimingLog({ now: () => 5 });
    const ex = log.start(450);
    ex.mark('utterance');
    ex.engines('groq', 'gemini');
    ex.finish();
    const text = timingText(log.summary());
    expect(text).toContain('Обменов: 1');
    expect(text).toContain('groq, gemini');
    expect(timingText({ count: 0, median: {}, last: [] })).toMatch(/Пока нет/);
  });
});
