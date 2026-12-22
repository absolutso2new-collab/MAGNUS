import type { LogFileInfo, LogPage, LogsReadInput } from '../shared/logs.js';
import { listLogFiles, readLogPage } from './log-reader.js';

/**
 * The "Логи" tab: read-only. `secrets` is asked on every read, so a key added a minute ago is cut too.
 */
export function createLogService(deps: { dir: string; secrets: () => readonly (string | undefined)[] }) {
  return {
    list: (): Promise<LogFileInfo[]> => listLogFiles(deps.dir),

    read(input: LogsReadInput): Promise<LogPage> {
      return readLogPage({
        dir: deps.dir,
        file: input.file,
        ...(input.cursor !== undefined ? { cursor: input.cursor } : {}),
        limit: input.limit,
        filters: { level: input.level, taskId: input.taskId, onlyErrors: input.onlyErrors, search: input.search },
        secrets: deps.secrets(),
      });
    },
  };
}

export type LogService = ReturnType<typeof createLogService>;
