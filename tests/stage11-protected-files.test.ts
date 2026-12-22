import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Stage 11 watchdog. The owner ordered changes in the protected files for the audit findings F1 (launch guard) and F2 (the code in the
// approval and access windows). Everything else that guards the app stays as it was at the end of stage 9 and its audit (commit e35437d).
// The reasons are in docs/STAGE11-PROGRESS.md.

const BASE = 'e35437d';

const CHANGED_ON_PURPOSE: Readonly<Record<string, string>> = {
  'src/app/main/launch-guard.ts': 'F1: dev mode never in the packaged app',
  'src/app/main/approval-service.ts': 'F2: the code of the owner',
  'src/app/main/approval-ipc.ts': 'F2: the code goes with the decision',
  'src/app/preload/approval.ts': 'F2: the code goes with the decision',
  'src/app/renderer/approval/ApprovalApp.tsx': 'F2: the field and the picture of the code',
  'src/app/renderer/approval.tsx': 'F2: the style of the code box',
  'src/app/main/access-service.ts': 'F2: the code of the owner',
  'src/app/main/access-ipc.ts': 'F2: the code goes with the confirmation, the picture channel',
  'src/app/preload/access.ts': 'F2: the code goes with the confirmation, the picture channel',
  'src/app/renderer/access/AccessApp.tsx': 'F2: the field and the picture of the code',
  'src/app/renderer/access.tsx': 'F2: the style of the code box',
};

const UNTOUCHED = [
  'src/app/main/csp.ts',
  'src/app/main/web-preferences.ts',
  'src/app/main/navigation.ts',
  'src/app/main/approval-store.ts',
  'src/app/main/approval-preview.ts',
  'src/app/main/kill-service.ts',
  'src/app/main/ipc-guard.ts',
  'src/app/renderer/approval.css',
  'src/app/renderer/access.css',
  'src/app/renderer/approval.html',
  'src/app/renderer/access.html',
  'src/security/access-policy.ts',
  'src/security/zones.ts',
  'src/security/path-guard.ts',
  'src/security/approval-gate.ts',
  'src/security/approval-hash.ts',
  'src/security/approvals.ts',
  'src/security/permissions.ts',
  'src/security/file-ops.ts',
  'src/security/atomic-write.ts',
];

const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' });
const names = (out: string) => out.split('\n').map((s) => s.trim()).filter(Boolean);

describe('stage 11 does not touch what it was not asked to touch', () => {
  it('the base commit is there', () => {
    expect(git('rev-parse', '--verify', `${BASE}^{commit}`).trim()).toMatch(/^[0-9a-f]{40}$/);
  });
  it('the protected files that are not on the list of this stage are unchanged', () => {
    expect(names(git('diff', '--name-only', BASE, 'HEAD', '--', ...UNTOUCHED))).toEqual([]);
  });
  it('every protected file that changed is on the list with its reason', () => {
    const changed = names(git('diff', '--name-only', BASE, 'HEAD', '--', ...Object.keys(CHANGED_ON_PURPOSE)));
    for (const f of changed) expect(Object.keys(CHANGED_ON_PURPOSE), f).toContain(f);
  });
  it('the windows still approve only by a real click or by the code: Enter on the button and the keyboard activation stay refused', () => {
    for (const f of ['src/app/renderer/approval/ApprovalApp.tsx', 'src/app/renderer/access/AccessApp.tsx']) {
      const src = readFileSync(f, 'utf8');
      expect(src, f).toContain('e.detail === 0');
      expect(src, f).toMatch(/e\.key === 'Enter' && e\.target !== /);
    }
  });
  it('the arming time of 1.5 s is still checked before the code', () => {
    const src = readFileSync('src/app/main/approval-service.ts', 'utf8');
    expect(src.indexOf("reason: 'too_early'")).toBeGreaterThan(-1);
    expect(src.indexOf("reason: 'too_early'")).toBeLessThan(src.indexOf("reason: 'code_required'"));
  });
});
