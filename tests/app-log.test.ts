import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAppLogger, formatErrorLines, serializeError } from '../src/core/app-log.js';

let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'magnus-applog-')));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const GOOGLE = 'AIzaSyA1234567890abcdefghijklmnopqrstuv';
const GROQ = 'gsk_abcdefghijklmnopqrstuvwxyz0123';
const TG = 'bot123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';

function read(file: string) {
  return readFileSync(join(dir, file), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, any>);
}

describe('app log: no secrets', () => {
  it('keys in message, fields and error chain never reach the file', () => {
    const log = createAppLogger({ dir, now: () => new Date('2026-10-27T10:00:00'), secrets: ['my-exact-secret-value'] }).child({ taskId: 't1' });
    log.info(`calling with ${GOOGLE}`, { headers: { authorization: 'Bearer abcdefghijklmnop12345' }, list: [GROQ], exact: 'x my-exact-secret-value y' });
    const err = new Error(`fetch https://api.telegram.org/${TG}/getMe failed`, { cause: new Error(`inner ${GROQ}`) });
    log.error('boom', { err });
    const raw = readFileSync(join(dir, 'app-2026-10-27.jsonl'), 'utf8');
    for (const s of [GOOGLE, GROQ, TG, 'abcdefghijklmnop12345', 'my-exact-secret-value']) expect(raw).not.toContain(s);
  });

  it('the output is still valid JSON after redaction', () => {
    const log = createAppLogger({ dir, now: () => new Date('2026-10-27T10:00:00') });
    log.error(`bad ${GROQ} "quoted"`, { err: new Error(GOOGLE) });
    expect(() => read('app-2026-10-27.jsonl')).not.toThrow();
  });
});

describe('app log: records', () => {
  const now = () => new Date('2026-10-27T10:00:00');

  it('has level, time, message and a task id in every record', () => {
    const root = createAppLogger({ dir, now });
    root.info('started');
    root.child({ taskId: 'task-42' }).warn('slow', { ms: 5000 });
    const [a, b] = read('app-2026-10-27.jsonl');
    expect(a).toMatchObject({ level: 'info', msg: 'started', taskId: 'system' });
    expect(b).toMatchObject({ level: 'warn', msg: 'slow', taskId: 'task-42', ms: 5000 });
    expect(typeof a!.ts).toBe('string');
  });

  it('model call: provider, model, HTTP status, duration, reason for falling back', () => {
    const log = createAppLogger({ dir, now }).child({ taskId: 't9' });
    log.modelCall({ provider: 'gemini', model: 'flash-lite', status: 400, ms: 312, fallbackReason: 'location' });
    log.modelCall({ provider: 'ollama', model: 'qwen', status: 200, ms: 480 });
    const [a, b] = read('app-2026-10-27.jsonl');
    expect(a).toMatchObject({ level: 'warn', msg: 'model_call', taskId: 't9', provider: 'gemini', model: 'flash-lite', status: 400, ms: 312, fallbackReason: 'location' });
    expect(b).toMatchObject({ level: 'info', provider: 'ollama', status: 200, ms: 480 });
    expect(b!.fallbackReason).toBeUndefined();
  });

  it('errors keep the full cause chain', () => {
    const log = createAppLogger({ dir, now }).child({ taskId: 't1' });
    const root = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    const mid = new Error('fetch failed', { cause: root });
    log.error('model failed', { err: new Error('stream error', { cause: mid }) });
    const rec = read('app-2026-10-27.jsonl')[0]!;
    expect(rec.err.message).toBe('stream error');
    expect(rec.err.cause.message).toBe('fetch failed');
    expect(rec.err.cause.cause).toMatchObject({ message: 'connect ECONNREFUSED', code: 'ECONNREFUSED' });
    expect(typeof rec.err.stack).toBe('string');
  });

  it('serializeError copes with non-Error values and cycles', () => {
    expect(serializeError('just a string')).toEqual({ message: 'just a string' });
    const a: any = new Error('a');
    a.cause = a;
    expect(() => JSON.stringify(serializeError(a))).not.toThrow();
  });

  it('a logging failure never throws into the caller', () => {
    const log = createAppLogger({ dir: join(dir, 'file-not-dir', 'x'), now });
    writeFileSync(join(dir, 'file-not-dir'), 'x');
    expect(() => log.info('hello')).not.toThrow();
  });
});

describe('app log: daily rotation and retention', () => {
  it('writes to a file named by date and switches at midnight', () => {
    let t = new Date('2026-10-27T23:59:00');
    const log = createAppLogger({ dir, now: () => t });
    log.info('before');
    t = new Date('2026-10-28T00:01:00');
    log.info('after');
    expect(readdirSync(dir).sort()).toEqual(['app-2026-10-27.jsonl', 'app-2026-10-28.jsonl']);
  });

  it('deletes app logs older than 14 days, keeps the rest and never touches other files', () => {
    mkdirSync(dir, { recursive: true });
    for (const d of ['2026-10-01', '2026-10-12', '2026-10-13', '2026-10-27']) writeFileSync(join(dir, `app-${d}.jsonl`), '{}\n');
    writeFileSync(join(dir, 'actions.jsonl'), '{"keep":"me"}\n');
    writeFileSync(join(dir, 'notes.txt'), 'x');
    const log = createAppLogger({ dir, now: () => new Date('2026-10-27T12:00:00'), retentionDays: 14 });
    log.info('hi');
    const left = readdirSync(dir).sort();
    expect(left).toContain('actions.jsonl');
    expect(left).toContain('notes.txt');
    expect(left).toContain('app-2026-10-13.jsonl'); // exactly 14 days old: kept
    expect(left).not.toContain('app-2026-10-12.jsonl');
    expect(left).not.toContain('app-2026-10-01.jsonl');
    expect(existsSync(join(dir, 'actions.jsonl'))).toBe(true);
  });
});

describe('logs:errors formatting', () => {
  it('prints only warn/error lines in a readable form, newest last, skipping garbage lines', () => {
    const lines = [
      JSON.stringify({ ts: '2026-10-27T10:00:00.000Z', level: 'info', taskId: 't', msg: 'fine' }),
      'not json at all',
      JSON.stringify({ ts: '2026-10-27T10:01:00.000Z', level: 'error', taskId: 't1', msg: 'model failed', err: serializeError(new Error('top', { cause: new Error('root cause') })) }),
      JSON.stringify({ ts: '2026-10-27T10:02:00.000Z', level: 'warn', taskId: 't2', msg: 'model_call', provider: 'gemini', status: 429 }),
    ];
    const out = formatErrorLines(lines, { limit: 10 });
    expect(out).toContain('model failed');
    expect(out).toContain('root cause');
    expect(out).toContain('t1');
    expect(out).toContain('gemini');
    expect(out).not.toContain('fine');
    expect(out.indexOf('model failed')).toBeLessThan(out.indexOf('model_call'));
  });

  it('respects the limit (keeps the newest)', () => {
    const lines = Array.from({ length: 5 }, (_, i) => JSON.stringify({ ts: `2026-10-27T10:0${i}:00.000Z`, level: 'error', taskId: 't', msg: `e${i}` }));
    const out = formatErrorLines(lines, { limit: 2 });
    expect(out).toContain('e4');
    expect(out).toContain('e3');
    expect(out).not.toContain('e2');
  });
});
