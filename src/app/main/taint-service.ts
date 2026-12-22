import type { ActionLog } from '../../security/action-log.js';
import { taintKey } from '../../security/access-policy.js';
import type { Logger } from './agent-client.js';

const STORE_KEY = 'tainted_files';
const MAX_MARKS = 5000;

export interface TaintServiceDeps {
  store: { getRaw(key: string): Promise<string | undefined>; setRaw(key: string, value: string): Promise<void> };
  actionLog: Pick<ActionLog, 'append'>;
  log: Logger;
}

/**
 * Files that were written in a run that held personal data (read outside the sandbox, or a marked file).
 * A run that may use the cloud does not read them. The list is sent to the agent with every run. A mark is
 * removed only by the owner, from the access window; the agent can only add marks.
 */
export function createTaintService(deps: TaintServiceDeps) {
  let marks: string[] = [];

  const save = () => deps.store.setRaw(STORE_KEY, JSON.stringify(marks));

  return {
    async load(): Promise<void> {
      try {
        const raw = await deps.store.getRaw(STORE_KEY);
        const parsed: unknown = raw === undefined ? [] : JSON.parse(raw);
        marks = Array.isArray(parsed) ? [...new Set(parsed.filter((x): x is string => typeof x === 'string' && x !== '').map(taintKey))].slice(0, MAX_MARKS) : [];
      } catch (e) {
        marks = [];
        deps.log.error('taint: the saved marks could not be read', { error: e instanceof Error ? e.message : String(e) });
      }
    },

    list: (): string[] => [...marks],

    /** From the agent. The mark stays in memory even if saving fails. */
    async add(realPath: string): Promise<void> {
      const key = taintKey(realPath);
      if (marks.includes(key) || marks.length >= MAX_MARKS) return;
      marks.push(key);
      deps.actionLog.append({ tool: 'setting:tainted_files', args: { action: 'add', path: key }, decision: 'auto', result: 'marked' });
      await save();
    },

    /** From the access window only (the source is fixed by the IPC layer). */
    async clear(realPath: string, source: 'user'): Promise<void> {
      const key = taintKey(realPath);
      if (!marks.includes(key)) return;
      marks = marks.filter((m) => m !== key);
      deps.actionLog.append({ tool: 'setting:tainted_files', args: { action: 'clear', path: key, source }, decision: 'auto', result: 'cleared' });
      await save();
    },
  };
}

export type TaintService = ReturnType<typeof createTaintService>;
