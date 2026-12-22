import { describe, expect, it } from 'vitest';
import { canonicalJson, hashArgs } from '../src/security/approval-hash.js';

describe('canonicalJson / hashArgs', () => {
  it('the order of keys does not change the hash (the same arguments always give the same hash)', () => {
    expect(hashArgs({ path: 'a.txt', content: 'x' })).toBe(hashArgs({ content: 'x', path: 'a.txt' }));
    expect(hashArgs({ a: { b: 1, c: 2 } })).toBe(hashArgs({ a: { c: 2, b: 1 } }));
  });

  it('any change in the arguments changes the hash', () => {
    const base = hashArgs({ path: 'a.txt', content: 'hello' });
    expect(hashArgs({ path: 'b.txt', content: 'hello' })).not.toBe(base);
    expect(hashArgs({ path: 'a.txt', content: 'hello!' })).not.toBe(base);
    expect(hashArgs({ path: 'a.txt', content: 'hello', extra: 1 })).not.toBe(base);
    expect(hashArgs({ path: 'a.txt' })).not.toBe(base);
    expect(hashArgs({ path: 'a.txt', content: 'HELLO' })).not.toBe(base);
  });

  it('a one-character change deep in a long text is noticed', () => {
    const long = 'x'.repeat(100_000);
    expect(hashArgs({ content: long })).not.toBe(hashArgs({ content: `${long.slice(0, 50_000)}y${long.slice(50_001)}` }));
  });

  it('values are not confused with their text form, and arrays keep their order', () => {
    expect(hashArgs({ n: 1 })).not.toBe(hashArgs({ n: '1' }));
    expect(hashArgs({ v: [1, 2] })).not.toBe(hashArgs({ v: [2, 1] }));
    expect(hashArgs({ v: null })).not.toBe(hashArgs({ v: 'null' }));
  });

  it('is a SHA-256 hex string, and the canonical text is plain JSON with sorted keys', () => {
    expect(hashArgs({ a: 1 })).toMatch(/^[0-9a-f]{64}$/);
    expect(canonicalJson({ b: 2, a: { d: 4, c: 3 } })).toBe('{"a":{"c":3,"d":4},"b":2}');
  });

  it('undefined properties are ignored like JSON does', () => {
    expect(hashArgs({ a: 1, b: undefined })).toBe(hashArgs({ a: 1 }));
  });

  it('unicode is hashed by its content', () => {
    expect(hashArgs({ t: 'привет' })).toBe(hashArgs({ t: 'привет' }));
    expect(hashArgs({ t: 'привет' })).not.toBe(hashArgs({ t: 'приве' }));
  });
});

import { hashToolArgs } from '../src/security/approval-hash.js';

describe('hashToolArgs: the hash covers exactly the fields the tool uses', () => {
  it('write_file: only path and content count, extra keys the model added do not', () => {
    const a = hashToolArgs('write_file', { path: 'a.txt', content: 'x' });
    expect(hashToolArgs('write_file', { content: 'x', path: 'a.txt', note: 'ignored by the tool' })).toBe(a);
  });

  it('write_file: a change of path or content changes the hash', () => {
    const a = hashToolArgs('write_file', { path: 'a.txt', content: 'x' });
    expect(hashToolArgs('write_file', { path: 'a.txt ', content: 'x' })).not.toBe(a);
    expect(hashToolArgs('write_file', { path: 'a.txt', content: 'y' })).not.toBe(a);
  });

  it('a missing field is not the same as an empty one', () => {
    expect(hashToolArgs('write_file', { path: 'a.txt' })).not.toBe(hashToolArgs('write_file', { path: 'a.txt', content: '' }));
  });

  it('a wrong type is not silently turned into a string', () => {
    expect(hashToolArgs('write_file', { path: 'a.txt', content: 5 })).not.toBe(hashToolArgs('write_file', { path: 'a.txt', content: '5' }));
  });

  it('an unknown tool is hashed over all its arguments (nothing is ignored by default)', () => {
    expect(hashToolArgs('other', { a: 1, b: 2 })).not.toBe(hashToolArgs('other', { a: 1 }));
    expect(hashToolArgs('other', { b: 2, a: 1 })).toBe(hashToolArgs('other', { a: 1, b: 2 }));
    // the tool name is part of the hash: the same arguments under another tool name give another hash
    expect(hashToolArgs('other', { a: 1 })).not.toBe(hashToolArgs('another', { a: 1 }));
    expect(hashToolArgs('other', { a: 1 })).not.toBe(hashArgs({ a: 1 }));
  });

  it('the same tool name with different tools never collides', () => {
    expect(hashToolArgs('write_file', { path: 'a', content: 'b' })).not.toBe(hashToolArgs('read_file', { path: 'a' }));
  });
});
