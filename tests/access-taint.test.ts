import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AccessDeniedError, authorizePath, taintKey, type AccessPolicy } from '../src/security/access-policy.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

// Audit M5: a file written in a run that read personal data outside the sandbox is marked;
// a run that may use the cloud refuses to read it.

let p: TmpProject;
beforeEach(() => {
  p = makeTmpProject();
  writeFileSync(join(p.sandbox, 'summary.txt'), 'derived from a personal file');
  writeFileSync(join(p.sandbox, 'clean.txt'), 'nothing personal');
  mkdirSync(join(p.docs, 'sub'), { recursive: true });
  writeFileSync(join(p.docs, 'sub', 'note.md'), 'derived and saved in docs');
});
afterEach(() => p.cleanup());

const policy = (over: Partial<AccessPolicy> = {}): AccessPolicy => ({
  level: 1,
  folders: [],
  localOnly: false,
  zones: { sandbox: p.sandbox, protectedPaths: [], systemDirs: [] },
  docsRoots: [p.docs],
  tainted: [taintKey(join(p.sandbox, 'summary.txt')), taintKey(join(p.docs, 'sub', 'note.md'))],
  ...over,
});
const denial = (fn: () => unknown): AccessDeniedError => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(AccessDeniedError);
    return e as AccessDeniedError;
  }
  return expect.unreachable('expected a refusal');
};

describe('a marked file in a run that may use the cloud', () => {
  it('in the sandbox: read is refused with the "Private only" text', () => {
    const e = denial(() => authorizePath('summary.txt', 'read', policy()));
    expect(e.category).toBe('tainted');
    expect(e.message).toMatch(/Private/);
  });
  it('in docs: read is refused too', () => {
    expect(denial(() => authorizePath(join(p.docs, 'sub', 'note.md'), 'read', policy())).category).toBe('tainted');
  });
  it('the match ignores letter case of the path', () => {
    expect(denial(() => authorizePath('SUMMARY.TXT', 'read', policy())).category).toBe('tainted');
  });
  it('an unmarked file is read as before', () => {
    expect(authorizePath('clean.txt', 'read', policy()).zone).toBe('sandbox');
  });
  it('writing a marked file is not blocked by the mark (it is only about reading by a cloud run)', () => {
    expect(authorizePath('summary.txt', 'write', policy()).zone).toBe('sandbox');
  });
});

describe('a local-only run', () => {
  it('may read a marked file, and is told it was marked (the run must turn private)', () => {
    const r = authorizePath('summary.txt', 'read', policy({ localOnly: true }));
    expect(r).toMatchObject({ zone: 'sandbox', tainted: true });
  });
  it('an unmarked file is not reported as marked', () => {
    expect(authorizePath('clean.txt', 'read', policy({ localOnly: true })).tainted).toBeFalsy();
  });
});

describe('no list means nothing is marked', () => {
  it('reads work', () => {
    const { tainted: _t, ...rest } = policy();
    expect(authorizePath('summary.txt', 'read', rest as AccessPolicy).zone).toBe('sandbox');
  });
});
