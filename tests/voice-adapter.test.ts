import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createWhisperAdapter } from '../src/app/main/voice-adapter.js';

const BASE = 'C:\\Users\\a\\AppData\\Roaming\\Magnus';
const EXE = path.join(BASE, 'tools', 'whisper', 'whisper-cli.exe');
const MODEL = path.join(BASE, 'tools', 'whisper', 'ggml-base.bin');

function setup(opts: { have?: string[]; stdout?: string; fail?: Error } = {}) {
  const files = new Map<string, Uint8Array>();
  const have = new Set(opts.have ?? [EXE, MODEL]);
  const run = vi.fn(async (_file: string, _args: string[], _o: { signal?: AbortSignal; timeoutMs: number }) => {
    if (opts.fail) throw opts.fail;
    return { stdout: opts.stdout ?? ' привет, Магнус\n' };
  });
  const deps = {
    baseDir: BASE,
    tmpDir: path.join(BASE, 'voice-tmp'),
    exists: (p: string) => have.has(p),
    mkdir: vi.fn(async () => undefined),
    writeFile: vi.fn(async (p: string, b: Uint8Array) => void files.set(p, b)),
    remove: vi.fn(async (p: string) => void files.delete(p)),
    list: vi.fn(async (_dir: string) => [...files.keys()].map((f) => path.basename(f)).concat(['keep.txt'])),
    run,
    randomId: () => 'abc123',
  };
  return { adapter: createWhisperAdapter(deps), deps, files, run };
}

describe('whisper adapter', () => {
  it('is available only when the program and the model are both in tools\\whisper of the data folder', async () => {
    expect(await setup().adapter.isAvailable()).toBe(true);
    expect(await setup({ have: [EXE] }).adapter.isAvailable()).toBe(false);
    expect(await setup({ have: [MODEL] }).adapter.isAvailable()).toBe(false);
    expect(await setup({ have: [] }).adapter.isAvailable()).toBe(false);
  });

  it('writes a WAV, runs the program with fixed arguments, returns the cleaned text and removes the file', async () => {
    const { adapter, run, files, deps } = setup();
    const text = await adapter.transcribe(new Uint8Array(3200));
    expect(text).toBe('привет, Магнус');
    const [file, args] = run.mock.calls[0]!;
    expect(file).toBe(EXE);
    const wav = path.join(BASE, 'voice-tmp', 'u-abc123.wav');
    expect(args).toEqual(['-m', MODEL, '-f', wav, '-l', 'ru', '-nt', '-np', '--prompt', 'Привет, Магнус.']);
    expect(deps.writeFile).toHaveBeenCalledWith(wav, expect.any(Uint8Array));
    expect(files.size).toBe(0); // removed
  });

  it('removes the file when the program fails, and the error does not carry the text or the paths of the user', async () => {
    const { adapter, files } = setup({ fail: new Error('exit 1 C:\\secret\\path') });
    await expect(adapter.transcribe(new Uint8Array(3200))).rejects.toThrow(/не удалось распознать/i);
    await expect(adapter.transcribe(new Uint8Array(3200))).rejects.not.toThrow(/secret/);
    expect(files.size).toBe(0);
  });

  it('refuses to run when the program or the model is missing', async () => {
    const { adapter, run } = setup({ have: [] });
    await expect(adapter.transcribe(new Uint8Array(3200))).rejects.toThrow(/setup-voice/);
    expect(run).not.toHaveBeenCalled();
  });

  it('passes the abort signal and a timeout to the program', async () => {
    const { adapter, run } = setup();
    const ac = new AbortController();
    await adapter.transcribe(new Uint8Array(3200), ac.signal);
    const opts = run.mock.calls[0]![2];
    expect(opts.signal).toBe(ac.signal);
    expect(opts.timeoutMs).toBeGreaterThan(0);
    expect(opts.timeoutMs).toBeLessThanOrEqual(60_000);
  });

  it('does not start when the signal is already aborted', async () => {
    const { adapter, run, files } = setup();
    const ac = new AbortController();
    ac.abort();
    await expect(adapter.transcribe(new Uint8Array(3200), ac.signal)).rejects.toThrow();
    expect(run).not.toHaveBeenCalled();
    expect(files.size).toBe(0);
  });

  it('sweep removes the leftovers of an interrupted recognition (only our u-*.wav files), so speech does not stay on disk after a crash', async () => {
    const { adapter, deps, files } = setup();
    const left = path.join(BASE, 'voice-tmp', 'u-ab12.wav');
    files.set(left, new Uint8Array(4));
    await adapter.sweep();
    expect(deps.remove).toHaveBeenCalledWith(left);
    expect(deps.remove).not.toHaveBeenCalledWith(path.join(BASE, 'voice-tmp', 'keep.txt'));
    expect(files.has(left)).toBe(false);
  });

  it('sweep does not fail when the folder is not there', async () => {
    const { adapter, deps } = setup();
    deps.list.mockRejectedValueOnce(new Error('ENOENT'));
    await expect(adapter.sweep()).resolves.toBeUndefined();
  });
});
