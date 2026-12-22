import type { VoiceStage, VoiceTimingRow, VoiceTimingSummary } from '../shared/voice.js';

export type Mark = 'utterance' | 'sttDone' | 'sent' | 'firstToken' | 'sentence' | 'ttsRequest' | 'ttsChunk' | 'sound';

const KEEP = 50;

/** One voice exchange: when each stage was reached (ms on the clock of main). Only numbers, never audio or text. */
export interface Exchange {
  mark(name: Mark): void;
  has(name: Mark): boolean;
  engines(stt: string | undefined, tts: string | undefined): void;
  /** The first sound began: the row is closed and kept. */
  finish(): VoiceTimingRow | undefined;
}

const median = (values: number[]): number | undefined => {
  if (values.length === 0) return undefined;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : Math.round((s[mid - 1]! + s[mid]!) / 2);
};

/** Keeps the timings of the last exchanges in memory and writes each finished one to the journal as numbers. */
export function createTimingLog(o: { now: () => number; record?: (row: VoiceTimingRow) => void }) {
  const rows: VoiceTimingRow[] = [];

  return {
    /** `vadMs` is the pause that closed the recording (the end of speech to the closing of the recording, by construction). */
    start(vadMs: number): Exchange {
      const marks = new Map<Mark, number>();
      let sttEngine: string | undefined;
      let ttsEngine: string | undefined;
      let done = false;
      const self: Exchange = {
        mark(name) {
          if (!done && !marks.has(name)) marks.set(name, o.now());
        },
        has: (name) => marks.has(name),
        engines(stt, tts) {
          sttEngine ??= stt;
          ttsEngine ??= tts;
        },
        finish() {
          if (done) return undefined;
          done = true;
          const at = (a: Mark, b: Mark): number | undefined => {
            const x = marks.get(a);
            const y = marks.get(b);
            return x !== undefined && y !== undefined ? Math.max(0, y - x) : undefined;
          };
          const row: VoiceTimingRow = { vad: vadMs };
          const set = <K extends Exclude<keyof VoiceTimingRow, 'vad' | 'sttEngine' | 'ttsEngine'>>(k: K, v: number | undefined) => {
            if (v !== undefined) row[k] = v;
          };
          set('stt', at('utterance', 'sttDone'));
          set('model', at('sent', 'firstToken'));
          set('sentence', at('firstToken', 'sentence'));
          set('tts', at('ttsRequest', 'ttsChunk'));
          set('play', at('ttsChunk', 'sound'));
          const total = at('utterance', 'sound');
          set('total', total === undefined ? undefined : total + vadMs);
          if (sttEngine) row.sttEngine = sttEngine;
          if (ttsEngine) row.ttsEngine = ttsEngine;
          rows.push(row);
          if (rows.length > KEEP) rows.shift();
          try {
            o.record?.(row);
          } catch {
            // the journal is not worth breaking the voice for
          }
          return row;
        },
      };
      return self;
    },

    summary(): VoiceTimingSummary {
      const stages: VoiceStage[] = ['vad', 'stt', 'model', 'sentence', 'tts', 'play', 'total'];
      const med: Partial<Record<VoiceStage, number>> = {};
      for (const st of stages) {
        const m = median(rows.map((r) => r[st]).filter((v): v is number => typeof v === 'number'));
        if (m !== undefined) med[st] = m;
      }
      return { count: rows.length, median: med, last: rows.slice(-10) };
    },
  };
}
export type TimingLog = ReturnType<typeof createTimingLog>;
