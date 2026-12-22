import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

/**
 * Stage 7b watchdog. The owner asked (level 3 = full access to the computer, with hard boundaries) for changes in exactly
 * four protected files. Everything else that guards the app must stay as it was at the end of stage 7 (commit d345c91):
 * windows of approval and access, launch guard, CSP, navigation, kill switch, the other security modules.
 * The reasons are in docs/STAGE7B-PROGRESS.md.
 */
const BASE = 'd345c91';
/** The end of stage 9 and its audit: this watchdog certifies the range BASE..END only; stage 11 has its own (tests/stage11-protected-files.test.ts). */
const END = 'e35437d';

const ALLOWED = [
  'src/security/zones.ts', // hard boundaries (hardBoundaries, boundaryOpen), system folders readable at level 3 and written only with the tick, registry hives
  'src/security/access-policy.ts', // level 3 options (unlimited, systemWrite) and the check of the deadline
  'src/app/main/access-service.ts', // duration of level 3 (saved, "no limit"), the tick for system folders
  'src/app/renderer/access/AccessApp.tsx', // the text of the consent and the captions of its buttons only
];

const NEVER = [
  'src/app/main/launch-guard.ts',
  'src/app/main/csp.ts',
  'src/app/main/web-preferences.ts',
  'src/app/main/navigation.ts',
  'src/app/main/approval-service.ts',
  'src/app/main/approval-ipc.ts',
  'src/app/main/approval-store.ts',
  'src/app/main/approval-preview.ts',
  'src/app/main/access-ipc.ts',
  'src/app/main/kill-service.ts',
  'src/app/main/ipc-guard.ts',
  'src/app/preload/approval.ts',
  'src/app/preload/access.ts',
  'src/app/renderer/approval',
  'src/app/renderer/approval.css',
  'src/app/renderer/access.css',
  'src/app/renderer/approval.html',
  'src/app/renderer/access.html',
  'src/app/renderer/approval.tsx',
  'src/app/renderer/access.tsx',
  'src/security/path-guard.ts',
  'src/security/approval-gate.ts',
  'src/security/approval-hash.ts',
  'src/security/approvals.ts',
  'src/security/permissions.ts',
  'src/security/file-ops.ts',
  'src/security/atomic-write.ts',
];

const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' });

describe('stage 7b does not touch what it was not asked to touch', () => {
  it('the base commit is there', () => {
    expect(git('rev-parse', '--verify', `${BASE}^{commit}`).trim()).toMatch(/^[0-9a-f]{40}$/);
  });

  it('none of the other protected files is changed since the end of stage 7', () => {
    const out = git('diff', '--name-only', BASE, END, '--', ...NEVER);
    expect(out.split('\n').map((s) => s.trim()).filter(Boolean)).toEqual([]);
  });

  it('the access window changed in text only: no click handler, no bridge call, no timer, no state was removed or added', () => {
    const diff = git('diff', '-U0', BASE, END, '--', 'src/app/renderer/access/AccessApp.tsx');
    const changed = diff.split('\n').filter((l) => /^[+-]/.test(l) && !l.startsWith('+++') && !l.startsWith('---'));
    for (const line of changed) {
      expect(line, line).not.toMatch(/onClick|bridge\.|detail|disabled=|useState|useEffect|setTimeout|setInterval|isTrusted|confirm\(/);
    }
  });

  it('the hard boundaries of the zones are still in the code', () => {
    const zones = git('show', 'HEAD:src/security/zones.ts');
    expect(zones).toMatch(/hardBoundaries/);
    expect(zones).toMatch(/system32/);
    expect(zones).toMatch(/CREDENTIAL_STORE/);
  });
});
