/**
 * The fuse of the recognition limits. Noise must not burn the free limits of the cloud: after a run of recordings with no meaningful text,
 * or too many requests in a minute, recognition pauses for a while (the window shows why). Time is injected.
 */
export interface VoiceGuardOptions {
  now: () => number;
  /** Requests in the last 60 s that start a pause. */
  maxPerMinute?: number;
  /** This many recordings in a row with no meaningful text start a pause. */
  maxEmptyStreak?: number;
  pauseMs?: number;
}

export type GuardVerdict = { ok: true } | { ok: false; reason: 'empty-streak' | 'rate'; until: number };

export function createVoiceGuard(o: VoiceGuardOptions) {
  const maxPerMinute = o.maxPerMinute ?? 15;
  const maxEmptyStreak = o.maxEmptyStreak ?? 5;
  const pauseMs = o.pauseMs ?? 120_000;
  let stamps: number[] = [];
  let emptyStreak = 0;
  let until = 0;
  let reason: 'empty-streak' | 'rate' = 'rate';
  const pause = (why: 'empty-streak' | 'rate') => {
    until = o.now() + pauseMs;
    reason = why;
    emptyStreak = 0;
    stamps = [];
  };
  return {
    /** Call before every recognition request: counts it, or says it must wait. */
    admit(): GuardVerdict {
      const t = o.now();
      if (t < until) return { ok: false, reason, until };
      stamps = stamps.filter((s) => t - s < 60_000);
      if (stamps.length >= maxPerMinute) {
        pause('rate');
        return { ok: false, reason: 'rate', until };
      }
      stamps.push(t);
      return { ok: true };
    },
    /** The result of a request: meaningful text clears the streak. */
    report(meaningful: boolean): void {
      if (meaningful) {
        emptyStreak = 0;
        return;
      }
      emptyStreak++;
      if (emptyStreak >= maxEmptyStreak) pause('empty-streak');
    },
    pausedUntil(): number | null {
      return o.now() < until ? until : null;
    },
    pauseReason(): 'empty-streak' | 'rate' | null {
      return o.now() < until ? reason : null;
    },
    /** The owner resumed on purpose. */
    clear(): void {
      until = 0;
      emptyStreak = 0;
      stamps = [];
    },
  };
}
export type VoiceGuard = ReturnType<typeof createVoiceGuard>;
