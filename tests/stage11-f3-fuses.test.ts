import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EXPECTED_FUSES, FUSE_OFF, FUSE_ON, findConfigFuseProblems, findFuseProblems } from '../scripts/verify-package/fuses.mjs';

// Audit F3: --inspect-brk and NODE_OPTIONS are closed by fuses, before any of our JS runs.

const config = JSON.parse(readFileSync('electron-builder.json', 'utf8')) as { electronFuses: Record<string, boolean> };
const goodWire = Object.fromEntries(EXPECTED_FUSES.map((f) => [f.index, f.enabled ? FUSE_ON : FUSE_OFF]));

describe('F3: fuses', () => {
  it('electron-builder.json sets every fuse as expected', () => {
    expect(findConfigFuseProblems(config.electronFuses)).toEqual([]);
  });
  it('the inspector and NODE_OPTIONS fuses are off, the archive fuses are on', () => {
    expect(config.electronFuses['enableNodeCliInspectArguments']).toBe(false);
    expect(config.electronFuses['enableNodeOptionsEnvironmentVariable']).toBe(false);
    expect(config.electronFuses['runAsNode']).toBe(false);
    expect(config.electronFuses['grantFileProtocolExtraPrivileges']).toBe(false);
    expect(config.electronFuses['enableEmbeddedAsarIntegrityValidation']).toBe(true);
    expect(config.electronFuses['onlyLoadAppFromAsar']).toBe(true);
  });
  it('a correct exe passes', () => {
    expect(findFuseProblems(goodWire)).toEqual([]);
  });
  it('each wrong fuse in the exe is reported by name', () => {
    for (const f of EXPECTED_FUSES) {
      const wire = { ...goodWire, [f.index]: f.enabled ? FUSE_OFF : FUSE_ON };
      expect(findFuseProblems(wire).join(' '), f.name).toContain(f.name);
    }
  });
  it('a missing fuse in the exe is a problem', () => {
    expect(findFuseProblems({}).length).toBe(EXPECTED_FUSES.length);
  });
  it('a config that leaves the inspector on is reported', () => {
    expect(findConfigFuseProblems({ ...config.electronFuses, enableNodeCliInspectArguments: true }).join(' ')).toContain('enableNodeCliInspectArguments');
    const { enableNodeOptionsEnvironmentVariable: _omitted, ...rest } = config.electronFuses;
    expect(findConfigFuseProblems(rest).join(' ')).toContain('enableNodeOptionsEnvironmentVariable');
  });
});
