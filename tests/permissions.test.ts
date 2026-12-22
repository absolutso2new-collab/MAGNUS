import { describe, expect, it } from 'vitest';
import { assertPermission, buildToolset, PermissionDeniedError } from '../src/security/permissions.js';

const tools = { read_file: { id: 'read_file' }, write_file: { id: 'write_file' }, mystery_tool: { id: 'mystery_tool' } };

describe('buildToolset (first layer: the agent never sees a disabled tool)', () => {
  it('all flags on: both known tools are given to the agent', () => {
    const set = buildToolset(tools, { readFiles: true, writeFiles: true });
    expect(Object.keys(set).sort()).toEqual(['read_file', 'write_file']);
  });

  it('writeFiles off: write_file is absent', () => {
    const set = buildToolset(tools, { readFiles: true, writeFiles: false });
    expect(Object.keys(set)).toEqual(['read_file']);
    expect('write_file' in set).toBe(false);
  });

  it('readFiles off: read_file is absent', () => {
    expect(Object.keys(buildToolset(tools, { readFiles: false, writeFiles: true }))).toEqual(['write_file']);
  });

  it('all flags off: no tools at all', () => {
    expect(buildToolset(tools, { readFiles: false, writeFiles: false })).toEqual({});
  });

  it('a tool with no flag mapping is denied by default', () => {
    const set = buildToolset(tools, { readFiles: true, writeFiles: true });
    expect('mystery_tool' in set).toBe(false);
  });

  it('missing flags count as off', () => {
    expect(buildToolset(tools, {} as never)).toEqual({});
  });
});

describe('assertPermission (second layer: each tool re-checks)', () => {
  it('throws when the flag is off', () => {
    expect(() => assertPermission({ readFiles: false, writeFiles: true }, 'readFiles')).toThrow(PermissionDeniedError);
  });

  it('passes only on a strict true', () => {
    expect(() => assertPermission({ readFiles: true, writeFiles: false }, 'readFiles')).not.toThrow();
    expect(() => assertPermission({ readFiles: 'yes' as never, writeFiles: false }, 'readFiles')).toThrow(PermissionDeniedError);
  });
});
