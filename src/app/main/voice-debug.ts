import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { analyzeEdges, encodeWavAt, type EdgeAnalysis } from '../shared/voice-audio.js';

export interface DebugReport {
  available: boolean;
  /** What was handed to the window for the last spoken answer (after the cleaning of the edges). */
  played?: EdgeAnalysis;
  /** The first and the last piece as the service sent them (before the cleaning): the noise the cloud voice really made. */
  rawFirst?: EdgeAnalysis;
  rawLast?: EdgeAnalysis;
  pieces?: number;
  engine?: string;
}

export interface SaveReport {
  ok: boolean;
  message: string;
  path?: string;
}

const MAX_BYTES = 24000 * 2 * 120; // two minutes at most are kept in memory

/**
 * Keeps the sound of the LAST answer in memory only (never on disk until the owner presses the button), measures its edges and
 * can write it as a WAV into the temp folder. No text of the answer, no keys: only samples.
 */
export function createVoiceDebug(deps: { dir?: string; now?: () => number }) {
  let rate = 24000;
  let played: Uint8Array[] = [];
  let bytes = 0;
  let raw: EdgeAnalysis[] = [];
  let engine: string | undefined;
  const join = (): Uint8Array => {
    const out = new Uint8Array(bytes);
    let at = 0;
    for (const p of played) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  };
  return {
    /** A new answer starts: the previous one is forgotten. */
    begin(): void {
      played = [];
      bytes = 0;
      raw = [];
      engine = undefined;
    },
    noteRaw(pcm: Uint8Array, r: number): void {
      if (raw.length < 40) raw.push(analyzeEdges(pcm, r));
    },
    notePlayed(pcm: Uint8Array, r: number, eng: string): void {
      engine = eng;
      if (bytes + pcm.length > MAX_BYTES) return;
      rate = r;
      played.push(pcm);
      bytes += pcm.length;
    },
    report(): DebugReport {
      if (bytes === 0) return { available: false };
      return { available: true, played: analyzeEdges(join(), rate), ...(raw[0] ? { rawFirst: raw[0] } : {}), ...(raw.length > 0 ? { rawLast: raw[raw.length - 1]! } : {}), pieces: played.length, ...(engine ? { engine } : {}) };
    },
    save(): SaveReport {
      if (bytes === 0) return { ok: false, message: 'Пока нечего сохранять: облачная озвучка ещё не говорила в этом запуске.' };
      if (!deps.dir) return { ok: false, message: 'Не задана папка для временных файлов.' };
      try {
        mkdirSync(deps.dir, { recursive: true });
        const file = path.join(deps.dir, 'magnus-last-speech.wav');
        writeFileSync(file, encodeWavAt(join(), rate));
        return { ok: true, path: file, message: `Сохранено: ${file}. В файле только звук последнего ответа, без текста и ключей.` };
      } catch {
        return { ok: false, message: 'Не удалось записать файл во временную папку.' };
      }
    },
  };
}
export type VoiceDebug = ReturnType<typeof createVoiceDebug>;
