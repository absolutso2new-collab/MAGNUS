import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createActionLog } from '../src/security/action-log.js';

let dir: string;
let file: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'magnus-log-')));
  file = join(dir, 'logs', 'actions.jsonl');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const lines = () =>
  readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as Record<string, unknown>);

describe('action log', () => {
  const now = () => new Date('2026-10-27T12:00:00Z');

  it('writes one JSON object per line with time, tool, args, decision, result', () => {
    const log = createActionLog({ file, now });
    log.append({ tool: 'write_file', args: { path: 'a.txt' }, decision: 'approved', result: 'ok' });
    expect(lines()).toEqual([
      { ts: '2026-10-27T12:00:00.000Z', tool: 'write_file', args: { path: 'a.txt' }, decision: 'approved', result: 'ok' },
    ]);
  });

  it('records all decisions: approved / denied / timeout / auto', () => {
    const log = createActionLog({ file, now });
    for (const decision of ['approved', 'denied', 'timeout', 'auto'] as const) {
      log.append({ tool: 't', args: {}, decision, result: 'r' });
    }
    expect(lines().map((l) => l.decision)).toEqual(['approved', 'denied', 'timeout', 'auto']);
  });

  it('is append-only: a new logger instance keeps the old lines', () => {
    createActionLog({ file, now }).append({ tool: 'a', args: {}, decision: 'auto', result: '1' });
    createActionLog({ file, now }).append({ tool: 'b', args: {}, decision: 'auto', result: '2' });
    expect(lines().map((l) => l.tool)).toEqual(['a', 'b']);
  });

  it('exposes no way to delete or rewrite entries', () => {
    const log = createActionLog({ file, now });
    expect(Object.keys(log).sort()).toEqual(['append']);
  });

  it('survives a half-written last line left by a crash (next entry starts on a new line)', () => {
    createActionLog({ file, now }).append({ tool: 'a', args: {}, decision: 'auto', result: '1' });
    appendFileSync(file, '{"ts":"broken');
    createActionLog({ file, now }).append({ tool: 'b', args: {}, decision: 'auto', result: '2' });
    const raw = readFileSync(file, 'utf8').split('\n').filter(Boolean);
    expect(JSON.parse(raw[0]!).tool).toBe('a');
    expect(JSON.parse(raw[raw.length - 1]!).tool).toBe('b');
  });
});

describe('action log: no secrets', () => {
  const now = () => new Date('2026-10-27T12:00:00Z');
  const GOOGLE = 'AIzaSyA1234567890abcdefghijklmnopqrstuv';
  const GROQ = 'gsk_abcdefghijklmnopqrstuvwxyz0123';
  const TG = 'bot123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';

  it('key-shaped strings in args and result are redacted', () => {
    const log = createActionLog({ file, now });
    log.append({ tool: 'write_file', args: { path: 'k.txt', note: `${GOOGLE} ${GROQ}` }, decision: 'approved', result: `error at https://api.telegram.org/${TG}/getMe` });
    const raw = readFileSync(file, 'utf8');
    for (const s of [GOOGLE, GROQ, TG]) expect(raw).not.toContain(s);
  });

  it('exact secret values known to the process are redacted too', () => {
    const log = createActionLog({ file, now, secrets: ['hunter2-custom-secret'] });
    log.append({ tool: 't', args: { v: 'x hunter2-custom-secret y' }, decision: 'auto', result: 'ok' });
    expect(readFileSync(file, 'utf8')).not.toContain('hunter2-custom-secret');
  });

  it('secrets in nested args and in keys of Authorization-like fields are removed', () => {
    const log = createActionLog({ file, now });
    log.append({ tool: 't', args: { headers: { authorization: 'Bearer abcdefghijklmnop12345' }, deep: { list: [GROQ] } }, decision: 'auto', result: 'ok' });
    const raw = readFileSync(file, 'utf8');
    expect(raw).not.toContain('abcdefghijklmnop12345');
    expect(raw).not.toContain(GROQ);
  });

  it('long file contents are not copied to the log: only length and sha256', () => {
    const log = createActionLog({ file, now });
    const content = 'line\n'.repeat(1000);
    log.append({ tool: 'write_file', args: { path: 'a.txt', content }, decision: 'approved', result: 'ok' });
    const entry = lines()[0] as { args: { content: unknown } };
    expect(JSON.stringify(entry)).not.toContain(content);
    expect(entry.args.content).toMatchObject({ length: content.length, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
  });

  it('a pre-existing log file with old content is never truncated', () => {
    mkdirSync(join(dir, 'logs'));
    writeFileSync(file, '{"ts":"old","tool":"old","args":{},"decision":"auto","result":"old"}\n');
    createActionLog({ file, now }).append({ tool: 'new', args: {}, decision: 'auto', result: 'ok' });
    expect(lines().map((l) => l.tool)).toEqual(['old', 'new']);
  });
});

describe('decisions of the approval window', () => {
  it('every decision is written as it is: approved, declined, timeout, killed, abandoned_on_restart, ignored', async () => {
    const { mkdtempSync, readFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'magnus-alog-'));
    const file = join(dir, 'actions.jsonl');
    const log = createActionLog({ file });
    for (const decision of ['approved', 'declined', 'timeout', 'killed', 'abandoned_on_restart', 'ignored', 'denied', 'auto'] as const) {
      log.append({ tool: 'write_file', args: { path: 'a.txt' }, decision, result: 'x' });
    }
    const written = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l).decision);
    expect(written).toEqual(['approved', 'declined', 'timeout', 'killed', 'abandoned_on_restart', 'ignored', 'denied', 'auto']);
  });
});
