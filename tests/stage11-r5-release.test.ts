import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { findPreflightProblems } from '../scripts/release/rules.mjs';

// R5: the release for another person: a clean tree, the first working version 0.1.0, the checks wired into npm scripts.

describe('R5: the clean tree', () => {
  const good = { porcelain: '', branch: 'stage-11-release', head: 'abc1234' };
  it('a clean tree on a branch passes', () => {
    expect(findPreflightProblems(good)).toEqual([]);
  });
  it('changed and new files stop the build and are named', () => {
    const p = findPreflightProblems({ ...good, porcelain: ' M src/a.ts\n?? data/state.db\n' });
    expect(p).toHaveLength(1);
    expect(p[0]).toContain('src/a.ts');
    expect(p[0]).toContain('data/state.db');
    expect(p[0]).toMatch(/2 changed or new files/);
  });
  it('a detached commit and an unreadable commit stop it', () => {
    expect(findPreflightProblems({ ...good, branch: 'HEAD' }).join(' ')).toMatch(/detached/);
    expect(findPreflightProblems({ ...good, head: '' }).join(' ')).toMatch(/commit/);
  });
});

describe('R5: version and scripts', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string; scripts: Record<string, string> };
  it('the first working version is 0.1.0', () => {
    expect(pkg.version).toBe('0.1.0');
  });
  it('the build checks are scripts: preflight, verify, scan, smoke, mutations', () => {
    expect(pkg.scripts['dist:preflight']).toContain('scripts/release/preflight.mjs');
    expect(pkg.scripts['dist:verify']).toContain('verify-package');
    expect(pkg.scripts['dist:scan']).toContain('scan-package');
    expect(pkg.scripts['dist:smoke']).toContain('packaged-smoke');
    expect(pkg.scripts['mutate']).toContain('scripts/mutate/run.mjs');
  });
  it('the per-user installer is the main one and the per-machine one is a separate command', () => {
    expect(pkg.scripts['dist']).toContain('electron-builder.json');
    expect(pkg.scripts['dist:machine']).toContain('electron-builder.machine.json');
    const machine = JSON.parse(readFileSync('electron-builder.machine.json', 'utf8')) as { nsis: { perMachine: boolean } };
    expect(machine.nsis.perMachine).toBe(true);
  });
  it('the version is shown in the screen "Вопросы" (About)', () => {
    const help = readFileSync('src/app/renderer/components/HelpScreen.tsx', 'utf8');
    expect(help).toContain('data-testid="about"');
    expect(help).toContain('Версия программы');
  });
});
