import { describe, expect, it } from 'vitest';
import { createVoiceGuard } from '../src/app/main/voice-guard.js';

describe('voice guard (limits fuse)', () => {
  it('pauses after a run of recordings with no meaningful text', () => {
    let t = 1000;
    const g = createVoiceGuard({ now: () => t, maxEmptyStreak: 3, pauseMs: 60_000 });
    for (let i = 0; i < 3; i++) {
      expect(g.admit().ok).toBe(true);
      g.report(false);
    }
    expect(g.admit()).toMatchObject({ ok: false, reason: 'empty-streak' });
    expect(g.pausedUntil()).toBe(61_000);
    t += 61_000;
    expect(g.admit().ok).toBe(true);
  });
  it('a meaningful result clears the streak', () => {
    const g = createVoiceGuard({ now: () => 0, maxEmptyStreak: 3 });
    g.admit(); g.report(false); g.admit(); g.report(false); g.admit(); g.report(true); g.admit(); g.report(false);
    expect(g.admit().ok).toBe(true);
  });
  it('pauses when there are too many requests in a minute', () => {
    let t = 0;
    const g = createVoiceGuard({ now: () => t, maxPerMinute: 4 });
    for (let i = 0; i < 4; i++) { expect(g.admit().ok).toBe(true); g.report(true); t += 1000; }
    expect(g.admit()).toMatchObject({ ok: false, reason: 'rate' });
  });
  it('clear() resumes at once', () => {
    const g = createVoiceGuard({ now: () => 0, maxEmptyStreak: 1 });
    g.admit(); g.report(false);
    expect(g.admit().ok).toBe(false);
    g.clear();
    expect(g.admit().ok).toBe(true);
  });
});
