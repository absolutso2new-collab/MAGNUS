import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createLogService } from '../src/app/main/log-service.js';
import { LogError } from '../src/app/main/log-reader.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'magnus-logsvc-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const KEY = 'AIzaSyFAKEKEYFORTESTS1234567890';
const line = (over: Record<string, unknown>) => JSON.stringify({ ts: '2026-10-28T10:00:00.000Z', level: 'info', taskId: 't1', msg: 'm', ...over });

describe('log service', () => {
  it('uses the scrub list as it is NOW: a key added after the service was created is cut too', async () => {
    writeFileSync(path.join(dir, 'app-2026-10-28.jsonl'), line({ msg: 'plain text with ZZZsecretZZZ inside' }) + '\n');
    const scrub: string[] = [];
    const svc = createLogService({ dir, secrets: () => scrub });
    expect(JSON.stringify(await svc.read({ file: 'app-2026-10-28.jsonl', limit: 10 }))).toContain('ZZZsecretZZZ');
    scrub.push('ZZZsecretZZZ');
    expect(JSON.stringify(await svc.read({ file: 'app-2026-10-28.jsonl', limit: 10 }))).not.toContain('ZZZsecretZZZ');
  });

  it('passes the filters on and lists the files', async () => {
    writeFileSync(path.join(dir, 'app-2026-10-28.jsonl'), [line({ level: 'error', msg: 'bad', taskId: 'x' }), line({ msg: 'fine', taskId: 'y' })].join('\n') + '\n');
    const svc = createLogService({ dir, secrets: () => [] });
    expect((await svc.read({ file: 'app-2026-10-28.jsonl', limit: 10, onlyErrors: true })).entries.map((e) => e.title)).toEqual(['bad']);
    expect((await svc.read({ file: 'app-2026-10-28.jsonl', limit: 10, taskId: 'y' })).entries.map((e) => e.title)).toEqual(['fine']);
    expect((await svc.read({ file: 'app-2026-10-28.jsonl', limit: 10, search: 'FINE' })).entries).toHaveLength(1);
    expect(await svc.list()).toEqual([{ name: 'app-2026-10-28.jsonl', size: expect.any(Number) }]);
  });

  it('refuses a file outside the allowed names with a LogError that does not echo the name', async () => {
    const svc = createLogService({ dir, secrets: () => [] });
    for (const file of ['../state.db', 'secret.txt', `${KEY}.jsonl`]) {
      const err = await svc.read({ file, limit: 5 }).catch((e: Error) => e);
      expect(err).toBeInstanceOf(LogError);
      expect((err as Error).message).not.toContain(file);
    }
  });

  it('never changes the files', async () => {
    const p = path.join(dir, 'actions.jsonl');
    const content = line({}) + '\n';
    writeFileSync(p, content);
    const svc = createLogService({ dir, secrets: () => [KEY] });
    await svc.read({ file: 'actions.jsonl', limit: 5 });
    await svc.list();
    expect(readFileSync(p, 'utf8')).toBe(content);
  });
});

describe('log code is read-only (source check)', () => {
  const WRITERS = /\b(writeFile|writeFileSync|appendFile|appendFileSync|unlink|unlinkSync|rename|renameSync|rmSync|rm|truncate|ftruncate|copyFile|mkdir|createWriteStream|chmod|utimes|symlink|link)\b/;
  for (const f of ['src/app/main/log-reader.ts', 'src/app/main/log-service.ts', 'src/app/shared/logs.ts']) {
    it(`${f} has no call that writes or deletes`, () => {
      const code = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      expect(code).not.toMatch(WRITERS);
    });
  }
  it('files are opened for reading only', () => {
    const src = readFileSync('src/app/main/log-reader.ts', 'utf8');
    const modes = [...src.matchAll(/open\([^)]*,\s*'([^']+)'\)/g)].map((m) => m[1]);
    expect(modes.length).toBeGreaterThan(0);
    expect(modes.every((m) => m === 'r')).toBe(true);
  });
});
