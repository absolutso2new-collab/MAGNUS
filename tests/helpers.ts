import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bindRealPath, hashToolArgs } from '../src/security/approval-hash.js';

export interface TmpProject {
  root: string;
  sandbox: string;
  docs: string;
  outside: string;
  /** A folder next to the project, not inside it: stands for another folder or disk of the computer. */
  elsewhere: string;
  backups: string;
  cleanup(): void;
}

/** Throwaway project layout: sandbox/ (rw), docs/ (ro), outside/ (must stay unreachable). */
export function makeTmpProject(): TmpProject {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'magnus-test-')));
  const sandbox = join(root, 'sandbox');
  const docs = join(root, 'docs');
  const outside = join(root, 'outside');
  const elsewhere = realpathSync(mkdtempSync(join(tmpdir(), 'magnus-else-')));
  writeFileSync(join(elsewhere, 'secret.txt'), 'TOP-SECRET');
  const backups = join(root, 'logs', 'backups');
  for (const d of [sandbox, docs, outside]) mkdirSync(d, { recursive: true });
  writeFileSync(join(outside, 'secret.txt'), 'TOP-SECRET');
  writeFileSync(join(docs, 'readme.md'), 'docs text');
  return {
    root,
    sandbox,
    docs,
    outside,
    elsewhere,
    backups,
    cleanup: () => {
      rmSync(root, { recursive: true, force: true });
      rmSync(elsewhere, { recursive: true, force: true });
    },
  };
}

/** The hash main gives an approval of write_file in the sandbox: the arguments plus the real path. */
export const approvedHash = (sandbox: string, args: { path: string; content: string }): string => hashToolArgs('write_file', bindRealPath('write_file', args, join(sandbox, args.path)));
