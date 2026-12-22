import { readdirSync, lstatSync, unlinkSync } from 'node:fs';
import path from 'node:path';

const FILES = ['agent-runs.db', 'agent-runs.db-wal', 'agent-runs.db-shm', 'agent-runs.db-journal'];

/**
 * The snapshots of runs that waited for an approval (Mastra) hold what the tools returned, including text read outside
 * the sandbox. A run never survives a restart of the app (waiting requests are closed as abandoned), so the snapshots
 * are removed when the agent process starts. Returns how many files were removed.
 */
export function removeStaleRunStorage(dataDir: string): number {
  let removed = 0;
  let present: string[];
  try {
    present = readdirSync(dataDir);
  } catch {
    return 0;
  }
  for (const name of FILES.filter((f) => present.includes(f))) {
    const file = path.join(dataDir, name);
    try {
      if (!lstatSync(file).isFile()) continue;
      unlinkSync(file);
      removed += 1;
    } catch {
      // a file that cannot be removed now stays; the next start tries again
    }
  }
  return removed;
}
