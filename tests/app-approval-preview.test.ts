import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApprovalPreview, PREVIEW_CHARS } from '../src/app/main/approval-preview.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

let p: TmpProject;
const build = (tool: string, args: unknown) => buildApprovalPreview(tool, args, { writeRoot: p.sandbox, backupDir: p.backups });

beforeEach(() => void (p = makeTmpProject()));
afterEach(() => p.cleanup());

describe('write_file preview (built from the real arguments)', () => {
  it('a new file: full path inside the sandbox, size, content, "create", plain Russian title', () => {
    const v = build('write_file', { path: 'notes/a.txt', content: 'привет' });
    expect(v).toMatchObject({ title: 'Записать файл', tool: 'write_file', mode: 'create', bytes: Buffer.byteLength('привет'), contentPreview: 'привет', truncated: false, allowable: true });
    expect(v.path).toBe(join(p.sandbox, 'notes', 'a.txt'));
    expect(v.backupNote).toBeUndefined();
  });

  it('an existing file: "overwrite", and it says where the backup will be', () => {
    writeFileSync(join(p.sandbox, 'a.txt'), 'old');
    const v = build('write_file', { path: 'a.txt', content: 'new' });
    expect(v.mode).toBe('overwrite');
    expect(v.backupNote).toContain(p.backups);
  });

  it('shows the first 2000 characters and marks longer content as truncated', () => {
    const long = 'x'.repeat(PREVIEW_CHARS + 500);
    const v = build('write_file', { path: 'a.txt', content: long });
    expect(PREVIEW_CHARS).toBe(2000);
    expect(v.contentPreview).toHaveLength(2000);
    expect(v.truncated).toBe(true);
    expect(v.bytes).toBe(2500);
    const exact = build('write_file', { path: 'a.txt', content: 'y'.repeat(2000) });
    expect(exact.truncated).toBe(false);
  });

  it('the size is in bytes, not characters', () => {
    expect(build('write_file', { path: 'a.txt', content: 'я'.repeat(10) }).bytes).toBe(20);
  });

  it('a path that escapes the sandbox is shown as refused and cannot be allowed', () => {
    for (const bad of ['../outside/x.txt', 'C:\\Windows\\x.txt', 'CON', 'a.txt:stream', '..\\x']) {
      const v = build('write_file', { path: bad, content: 'x' });
      expect(v.allowable, bad).toBe(false);
      expect(v.pathError, bad).toBeTruthy();
      expect(v.path, bad).toBeUndefined();
    }
  });

  it('a junction leading out of the sandbox is refused', () => {
    symlinkSync(p.outside, join(p.sandbox, 'jump'), 'junction');
    const v = build('write_file', { path: 'jump/x.txt', content: 'x' });
    expect(v.allowable).toBe(false);
  });

  it('arguments of the wrong shape cannot be allowed (and the preview does not crash)', () => {
    for (const args of [null, undefined, 'text', 5, [], { path: 5, content: 'x' }, { path: 'a.txt' }, { content: 'x' }, { path: 'a.txt', content: 7 }]) {
      const v = build('write_file', args);
      expect(v.allowable, JSON.stringify(args)).toBe(false);
    }
  });

  it('does not read the existing file (only checks that it exists)', () => {
    mkdirSync(join(p.sandbox, 'dir'));
    const v = build('write_file', { path: 'dir', content: 'x' }); // a folder: the tool would refuse it
    expect(v.allowable).toBe(false);
  });

  it('control characters in the content are kept as text (the window shows them as text only)', () => {
    const v = build('write_file', { path: 'a.txt', content: '<script>alert(1)</script>\u0000\u001b[31m' });
    expect(v.contentPreview).toContain('<script>');
  });
});

describe('preview of a tool without a dedicated view', () => {
  it('shows the arguments as shortened text and stays allowable (the owner decides)', () => {
    const v = build('some_tool', { a: 'x'.repeat(5000) });
    expect(v.title).toContain('some_tool');
    expect(v.rawArgs!.length).toBeLessThanOrEqual(2100);
    expect(v.allowable).toBe(true);
  });
});
