import { useCallback, useEffect, useRef, useState } from 'react';
import type { MagnusBridge } from '../shared/chat.js';
import type { LogEntry, LogFileInfo, LogLevel, LogsReadInput } from '../shared/logs.js';
import { errorText } from './texts.js';

export const LOG_PAGE_SIZE = 100;

export interface LogFiltersDraft {
  level: LogLevel | '';
  taskId: string;
  search: string;
  onlyErrors: boolean;
}

export const NO_FILTERS: LogFiltersDraft = { level: '', taskId: '', search: '', onlyErrors: false };

/** Only the filters that are set go to main. */
function requestFor(file: string, filters: LogFiltersDraft, cursor: number | undefined): LogsReadInput {
  const taskId = filters.taskId.trim();
  const search = filters.search.trim();
  return {
    file,
    limit: LOG_PAGE_SIZE,
    ...(cursor !== undefined ? { cursor } : {}),
    ...(filters.level ? { level: filters.level } : {}),
    ...(taskId ? { taskId } : {}),
    ...(search ? { search } : {}),
    ...(filters.onlyErrors ? { onlyErrors: true } : {}),
  };
}

/** The log tab (read-only). main does the reading, the filtering and the cleaning; this hook only asks and shows. */
export function useLogs(bridge: MagnusBridge) {
  const [files, setFiles] = useState<LogFileInfo[] | null>(null);
  const [file, setFile] = useState<string | null>(null);
  const [applied, setApplied] = useState<LogFiltersDraft>(NO_FILTERS);
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [nextCursor, setNextCursor] = useState<number | null>(null);
  const [lastScanned, setLastScanned] = useState({ scanned: 0, size: 0 });
  const [skipped, setSkipped] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  // an answer for an old choice (another file, other filters) must not replace the newer one
  const ticket = useRef(0);

  const read = useCallback(
    async (name: string, filters: LogFiltersDraft, cursor: number | undefined, append: boolean): Promise<void> => {
      const mine = ++ticket.current;
      setLoading(true);
      setError(null);
      const r = await bridge.readLogs(requestFor(name, filters, cursor));
      if (mine !== ticket.current) return;
      setLoading(false);
      if (!r.ok) {
        setError(errorText(r.error));
        return;
      }
      const page = r.data;
      setEntries((current) => {
        if (!append) return page.entries;
        const known = new Set(current.map((e) => e.id));
        return [...current, ...page.entries.filter((e) => !known.has(e.id))];
      });
      setNextCursor(page.nextCursor);
      setLastScanned({ scanned: page.scannedBytes, size: page.fileSize });
      setSkipped((n) => (append ? n : 0) + page.skipped);
      setLoaded(true);
    },
    [bridge],
  );

  useEffect(() => {
    let alive = true;
    void bridge.listLogs().then((r) => {
      if (!alive) return;
      if (!r.ok) {
        setError(errorText(r.error));
        return;
      }
      setFiles(r.data.files);
      const first = r.data.files[0]?.name;
      if (first) {
        setFile(first);
        void read(first, NO_FILTERS, undefined, false);
      } else {
        setLoaded(true);
      }
    });
    return () => {
      alive = false;
    };
  }, [bridge, read]);

  const chooseFile = useCallback(
    (name: string) => {
      setFile(name);
      setEntries([]);
      setNextCursor(null);
      setLoaded(false);
      void read(name, applied, undefined, false);
    },
    [read, applied],
  );

  const applyFilters = useCallback(
    (filters: LogFiltersDraft) => {
      setApplied(filters);
      if (file) void read(file, filters, undefined, false);
    },
    [read, file],
  );

  const reload = useCallback(() => {
    if (file) void read(file, applied, undefined, false);
  }, [read, file, applied]);

  const more = useCallback(() => {
    if (file && nextCursor !== null) void read(file, applied, nextCursor, true);
  }, [read, file, applied, nextCursor]);

  return { files, file, entries, nextCursor, lastScanned, skipped, loading, error, loaded, chooseFile, applyFilters, reload, more };
}
