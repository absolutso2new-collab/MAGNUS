import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { cleanTranscript, encodeWav } from '../shared/voice-pcm.js';
import { UserFacingError } from './ipc-guard.js';

/** Turns one utterance (16 kHz mono 16-bit PCM) into text. Local only: nothing here talks to a network. */
export interface SpeechRecognizerAdapter {
  readonly id: string;
  isAvailable(): Promise<boolean>;
  transcribe(pcm: Uint8Array, signal?: AbortSignal): Promise<string>;
  /** Removes temporary audio files that an interrupted recognition may have left behind. */
  sweep(): Promise<void>;
}

export const MODEL_FILE = 'ggml-base.bin';
const TIMEOUT_MS = 45_000;
/** Fixed text that tells the model what is expected (spelling of the name, language). Never built from anything the user said. */
const PROMPT = 'Привет, Магнус.';

export interface WhisperDeps {
  /** The data folder: the program and the model live in <baseDir>\tools\whisper (put there by scripts\setup-voice.ps1). */
  baseDir: string;
  /** Where a short-lived WAV is written (inside the data folder). */
  tmpDir: string;
  exists(file: string): boolean;
  mkdir(dir: string): Promise<unknown>;
  writeFile(file: string, bytes: Uint8Array): Promise<unknown>;
  remove(file: string): Promise<unknown>;
  list(dir: string): Promise<string[]>;
  run(file: string, args: string[], options: { signal?: AbortSignal; timeoutMs: number }): Promise<{ stdout: string }>;
  randomId(): string;
}

/**
 * Local recogniser: whisper.cpp (whisper-cli.exe) with a local model. The audio goes into a temporary WAV in the data folder
 * (removed at once) and into the program as a file argument; the arguments are fixed, nothing the user said is ever an argument.
 */
export function createWhisperAdapter(deps: WhisperDeps): SpeechRecognizerAdapter {
  const exe = path.join(deps.baseDir, 'tools', 'whisper', 'whisper-cli.exe');
  const model = path.join(deps.baseDir, 'tools', 'whisper', MODEL_FILE);
  const available = () => deps.exists(exe) && deps.exists(model);
  return {
    id: 'whisper-cli',
    async isAvailable() {
      return available();
    },
    async sweep() {
      try {
        for (const name of await deps.list(deps.tmpDir)) if (/^u-[0-9a-f]+\.wav$/.test(name)) await deps.remove(path.join(deps.tmpDir, name));
      } catch {
        // no folder, nothing to remove
      }
    },
    async transcribe(pcm, signal) {
      if (!available()) throw new UserFacingError('Модель речи не найдена. Запустите scripts\\setup-voice.ps1 (см. docs\\INSTALL.md)');
      if (signal?.aborted) throw new UserFacingError('Остановлено');
      const wav = path.join(deps.tmpDir, `u-${deps.randomId()}.wav`);
      await deps.mkdir(deps.tmpDir);
      await deps.writeFile(wav, encodeWav(pcm));
      try {
        const { stdout } = await deps.run(exe, ['-m', model, '-f', wav, '-l', 'ru', '-nt', '-np', '--prompt', PROMPT], { ...(signal ? { signal } : {}), timeoutMs: TIMEOUT_MS });
        return cleanTranscript(stdout);
      } catch {
        // the real reason may hold paths of the user: not shown, not logged here
        throw new UserFacingError('Не удалось распознать речь');
      } finally {
        await deps.remove(wav).catch(() => undefined);
      }
    },
  };
}

/** The real thing: node file functions and execFile (no shell, no extra environment, hidden window). */
export function createWhisperAdapterFor(baseDir: string): SpeechRecognizerAdapter {
  return createWhisperAdapter({
    baseDir,
    tmpDir: path.join(baseDir, 'voice-tmp'),
    exists: existsSync,
    mkdir: (dir) => mkdir(dir, { recursive: true }),
    writeFile: (file, bytes) => writeFile(file, bytes),
    remove: (file) => rm(file, { force: true }),
    list: (dir) => readdir(dir),
    randomId: () => randomUUID().replaceAll('-', ''),
    run: (file, args, options) =>
      new Promise((resolve, reject) => {
        execFile(file, args, { ...(options.signal ? { signal: options.signal } : {}), timeout: options.timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024, env: { SystemRoot: process.env['SystemRoot'] ?? '' } }, (error, stdout) => {
          if (error) reject(error);
          else resolve({ stdout: String(stdout) });
        });
      }),
  });
}

/** For tests of code that uses an adapter: answers with a fixed text. */
export function createFakeAdapter(texts: string[] = [], available = true): SpeechRecognizerAdapter & { calls: number } {
  const fake = {
    id: 'fake',
    calls: 0,
    async isAvailable() {
      return available;
    },
    async sweep() {},
    async transcribe() {
      fake.calls++;
      return texts.shift() ?? '';
    },
  };
  return fake;
}
