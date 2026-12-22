import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isLogFileName, listLogFiles, LogError, readLogPage } from '../src/app/main/log-reader.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'magnus-logs-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const APP = 'app-2026-10-28.jsonl';
const rec = (i: number, over: Record<string, unknown> = {}) => JSON.stringify({ ts: `2026-10-28T10:00:${String(i % 60).padStart(2, '0')}.000Z`, level: 'info', taskId: 't1', msg: `message ${i}`, ...over });
const put = (name: string, lines: string[], tail = '\n') => writeFileSync(path.join(dir, name), lines.join('\n') + tail, 'utf8');
const read = (over: Partial<Parameters<typeof readLogPage>[0]> = {}) => readLogPage({ dir, file: APP, limit: 100, filters: {}, secrets: [], ...over });

describe('which files can be read', () => {
  it.each(['app-2026-10-28.jsonl', 'actions.jsonl'])('%s is allowed', (n) => expect(isLogFileName(n)).toBe(true));
  it.each([
    '', '../actions.jsonl', '..\\actions.jsonl', 'app-2026-10-28.jsonl/../../x', 'C:\\Windows\\win.ini', '/etc/passwd', 'actions.jsonl.bak', 'app-2026-10-28.json',
    'app-2026-10-28.jsonl ', 'app-26-10-28.jsonl', 'state.db', 'agent-runs.db', '.env', 'app-2026-10-28.jsonl\0.txt', 'ACTIONS.JSONL.', 'logs/actions.jsonl',
  ])('%j is refused', async (n) => {
    expect(isLogFileName(n)).toBe(false);
    await expect(read({ file: n })).rejects.toBeInstanceOf(LogError);
  });

  it('a symbolic link with an allowed name is refused', async () => {
    writeFileSync(path.join(dir, 'secret.txt'), 'x\n');
    try {
      symlinkSync(path.join(dir, 'secret.txt'), path.join(dir, APP));
    } catch {
      return; // Windows without the right to make links: nothing to check
    }
    await expect(read()).rejects.toBeInstanceOf(LogError);
  });

  it('something that is not a plain file (a folder with an allowed name) is refused', async () => {
    mkdirSync(path.join(dir, APP));
    await expect(read()).rejects.toBeInstanceOf(LogError);
  });

  it('the list holds only allowed names, newest first, actions last, with sizes', async () => {
    for (const n of ['app-2026-10-26.jsonl', 'app-2026-10-28.jsonl', 'actions.jsonl', 'state.db', 'notes.txt', 'app-bad.jsonl']) writeFileSync(path.join(dir, n), 'abc\n');
    mkdirSync(path.join(dir, 'backups'));
    expect(await listLogFiles(dir)).toEqual([
      { name: 'app-2026-10-28.jsonl', size: 4 },
      { name: 'app-2026-10-26.jsonl', size: 4 },
      { name: 'actions.jsonl', size: 4 },
    ]);
  });

  it('a missing folder or file gives an empty result, not an error', async () => {
    expect(await listLogFiles(path.join(dir, 'nope'))).toEqual([]);
    expect(await read()).toMatchObject({ entries: [], nextCursor: null });
  });
});

describe('paging from the tail', () => {
  it('newest first, pages continue without gaps or repeats', async () => {
    put(APP, Array.from({ length: 1000 }, (_, i) => rec(i)));
    const seen: string[] = [];
    let cursor: number | undefined;
    for (let guard = 0; guard < 30; guard++) {
      const page = await read({ limit: 70, ...(cursor !== undefined ? { cursor } : {}) });
      if (guard === 0) expect(page.entries[0]!.title).toBe('message 999');
      seen.push(...page.entries.map((e) => e.title));
      if (page.nextCursor === null) break;
      cursor = page.nextCursor;
    }
    expect(seen).toHaveLength(1000);
    expect(new Set(seen).size).toBe(1000);
    expect(seen[999]).toBe('message 0');
  });

  it('works when a block boundary falls inside a multi-byte character', async () => {
    // 40 lines are enough for every block size to cut a multi-byte character; the test reads the file thousands of times
    // with tiny blocks, and under a loaded full run (many workers on one disk) 120 lines took from 0.2 s up to the 5 s limit
    const lines = Array.from({ length: 40 }, (_, i) => rec(i, { msg: `сообщение №${i} — проверка ёжик 🙂` }));
    put(APP, lines);
    for (const blockBytes of [16, 37, 64, 100, 4096]) {
      const out: string[] = [];
      let cursor: number | undefined;
      for (let guard = 0; guard < 400; guard++) {
        const page = await read({ limit: 7, blockBytes, ...(cursor !== undefined ? { cursor } : {}) });
        out.push(...page.entries.map((e) => e.title));
        if (page.nextCursor === null) break;
        cursor = page.nextCursor;
      }
      expect(out, `block ${blockBytes}`).toHaveLength(40);
      expect(out[0]).toBe('сообщение №39 — проверка ёжик 🙂');
    }
  });

  it('lines written after the first page do not shift the older pages', async () => {
    put(APP, Array.from({ length: 50 }, (_, i) => rec(i)));
    const first = await read({ limit: 10 });
    writeFileSync(path.join(dir, APP), Array.from({ length: 50 }, (_, i) => rec(i)).join('\n') + '\n' + [rec(900), rec(901)].join('\n') + '\n');
    const second = await read({ limit: 10, cursor: first.nextCursor! });
    expect(second.entries[0]!.title).toBe('message 39');
  });

  it('a cursor beyond the end (the file was cut) is clamped, not an error', async () => {
    put(APP, [rec(1), rec(2)]);
    const page = await read({ cursor: 10_000_000 });
    expect(page.entries).toHaveLength(2);
    expect(page.skipped).toBe(0);
    expect(page.scannedBytes).toBeLessThanOrEqual(page.fileSize);
  });

  it('limit is respected and an empty file is fine', async () => {
    put(APP, [rec(1), rec(2), rec(3)]);
    expect((await read({ limit: 2 })).entries.map((e) => e.title)).toEqual(['message 3', 'message 2']);
    writeFileSync(path.join(dir, APP), '');
    expect(await read()).toMatchObject({ entries: [], nextCursor: null });
  });
});

describe('big files: the window does not freeze', () => {
  it('a 60 MB file: the first page reads only a small tail, fast', async () => {
    const chunk = Array.from({ length: 2000 }, (_, i) => rec(i, { pad: 'x'.repeat(60) })).join('\n') + '\n';
    const big = path.join(dir, APP);
    writeFileSync(big, '');
    const buf = Buffer.from(chunk);
    const times = Math.ceil((60 * 1024 * 1024) / buf.length);
    const { appendFileSync } = await import('node:fs');
    for (let i = 0; i < times; i++) appendFileSync(big, buf);
    appendFileSync(big, rec(5, { msg: 'the very last line' }) + '\n');
    const t0 = Date.now();
    const page = await read({ limit: 100 });
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(page.entries[0]!.title).toBe('the very last line');
    expect(page.entries).toHaveLength(100);
    expect(page.scannedBytes).toBeLessThan(2 * 1024 * 1024);
    expect(page.nextCursor).not.toBeNull();
  }, 60_000);

  it('a filter that matches nothing stops after a bounded scan, with a cursor to go on; the cursor eventually reaches the start', async () => {
    put(APP, Array.from({ length: 3000 }, (_, i) => rec(i, { pad: 'y'.repeat(100) })));
    let cursor: number | undefined;
    let calls = 0;
    for (; calls < 50; calls++) {
      const page = await read({ limit: 10, budgetBytes: 40_000, blockBytes: 8192, filters: { search: 'no such text' }, ...(cursor !== undefined ? { cursor } : {}) });
      expect(page.entries).toEqual([]);
      expect(page.scannedBytes).toBeLessThanOrEqual(40_000 + 8192);
      if (page.nextCursor === null) break;
      expect(cursor === undefined || page.nextCursor < cursor).toBe(true); // always moves back
      cursor = page.nextCursor;
    }
    expect(calls).toBeGreaterThan(3);
    expect(calls).toBeLessThan(50);
  });

  it('a line over the limit is skipped also when the whole line fits into one block', async () => {
    put(APP, [rec(1), JSON.stringify({ ts: 'x', level: 'info', msg: 'huge', pad: 'z'.repeat(300_000) }), rec(3)]);
    const page = await read({ blockBytes: 4 * 1024 * 1024 });
    expect(page.entries.map((e) => e.title)).toEqual(['message 3', 'message 1']);
    expect(page.skipped).toBe(1);
  });

  it('a line far longer than the limit is skipped, not loaded, and the lines around it are still read', async () => {
    put(APP, [rec(1), JSON.stringify({ ts: 'x', level: 'info', msg: 'huge', pad: 'z'.repeat(2_000_000) }), rec(3)]);
    const page = await read({ blockBytes: 65_536 });
    expect(page.entries.map((e) => e.title)).toEqual(['message 3', 'message 1']);
    expect(page.skipped).toBeGreaterThanOrEqual(1);
  });
});

describe('filters', () => {
  const lines = [
    rec(1, { level: 'info', taskId: 'aaa', msg: 'Started' }),
    rec(2, { level: 'warn', taskId: 'bbb', msg: 'Slow answer' }),
    rec(3, { level: 'error', taskId: 'aaa', msg: 'Model failed', err: { name: 'Error', message: 'boom' } }),
    rec(4, { level: 'info', taskId: 'bbb', msg: 'Finished OK' }),
    rec(5, { level: 'debug', taskId: 'ccc', msg: 'details' }),
  ];
  const titles = async (filters: Record<string, unknown>) => (await read({ filters: filters as never })).entries.map((e) => e.title);
  beforeEach(() => put(APP, lines));

  it('by level', async () => {
    expect(await titles({ level: 'warn' })).toEqual(['Slow answer']);
    expect(await titles({ level: 'error' })).toEqual(['Model failed']);
    expect(await titles({ level: 'info' })).toEqual(['Finished OK', 'Started']);
  });
  it('only errors means warn and error', async () => expect(await titles({ onlyErrors: true })).toEqual(['Model failed', 'Slow answer']));
  it('by task id (exact)', async () => {
    expect(await titles({ taskId: 'aaa' })).toEqual(['Model failed', 'Started']);
    expect(await titles({ taskId: 'aa' })).toEqual([]);
  });
  it('by text, ignoring case, also inside the other fields and the error', async () => {
    expect(await titles({ search: 'FINISHED' })).toEqual(['Finished OK']);
    expect(await titles({ search: 'boom' })).toEqual(['Model failed']);
  });
  it('filters combine', async () => {
    expect(await titles({ taskId: 'bbb', onlyErrors: true })).toEqual(['Slow answer']);
    expect(await titles({ taskId: 'bbb', level: 'error' })).toEqual([]);
  });
});

describe('the cause chain', () => {
  it('is returned in order, with names, messages and codes, and never carries stack traces', async () => {
    put(APP, [
      rec(1, {
        level: 'error',
        msg: 'agent failed',
        error: { name: 'Error', message: 'outer', stack: 'Error: outer\n at secretfile.ts:1', cause: { name: 'TypeError', message: 'fetch failed', cause: { name: 'Error', message: 'connect ECONNREFUSED', code: 'ECONNREFUSED' } } },
      }),
    ]);
    const [e] = (await read()).entries;
    expect(e!.causes).toEqual(['Error: outer', 'TypeError: fetch failed', 'Error: connect ECONNREFUSED [ECONNREFUSED]']);
    expect(JSON.stringify(e)).not.toContain('secretfile');
  });

  it('a very deep or circular-looking chain is cut', async () => {
    let c: Record<string, unknown> = { message: 'deepest' };
    for (let i = 0; i < 50; i++) c = { message: `level ${i}`, cause: c };
    put(APP, [rec(1, { level: 'error', err: c })]);
    expect((await read()).entries[0]!.causes.length).toBeLessThanOrEqual(10);
  });
});

describe('secrets are cut out on display', () => {
  const KEY = 'AIzaSyFAKEKEYFORTESTS1234567890';
  const PROXY = 'http://proxyuser:S3cretPw@10.0.0.5:8080';
  it('in the message, the fields, the error chain and the actions journal; also when the file has them in plain text', async () => {
    put(APP, [
      rec(1, { msg: `used ${KEY}`, note: `via ${PROXY}`, level: 'error', err: { message: `bad ${PROXY}`, cause: { message: `key ${KEY}` } } }),
    ]);
    put('actions.jsonl', [JSON.stringify({ ts: '2026-10-28T10:00:00.000Z', tool: 'write_file', args: { path: 'a.txt', content: `my ${KEY}` }, decision: 'approved', result: PROXY })]);
    for (const [file, secrets] of [[APP, [KEY, PROXY, 'S3cretPw', 'proxyuser']], ['actions.jsonl', [KEY, PROXY]]] as const) {
      const text = JSON.stringify(await read({ file, secrets }));
      for (const s of [KEY, PROXY, 'S3cretPw']) expect(text, file).not.toContain(s);
      expect(text).toContain('[REDACTED]');
    }
  });

  it('known key shapes are cut even when the scrub list is empty', async () => {
    put(APP, [rec(1, { msg: `leak ${KEY} and gsk_abcdefghijklmnopqrstuvwxyz` })]);
    const text = JSON.stringify(await read({ secrets: [] }));
    expect(text).not.toContain(KEY);
    expect(text).not.toContain('gsk_abcdefghijklmnopqrstuvwxyz');
  });

  it('a search cannot be used to find a secret: it works on the cleaned text', async () => {
    put(APP, [rec(1, { msg: `used ${KEY}` })]);
    expect((await read({ secrets: [KEY], filters: { search: 'FAKEKEYFORTESTS' } })).entries).toEqual([]);
  });

  it('a task id with a secret in it is cleaned as well', async () => {
    put(APP, [rec(1, { taskId: KEY })]);
    expect(JSON.stringify(await read({ secrets: [KEY] }))).not.toContain(KEY);
  });
});

describe('damaged files', () => {
  it('garbage, half a line, empty lines, CRLF and no final newline do not stop the reading', async () => {
    writeFileSync(path.join(dir, APP), [rec(1), 'not json at all', '', '{"ts":"2026', '[1,2,3]', '"string"', rec(2)].join('\r\n') + '\r\n' + rec(3).slice(0, 20), 'utf8');
    const page = await read();
    expect(page.entries.map((e) => e.title)).toEqual(['message 2', 'message 1']);
    expect(page.skipped).toBeGreaterThanOrEqual(4);
  });

  it('a record without level / msg still shows something sensible', async () => {
    put(APP, [JSON.stringify({ ts: '2026-10-28T10:00:00.000Z', foo: 1 }), JSON.stringify({ level: 'verbose', msg: 5 })]);
    const page = await read();
    expect(page.entries).toHaveLength(2);
    for (const e of page.entries) expect(['debug', 'info', 'warn', 'error']).toContain(e.level);
  });

  it('long texts are cut', async () => {
    put(APP, [rec(1, { msg: 'm'.repeat(5000), blob: 'b'.repeat(50_000) })]);
    const [e] = (await read()).entries;
    expect(e!.title.length).toBeLessThanOrEqual(501);
    expect(e!.details.length).toBeLessThanOrEqual(2001);
  });
});

describe('the actions journal', () => {
  it('shows tool and decision as the title, and a decision that was not an approval as a warning', async () => {
    put('actions.jsonl', [
      JSON.stringify({ ts: '2026-10-28T10:00:00.000Z', tool: 'write_file', args: { path: 'ok.txt' }, decision: 'approved', result: 'ok', taskId: 'T1' }),
      JSON.stringify({ ts: '2026-10-28T10:01:00.000Z', tool: 'write_file', args: { path: 'late.txt' }, decision: 'timeout', result: 'declined: approval timeout' }),
      JSON.stringify({ ts: '2026-10-28T10:02:00.000Z', tool: 'setting:private_mode', args: { value: true }, decision: 'auto', result: 'changed' }),
    ]);
    const page = await read({ file: 'actions.jsonl' });
    expect(page.entries.map((e) => [e.title, e.level, e.taskId])).toEqual([
      ['setting:private_mode · auto', 'info', undefined],
      ['write_file · timeout', 'warn', undefined],
      ['write_file · approved', 'info', 'T1'],
    ]);
    expect((await read({ file: 'actions.jsonl', filters: { onlyErrors: true } })).entries).toHaveLength(1);
  });
});

describe('the actions journal: failed calls', () => {
  it('a decision "error" (path not found) is an error entry, not a denial', async () => {
    put('actions.jsonl', [
      JSON.stringify({ ts: '2026-10-28T10:00:00.000Z', tool: 'read_file', args: { path: 'nope.txt' }, decision: 'error', result: 'ENOENT: no such file' }),
    ]);
    const page = await read({ file: 'actions.jsonl' });
    expect(page.entries.map((e) => [e.title, e.level])).toEqual([['read_file · error', 'error']]);
    expect((await read({ file: 'actions.jsonl', filters: { level: 'error' } })).entries).toHaveLength(1);
  });
});

describe('entries', () => {
  it('have unique ids built from the file and the offset', async () => {
    put(APP, Array.from({ length: 30 }, (_, i) => rec(i)));
    const ids = (await read()).entries.map((e) => e.id);
    expect(new Set(ids).size).toBe(30);
  });
});
