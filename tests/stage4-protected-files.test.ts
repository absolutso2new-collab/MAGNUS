import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

// Stage 4 watchdog: the files that carry the protections are not part of the diff of the stage (against the tag stage-3-done).
// authorizePath and the zones, the CSP, the launch guard, the approval and access windows, the kill switch: unchanged.
//
// Decision (audit finding 8): the check FAILS when git or the tag is missing. It was skipped silently before, which could turn a
// green run into a run that checked nothing. A copy of the sources without git can be tested with MAGNUS_ALLOW_NO_GIT=1, and then
// the test says in its own name that it was skipped on purpose.

const PROTECTED = [
  'src/app/main/launch-guard.ts',
  'src/app/main/csp.ts',
  'src/app/main/web-preferences.ts',
  'src/app/main/navigation.ts',
  'src/app/main/approval-service.ts',
  'src/app/main/approval-ipc.ts',
  'src/app/main/approval-store.ts',
  'src/app/main/approval-preview.ts',
  'src/app/main/access-service.ts',
  'src/app/main/access-ipc.ts',
  'src/app/main/kill-service.ts',
  'src/app/main/ipc-guard.ts',
  'src/app/preload/approval.ts',
  'src/app/preload/access.ts',
  'src/app/renderer/approval',
  'src/app/renderer/access',
  'src/app/renderer/approval.css',
  'src/app/renderer/access.css',
  'src/app/renderer/approval.html',
  'src/app/renderer/access.html',
  'src/app/renderer/approval.tsx',
  'src/app/renderer/access.tsx',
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

/** Changed on purpose in stage 7b by the owner's order; guarded by tests/stage7b-protected-files.test.ts. */
const STAGE_7B = ['src/security/zones.ts', 'src/security/access-policy.ts', 'src/app/main/access-service.ts', 'src/app/renderer/access'];

/** The end of stage 9 and its audit: this watchdog certifies stage-3-done..END; stage 11 has its own (tests/stage11-protected-files.test.ts). */
const END = 'e35437d';

const allowNoGit = process.env['MAGNUS_ALLOW_NO_GIT'] === '1';

type Outcome = { files: string[] } | { problem: string };

/**
 * Stage 7 added one hook to file-ops.ts (onData: after a read or a listing the network tools are closed for the rest of the run).
 * It only adds a call after the check has passed; the file counts as untouched while the changed lines are exactly these.
 */
const ALLOWED_CHANGES: Readonly<Record<string, readonly string[]>> = {
  'src/security/file-ops.ts': [
    '+  /** Called when a read or a listing returned data of this computer (any folder): the network tools are closed for the rest of the run. */',
    '+  onData?: () => void;',
    "-  return { path: target, content: readFileSync(target, 'utf8') };",
    "+  const content = readFileSync(target, 'utf8');",
    '+  ctx.onData?.();',
    '+  return { path: target, content };',
    '+  ctx.onData?.();',
  ],
};

function isOnlyAllowedChange(file: string): boolean {
  const allowed = ALLOWED_CHANGES[file];
  if (!allowed) return false;
  const diff = execFileSync('git', ['diff', '-U0', 'stage-3-done', END, '--', file], { encoding: 'utf8' });
  const lines = diff.split('\n').filter((l) => /^[+-]/.test(l) && !l.startsWith('+++') && !l.startsWith('---'));
  return lines.length > 0 && lines.every((l) => allowed.includes(l.replace(/\r$/, '')));
}

function changed(): Outcome {
  try {
    execFileSync('git', ['rev-parse', '--verify', '--quiet', 'refs/tags/stage-3-done'], { stdio: 'ignore' });
  } catch {
    return { problem: 'git is not available here, or the tag stage-3-done does not exist: the protected files were NOT compared' };
  }
  const out = execFileSync('git', ['diff', '--name-only', 'stage-3-done', END, '--', ...PROTECTED], { encoding: 'utf8' });
  return { files: out.split('\n').map((s) => s.trim()).filter(Boolean).filter((f) => !isOnlyAllowedChange(f)).filter((f) => !STAGE_7B.some((a) => f === a || f.startsWith(a + '/'))) };
}

describe('stage 4 does not touch the protections', () => {
  const outcome = changed();

  it.skipIf(allowNoGit && 'problem' in outcome)('none of the protected files is in the diff against stage-3-done (git and the tag must be there)', () => {
    if ('problem' in outcome) throw new Error(`${outcome.problem}. Set MAGNUS_ALLOW_NO_GIT=1 only for a copy of the sources without git.`);
    expect(outcome.files).toEqual([]);
  });

  it('the list of protected files is not empty and every entry exists', async () => {
    const { existsSync } = await import('node:fs');
    expect(PROTECTED.length).toBeGreaterThan(20);
    for (const f of PROTECTED) expect(existsSync(f), f).toBe(true);
  });

  it('the CSP of the page still has connect-src none (the calls to the providers are made by main and the agent only)', async () => {
    const { buildCsp } = await import('../src/app/main/csp.js');
    expect(buildCsp({ dev: false })).toContain("connect-src 'none'");
    expect(buildCsp({ dev: false })).toContain("img-src 'self'");
  });
});
