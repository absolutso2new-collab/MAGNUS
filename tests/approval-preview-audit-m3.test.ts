import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApprovalPreview, OUTSIDE_PREVIEW_CHARS, PREVIEW_CHARS, showVisibly } from '../src/app/main/approval-preview.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

// Audit M3: the owner approves everything that is written, so outside the sandbox he must be able to see all of it.

let p: TmpProject;
let chosen: string;
beforeEach(() => {
  p = makeTmpProject();
  chosen = join(p.root, 'chosen');
  mkdirSync(chosen);
});
afterEach(() => p.cleanup());

const build = (args: unknown, level: 1 | 2 = 2) =>
  buildApprovalPreview('write_file', args, {
    writeRoot: p.sandbox,
    backupDir: p.backups,
    zones: { sandbox: p.sandbox, protectedPaths: [], systemDirs: [] },
    docsRoots: [],
    access: () => ({ level, folders: level === 2 ? [chosen] : [] }),
  });

describe('outside the sandbox the whole text is shown or the write cannot be allowed', () => {
  it('a text longer than the 2000-character sandbox preview but within the outside limit is shown in full', () => {
    const content = 'a'.repeat(PREVIEW_CHARS + 500);
    const v = build({ path: join(chosen, 'n.txt'), content });
    expect(v).toMatchObject({ outsideSandbox: true, allowable: true, truncated: false });
    expect(v.contentPreview).toHaveLength(content.length);
  });
  it('a text over the outside limit cannot be allowed (the owner could not see all of it)', () => {
    const v = build({ path: join(chosen, 'n.txt'), content: 'a'.repeat(OUTSIDE_PREVIEW_CHARS + 1) });
    expect(v.allowable).toBe(false);
    expect(v.pathError).toMatch(/слишком длин/);
  });
  it('exactly at the limit is allowed', () => {
    expect(build({ path: join(chosen, 'n.txt'), content: 'a'.repeat(OUTSIDE_PREVIEW_CHARS) }).allowable).toBe(true);
  });
  it('in the sandbox a long text keeps the old behaviour (cut at 2000, still allowable)', () => {
    const v = build({ path: 'n.txt', content: 'a'.repeat(PREVIEW_CHARS + 1) }, 1);
    expect(v).toMatchObject({ truncated: true, allowable: true });
    expect(v.contentPreview).toHaveLength(PREVIEW_CHARS);
  });
});

describe('the window shows the size and the full SHA-256 of the content', () => {
  it('sha256 of the UTF-8 bytes, in full', () => {
    const content = 'привет, мир';
    const v = build({ path: join(chosen, 'n.txt'), content });
    expect(v.contentSha256).toBe(createHash('sha256').update(content, 'utf8').digest('hex'));
    expect(v.bytes).toBe(Buffer.byteLength(content));
  });
});

describe('invisible and reordering characters are made visible', () => {
  it('bidi override, zero width, control and BOM become labels; normal text and newlines stay', () => {
    expect(showVisibly('a‮b')).toBe('a‹U+202E›b');
    expect(showVisibly('a​b⁦c﻿d')).toBe('a‹U+200B›b‹U+2066›c‹U+FEFF›d');
    expect(showVisibly('x\u0007y\u007Fz\u0085')).toBe('x‹U+0007›y‹U+007F›z‹U+0085›');
    expect(showVisibly('строка 1\n\tстрока 2')).toBe('строка 1\n\tстрока 2');
  });
  it('content and raw arguments are cleaned', () => {
    const v = build({ path: join(chosen, 'n.txt'), content: 'ok‮evil' });
    expect(v.contentPreview).toBe('ok‹U+202E›evil');
    const other = buildApprovalPreview('other_tool', { a: 'x‮y' }, { writeRoot: p.sandbox, backupDir: p.backups });
    expect(other.rawArgs).toContain('‹U+202E›');
    expect(other.rawArgs).not.toContain('‮');
  });
  it('a path with such a character is shown with the label', () => {
    const v = build({ path: join(chosen, 'a​b.txt'), content: 'x' });
    expect(v.path).toBeDefined();
    expect(v.path).not.toContain('​');
    expect(v.path).toContain('‹U+200B›');
  });
});
