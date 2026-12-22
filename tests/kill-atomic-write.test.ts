import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanupTempFiles, TEMP_MARKER } from '../src/security/atomic-write.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

/**
 * LIVE check of the kill switch promise: the agent process may be killed hard at any moment of write_file,
 * and the file is then either the old one or the new one, never cut. Real child processes, real hard kill.
 */

const WRITER = join(process.cwd(), 'tests', 'fixtures', 'atomic-writer.ts');
const SIZE = 6_000_000;
const OLD = 'O'.repeat(SIZE);
const NEW = 'N'.repeat(SIZE);

let p: TmpProject;
let target: string;
const running: ChildProcess[] = [];

beforeEach(() => {
  p = makeTmpProject();
  target = join(p.sandbox, 'note.txt');
  writeFileSync(target, OLD);
});
afterEach(() => {
  for (const c of running.splice(0)) c.kill('SIGKILL');
  try {
    p.cleanup();
  } catch {
    // a killed child may hold a handle for a moment on Windows
  }
});

function start(mode: 'loop' | 'pause'): { child: ChildProcess; saw: (word: string) => Promise<void>; exited: Promise<void> } {
  const child = spawn(process.execPath, ['--import', 'tsx', WRITER, target, String(SIZE), mode], { stdio: ['ignore', 'pipe', 'pipe'] });
  running.push(child);
  let out = '';
  const waiters: Array<{ word: string; resolve: () => void }> = [];
  child.stdout!.on('data', (d: Buffer) => {
    out += String(d);
    for (const w of [...waiters]) if (out.includes(w.word)) (waiters.splice(waiters.indexOf(w), 1), w.resolve());
  });
  const exited = new Promise<void>((resolve) => child.on('exit', () => resolve()));
  const saw = (word: string) => new Promise<void>((resolve, reject) => {
    if (out.includes(word)) return resolve();
    waiters.push({ word, resolve });
    setTimeout(() => reject(new Error(`the writer never printed "${word}"`)), 20_000).unref();
  });
  return { child, saw, exited };
}

const files = () => readdirSync(p.sandbox).sort();

describe('hard kill of the writer process', () => {
  it('killed right before the rename: the old file is intact, a leftover temp file exists, and startup cleanup removes it', async () => {
    const w = start('pause');
    await w.saw('tmp-written');
    w.child.kill('SIGKILL');
    await w.exited;
    expect(readFileSync(target, 'utf8')).toBe(OLD);
    expect(files().some((f) => f.includes(TEMP_MARKER))).toBe(true); // proof that the write really was interrupted
    expect(cleanupTempFiles(p.sandbox)).toBeGreaterThan(0);
    expect(files()).toEqual(['note.txt']);
  }, 60_000);

  it('killed at random moments while it writes again and again: always the whole old file or the whole new file', async () => {
    const seen = { old: 0, new: 0 };
    let interrupted = 0;
    for (let trial = 0; trial < 12; trial++) {
      writeFileSync(target, OLD);
      const w = start('loop');
      await w.saw('ready');
      await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 120)));
      w.child.kill('SIGKILL');
      await w.exited;
      const text = readFileSync(target, 'utf8');
      expect(text.length, `trial ${trial}: the file must not be cut`).toBe(SIZE);
      expect(text === OLD || text === NEW, `trial ${trial}: the file must be entirely old or entirely new`).toBe(true);
      seen[text === OLD ? 'old' : 'new']++;
      if (files().some((f) => f.includes(TEMP_MARKER))) interrupted++;
      cleanupTempFiles(p.sandbox);
      expect(files()).toEqual(['note.txt']);
    }
    expect(interrupted, 'the kills must really land in the middle of writes, or this test proves nothing').toBeGreaterThan(0);
    expect(seen.old + seen.new).toBe(12);
  }, 120_000);

  it('the target keeps existing during the whole write (no moment without a file)', async () => {
    const w = start('loop');
    await w.saw('ready');
    let missing = 0;
    const until = Date.now() + 400;
    while (Date.now() < until) {
      if (!existsSync(target)) missing++;
      await new Promise((r) => setTimeout(r, 2));
    }
    w.child.kill('SIGKILL');
    await w.exited;
    expect(missing).toBe(0);
  }, 60_000);
});
