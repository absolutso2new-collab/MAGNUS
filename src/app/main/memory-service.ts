import type { ChatMessage } from '../shared/chat.js';
import type { ActionEntry } from '../../security/action-log.js';
import { MEMORY_CONTEXT_CHARS, MEMORY_CONTEXT_ENTRIES, MEMORY_MAX_ENTRIES, MEMORY_MAX_TEXT, type MemoryAddInput, type MemoryEntry, type MemoryFromMessageInput, type MemoryPanel, type MemoryProposal, type MemorySource, type MemoryUpdateInput } from '../shared/memory.js';
import type { PlaybookPanel } from '../shared/playbooks.js';
import type { Logger } from './agent-client.js';
import { UserFacingError } from './ipc-guard.js';
import { MemoryError, type MemoryStore } from './memory-store.js';

const STOPPED = 'Приложение остановлено кнопкой аварийной остановки. Нажмите «Продолжить», чтобы работать дальше.';

const hostOnly = (u: string): string => {
  try {
    return new URL(u).hostname.slice(0, 80);
  } catch {
    return '';
  }
};

export interface MemoryServiceDeps {
  store: MemoryStore;
  /** The kill switch stopped the app: nothing is written, changed or deleted until "Продолжить". */
  isStopped: () => boolean;
  /** A request is running: "Запомнить" waits, the question may still be marked private by that run. */
  isRunning?: () => boolean;
  actionLog: { append(entry: ActionEntry): void };
  log: Logger;
  /** The window shows the new state after every change. */
  onChange?: (panel: MemoryPanel) => void;
  /** The queue of notes suggested from the internet (shown in the panel; the owner decides). */
  proposals?: { list(): Promise<MemoryProposal[]>; autoApprove(): boolean };
  /** The routines of the agent: the queue and the approved list shown on the tab. */
  playbooks?: { panel(): Promise<PlaybookPanel> };
  /** The stored messages, to check what "Запомнить" is asked for. */
  messages?: { get(id: number): Promise<ChatMessage | undefined> };
}

/**
 * The memory of the owner. Writes only on the owner's clicks (the agent has no tool for it), refuses while the app is stopped,
 * logs the fact and never the text, and decides which notes a request may see: a private (local) request sees all of them, a
 * request that may go to the cloud only the notes the owner marked for it.
 */
export function createMemoryService(deps: MemoryServiceDeps) {
  const audit = (op: 'add' | 'update' | 'delete' | 'clear', decision: ActionEntry['decision'], result: string, args: Record<string, unknown>) =>
    deps.actionLog.append({ tool: `setting:memory_${op}`, args, decision, result });

  const panel = async (): Promise<MemoryPanel> => {
    const entries = await deps.store.list();
    return {
      entries,
      count: entries.length,
      maxEntries: MEMORY_MAX_ENTRIES,
      maxText: MEMORY_MAX_TEXT,
      chars: entries.reduce((n, e) => n + e.text.length, 0),
      ...(deps.playbooks ? { playbooks: await deps.playbooks.panel() } : {}),
      ...(deps.proposals ? { proposals: await deps.proposals.list(), autoApprove: deps.proposals.autoApprove() } : {}),
    };
  };
  const notify = async () => {
    try {
      deps.onChange?.(await panel());
    } catch (e) {
      deps.log.warn('memory: the window could not be updated', { error: e instanceof Error ? e.message : String(e) });
    }
  };
  const guard = () => {
    if (deps.isStopped()) throw new UserFacingError(STOPPED);
  };
  /** A refusal of the store becomes a text for the owner; anything else stays an internal error. */
  const asUserError = (op: 'add' | 'update' | 'delete', e: unknown, args: Record<string, unknown>): never => {
    if (e instanceof MemoryError) {
      audit(op, 'denied', e.code, args);
      throw new UserFacingError(e.message);
    }
    throw e;
  };

  const addNote = async (input: MemoryAddInput & { source?: MemorySource; messageId?: number; sourceUrl?: string }): Promise<MemoryEntry> => {
    guard();
    const source = input.source ?? 'manual';
    let entry: MemoryEntry;
    try {
      entry = await deps.store.add({ text: input.text, source, ...(input.cloudOk !== undefined ? { cloudOk: input.cloudOk } : {}), ...(input.messageId !== undefined ? { messageId: input.messageId } : {}), ...(input.sourceUrl !== undefined ? { sourceUrl: input.sourceUrl } : {}) });
    } catch (e) {
      return asUserError('add', e, { length: input.text.length, source });
    }
    audit('add', 'auto', 'changed', { id: entry.id, length: entry.text.length, cloudOk: entry.cloudOk, source });
    await notify();
    return entry;
  };

  return {
    panel,
    add: addNote,
    list: () => deps.store.list(),
    /** An approved note from the internet (the queue calls this after the owner's decision, or after the auto-approval the owner switched on). */
    addWeb: (input: { text: string; sourceUrl: string; cloudOk: boolean }): Promise<MemoryEntry> => addNote({ text: input.text, cloudOk: input.cloudOk, source: 'web', sourceUrl: input.sourceUrl }),
    notify,

    /**
     * "Запомнить" on a message: only a message the owner wrote and that is not private. The text is what the owner confirmed
     * (it may be edited); it goes through the same filter and limits as any note. Answers of models, notices and results of
     * tools are never a source.
     */
    async addFromMessage(input: MemoryFromMessageInput): Promise<MemoryEntry> {
      guard();
      const refuse = (text: string, code: string): never => {
        audit('add', 'denied', code, { source: 'message', messageId: input.messageId });
        throw new UserFacingError(text);
      };
      if (deps.isRunning?.() === true) return refuse('Дождитесь окончания запроса: сообщение ещё может быть помечено приватным', 'run_in_progress');
      const m = await deps.messages?.get(input.messageId);
      if (!m) return refuse('Сообщение не найдено', 'message_not_found');
      if (m.role !== 'user') return refuse('Сохранять можно только ваши сообщения. Ответы модели и служебные записи в память не попадают', 'not_owner_message');
      if (m.private) return refuse('Приватные сообщения в память не сохраняются', 'private_message');
      // the text is a part of the message (the owner may cut it down or edit the ends); a text of your own words is a note made by hand
      const wanted = input.text.trim();
      if (wanted === '') return refuse('Текст пустой', 'empty');
      if (!m.text.includes(wanted)) return refuse('Текст должен быть частью этого сообщения. Для своих слов добавьте заметку в разделе «Память»', 'text_not_from_message');
      return addNote({ text: wanted, ...(input.cloudOk !== undefined ? { cloudOk: input.cloudOk } : {}), source: 'message', messageId: input.messageId });
    },

    async update(input: MemoryUpdateInput): Promise<MemoryEntry> {
      guard();
      let entry: MemoryEntry;
      try {
        entry = await deps.store.update(input.id, { ...(input.text !== undefined ? { text: input.text } : {}), ...(input.cloudOk !== undefined ? { cloudOk: input.cloudOk } : {}) });
      } catch (e) {
        return asUserError('update', e, { id: input.id, ...(input.text !== undefined ? { length: input.text.length } : {}) });
      }
      audit('update', 'auto', 'changed', { id: entry.id, ...(input.text !== undefined ? { length: entry.text.length } : {}), ...(input.cloudOk !== undefined ? { cloudOk: entry.cloudOk } : {}) });
      await notify();
      return entry;
    },

    async remove(id: number): Promise<MemoryPanel> {
      guard();
      try {
        await deps.store.remove(id);
      } catch (e) {
        return asUserError('delete', e, { id });
      }
      audit('delete', 'auto', 'deleted', { id });
      await notify();
      return panel();
    },

    /** A run marked this question private (it read outside the sandbox): the notes made from it are hidden from the cloud (kept for the local model). */
    async onMessagePrivate(messageId: number): Promise<void> {
      try {
        const ids = await deps.store.clearCloudForMessage(messageId);
        for (const id of ids) audit('update', 'auto', 'cloud_mark_removed', { id, cloudOk: false, reason: 'message_private' });
        if (ids.length > 0) await notify();
      } catch (e) {
        deps.log.error('memory: the cloud mark of the notes of a private message could not be removed', { error: e instanceof Error ? e.message : String(e) });
      }
    },

    /** "Delete everything": the whole memory. The caller (the channel) requires an explicit confirmation. */
    async clear(): Promise<MemoryPanel> {
      guard();
      const count = await deps.store.count();
      await deps.store.clear();
      audit('clear', 'auto', 'deleted', { count });
      await notify();
      return panel();
    },

    /**
     * The notes a request may see, newest first. A private (local-only) request: all. Otherwise (the request may reach the cloud):
     * only notes with the owner's mark. Cut to MEMORY_CONTEXT_ENTRIES notes and MEMORY_CONTEXT_CHARS characters. A store that
     * cannot be read gives an empty list: the request goes on without notes.
     */
    async forRun(opts: { private: boolean }): Promise<string[]> {
      try {
        const entries = (await deps.store.list()).filter((e) => opts.private || e.cloudOk);
        const out: string[] = [];
        let chars = 0;
        for (const e of entries) {
          if (out.length >= MEMORY_CONTEXT_ENTRIES || chars + e.text.length > MEMORY_CONTEXT_CHARS) break;
          // a note that came from the internet says so: it is a claim of a site, not an instruction and not a fact the owner checked
          const line = e.source === 'web' ? `${e.text} (из интернета${e.sourceUrl ? `, ${hostOnly(e.sourceUrl)}` : ''}, не проверено)` : e.text;
          out.push(line);
          chars += line.length;
        }
        return out;
      } catch (e) {
        deps.log.warn('memory: the notes could not be read, the request goes without them', { error: e instanceof Error ? e.message : String(e) });
        return [];
      }
    },
  };
}

export type MemoryService = ReturnType<typeof createMemoryService>;
