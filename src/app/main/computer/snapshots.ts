import { createHash } from 'node:crypto';
import path from 'node:path';
import type { SnapshotRow } from '../../shared/computer.js';
import type { ProcessHost } from './process-host.js';

const MAX_KEPT = 100;
const GIT_TIMEOUT_MS = 5 * 60_000;

/** The folder of the history of one working folder: inside the data folder of the app, out of reach of the agent. */
export const snapshotKey = (folder: string): string => createHash('sha256').update(path.win32.resolve(folder).toLowerCase(), 'utf8').digest('hex').slice(0, 24);

/**
 * Snapshots of the working folders with plain git: the history is kept apart from the folder, so a repository in it is not touched.
 * Honest limit: a repository nested in the folder is stored as a reference only (git does not copy another repository).
 */
export function createSnapshots(deps: {
  host: ProcessHost;
  dataDir: string;
  folders: () => readonly string[];
  env: () => Record<string, string>;
  now: () => number;
  save: (list: SnapshotRow[]) => Promise<void>;
  load: () => Promise<SnapshotRow[]>;
  exists: (p: string) => boolean;
  mkdir: (p: string) => void;
}) {
  let list: SnapshotRow[] = [];
  let loaded = false;
  const load = async () => {
    if (!loaded) {
      list = await deps.load().catch(() => []);
      loaded = true;
    }
  };
  const gitDir = (folder: string) => path.win32.join(deps.dataDir, 'snapshots', `${snapshotKey(folder)}.git`);
  const git = (folder: string, ...args: string[]) => deps.host.runFixed('git', [`--git-dir=${gitDir(folder)}`, `--work-tree=${folder}`, '-c', 'core.autocrlf=false', '-c', 'user.name=Magnus', '-c', 'user.email=magnus@localhost', ...args], { timeoutMs: GIT_TIMEOUT_MS, cwd: folder, env: deps.env() });

  async function makeOne(folder: string, label: string): Promise<string | undefined> {
    deps.mkdir(folder);
    if (!deps.exists(path.win32.join(gitDir(folder), 'HEAD'))) {
      const init = await git(folder, 'init', '-q');
      if (init.code !== 0) return undefined;
    }
    if ((await git(folder, 'add', '-A')).code !== 0) return undefined;
    if ((await git(folder, 'commit', '-q', '--allow-empty', '-m', label || 'снимок')).code !== 0) return undefined;
    const head = await git(folder, 'rev-parse', 'HEAD');
    return head.code === 0 ? head.stdout.trim() : undefined;
  }

  return {
    list: async (): Promise<SnapshotRow[]> => {
      await load();
      return [...list];
    },
    /** One snapshot of every working folder. */
    async make(label: string): Promise<{ ok: boolean; text: string }> {
      await load();
      const made: string[] = [];
      const failed: string[] = [];
      for (const folder of deps.folders()) {
        const id = await makeOne(folder, label);
        if (id === undefined) failed.push(folder);
        else {
          made.push(folder);
          list.push({ folder, id, at: deps.now(), label });
        }
      }
      list = list.slice(-MAX_KEPT);
      await deps.save(list).catch(() => undefined);
      if (made.length === 0) return { ok: false, text: 'Снимок не сделан. Нужен установленный git.' };
      return { ok: true, text: `Снимок сделан: ${made.join(', ')}.${failed.length > 0 ? ` Не удалось: ${failed.join(', ')}.` : ''}` };
    },
    /** Back to one snapshot that this list knows. Only the owner's button calls it. */
    async rollback(folder: string, id: string): Promise<{ ok: boolean; text: string }> {
      await load();
      const known = list.some((s) => s.folder.toLowerCase() === folder.toLowerCase() && s.id === id);
      if (!known) return { ok: false, text: 'Такого снимка нет.' };
      const reset = await git(folder, 'reset', '-q', '--hard', id);
      if (reset.code !== 0) return { ok: false, text: 'Откатить не удалось: git вернул ошибку.' };
      const clean = await git(folder, 'clean', '-q', '-f', '-d');
      return clean.code === 0 ? { ok: true, text: `Папка ${folder} возвращена к снимку.` } : { ok: false, text: 'Файлы снимка возвращены, но новые файлы удалить не удалось.' };
    },
  };
}

export type Snapshots = ReturnType<typeof createSnapshots>;
