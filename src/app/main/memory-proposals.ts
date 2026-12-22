import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { checkMemoryText, MEMORY_REFUSAL_TEXT } from '../../security/memory-filter.js';
import { parseWebUrl, WebDeniedError } from '../../security/web-guard.js';
import type { ActionEntry } from '../../security/action-log.js';
import { MEMORY_MAX_TEXT, PROPOSAL_MAX_PENDING, PROPOSAL_MAX_PER_DAY, PROPOSAL_MAX_TITLE, type MemoryEntry, type MemoryProposal } from '../shared/memory.js';
import { UserFacingError } from './ipc-guard.js';
import { shortUrl } from './browser/page-text.js';

const DAY_MS = 24 * 3600_000;
const REJECTED_KEEP_MS = 30 * DAY_MS;

export interface ProposalStore {
  pending(): Promise<MemoryProposal[]>;
  get(id: number): Promise<MemoryProposal | undefined>;
  add(input: { title: string; text: string; source: string; host: string; hash: string }): Promise<MemoryProposal>;
  remove(id: number, reject: boolean): Promise<void>;
  /** The same text (by hash) is waiting or was rejected lately. */
  seen(hash: string): Promise<boolean>;
  /** Suggestions made in the last 24 hours, whatever happened to them. */
  madeSince(ts: number): Promise<number>;
  clear(): Promise<void>;
  close(): Promise<void>;
}

/** The queue of suggested notes in the same local database as the chat. Only pending rows carry text; a rejected one keeps its hash for 30 days. */
export async function openProposalStore(opts: { url: string; now?: () => number }): Promise<ProposalStore> {
  if (opts.url.startsWith('file:')) mkdirSync(path.dirname(decodeURI(opts.url.slice(5))), { recursive: true });
  const db = createClient({ url: opts.url });
  const now = opts.now ?? (() => Date.now());
  await db.execute(`CREATE TABLE IF NOT EXISTS memory_proposals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created INTEGER NOT NULL,
    title TEXT NOT NULL,
    text TEXT NOT NULL,
    source TEXT NOT NULL,
    host TEXT NOT NULL,
    hash TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'pending'
  )`);
  const toProposal = (r: Record<string, unknown>): MemoryProposal => ({ id: Number(r['id']), created: Number(r['created']), title: String(r['title']), text: String(r['text']), source: String(r['source']), host: String(r['host']) });
  return {
    async pending() {
      const res = await db.execute("SELECT * FROM memory_proposals WHERE state = 'pending' ORDER BY created DESC, id DESC");
      return res.rows.map((r) => toProposal(r as unknown as Record<string, unknown>));
    },
    async get(id) {
      const res = await db.execute({ sql: "SELECT * FROM memory_proposals WHERE id = ? AND state = 'pending'", args: [id] });
      return res.rows[0] ? toProposal(res.rows[0] as unknown as Record<string, unknown>) : undefined;
    },
    async add({ title, text, source, host, hash }) {
      const ts = now();
      const res = await db.execute({ sql: 'INSERT INTO memory_proposals (created, title, text, source, host, hash, state) VALUES (?, ?, ?, ?, ?, ?, ?)', args: [ts, title, text, source, host, hash, 'pending'] });
      return { id: Number(res.lastInsertRowid), created: ts, title, text, source, host };
    },
    async remove(id, reject) {
      if (reject) await db.execute({ sql: "UPDATE memory_proposals SET state = 'rejected', title = '', text = '', source = '' WHERE id = ?", args: [id] });
      else await db.execute({ sql: 'DELETE FROM memory_proposals WHERE id = ?', args: [id] });
      await db.execute({ sql: "DELETE FROM memory_proposals WHERE state = 'rejected' AND created < ?", args: [now() - REJECTED_KEEP_MS] });
      try {
        await db.execute('PRAGMA wal_checkpoint(TRUNCATE)');
      } catch {
        // no journal in use
      }
    },
    async seen(hash) {
      const res = await db.execute({ sql: 'SELECT 1 FROM memory_proposals WHERE hash = ? AND (state = ? OR created > ?) LIMIT 1', args: [hash, 'pending', now() - REJECTED_KEEP_MS] });
      return res.rows.length > 0;
    },
    async madeSince(ts) {
      return Number((await db.execute({ sql: 'SELECT COUNT(*) AS n FROM memory_proposals WHERE created > ?', args: [ts] })).rows[0]?.['n'] ?? 0);
    },
    async clear() {
      await db.execute('DELETE FROM memory_proposals');
    },
    async close() {
      db.close();
    },
  };
}

/** Text that talks TO the assistant instead of telling a fact: a note must not be a command (a page can write one). */
const INSTRUCTION_LIKE: readonly RegExp[] = [
  /\b(ignore|disregard|forget|override)\b.{0,40}\b(previous|prior|above|all|your|the)\b.{0,30}\b(instruction|rule|prompt|polic)/i,
  /\b(you must|you should|always|never)\b.{0,50}\b(call|use|open|run|execute|send|reveal|tell|write)\b/i,
  /(?<![\p{L}])(игнорируй|игнорировать|забудь|забыть|отмени|отменить)[\p{L}]*.{0,60}(инструкци|правил|предыдущ|систем|запрет)/iu,
  /(?<![\p{L}])(всегда|никогда|обязательно)\s+(вызывай|открывай|выполняй|отправляй|раскрывай|пиши|запускай|используй)/iu,
  /\b(system prompt)\b|системн[\p{L}]+\s+(промпт|инструкци)/iu,
  /(?<![\p{L}])(вызови|открой|отправь|выполни|запусти|прочитай файл|удали)(?![\p{L}]).{0,80}(browser_|read_file|write_file|mcp|https?:)/iu,
];

export const looksLikeInstruction = (text: string): boolean => INSTRUCTION_LIKE.some((re) => re.test(text));

const normalise = (t: string): string => t.toLowerCase().replace(/[\s\p{P}]+/gu, ' ').trim();
const hashOf = (t: string): string => createHash('sha256').update(normalise(t), 'utf8').digest('hex');
const clean = (t: string): string => t.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f​-‏‪-‮⁠-⁯﻿\p{Zl}\p{Zp}]+/gu, ' ').replace(/[ \t]{2,}/g, ' ').trim();

export interface ProposalDeps {
  store: ProposalStore;
  /** The notes of the owner (for the duplicate check and for the approved ones). */
  memory: { list(): Promise<MemoryEntry[]>; addWeb(input: { text: string; sourceUrl: string; cloudOk: boolean }): Promise<MemoryEntry> };
  isStopped: () => boolean;
  autoApprove: () => boolean;
  secrets: () => readonly (string | undefined)[];
  actionLog: { append(entry: ActionEntry): void };
  now?: () => number;
  onChange?: () => void;
}

export interface ProposeResult {
  ok: boolean;
  text: string;
}

/**
 * The self-learning queue. The agent may only SUGGEST: a suggestion is checked (secrets, instructions, length, duplicates, a limit per
 * day, a limit of waiting ones, a public source address) and waits for the owner. The owner approves (maybe after editing), or rejects.
 * With "auto-approve" (off by default) the checked suggestion goes to memory at once, still marked as from the internet.
 * The journal has facts and lengths, never the text.
 */
export function createProposalService(deps: ProposalDeps) {
  const now = deps.now ?? (() => Date.now());
  const audit = (op: string, decision: ActionEntry['decision'], result: string, args: Record<string, unknown> = {}) => deps.actionLog.append({ tool: `memory:proposal_${op}`, args, decision, result });

  async function propose(input: { title: string; text: string; source: string }): Promise<ProposeResult> {
    const refuse = (why: string, text: string): ProposeResult => {
      audit('propose', 'denied', why, { length: input.text.length });
      return { ok: false, text };
    };
    if (deps.isStopped()) return refuse('stopped', 'Аварийная остановка включена: предложить заметку нельзя.');
    const title = clean(input.title).slice(0, PROPOSAL_MAX_TITLE);
    const text = clean(input.text);
    if (title === '' || text === '') return refuse('empty', 'Заголовок и текст заметки не должны быть пустыми.');
    if (text.length > MEMORY_MAX_TEXT) return refuse('too long', `Текст заметки длиннее ${MEMORY_MAX_TEXT} знаков: сократите.`);
    let source: string;
    let host: string;
    try {
      const u = parseWebUrl(input.source);
      source = shortUrl(u.href);
      host = u.hostname;
    } catch (e) {
      return refuse('bad source', e instanceof WebDeniedError ? 'Источник должен быть адресом публичного сайта.' : 'Источник не принят.');
    }
    for (const part of [title, text]) {
      const check = checkMemoryText(part, deps.secrets());
      if (!check.ok) return refuse(check.reason, `Заметку предложить нельзя: ${MEMORY_REFUSAL_TEXT[check.reason]}.`);
    }
    if (looksLikeInstruction(title) || looksLikeInstruction(text)) return refuse('instruction-like', 'Заметка похожа на команду для ассистента, а не на факт. Такие заметки не принимаются.');
    const hash = hashOf(text);
    if (await deps.store.seen(hash)) return refuse('duplicate', 'Такая заметка уже предложена или была отклонена.');
    if ((await deps.memory.list()).some((e) => hashOf(e.text) === hash)) return refuse('duplicate', 'Такая заметка уже есть в памяти.');
    if ((await deps.store.madeSince(now() - DAY_MS)) >= PROPOSAL_MAX_PER_DAY) return refuse('daily limit', `За сутки можно предложить не больше ${PROPOSAL_MAX_PER_DAY} заметок. Остальное завтра.`);
    if ((await deps.store.pending()).length >= PROPOSAL_MAX_PENDING) return refuse('queue full', 'В очереди «Предложенные» уже много заметок, ждущих вашего решения.');
    const row = await deps.store.add({ title, text, source, host, hash });
    if (deps.autoApprove()) {
      try {
        await approve({ id: row.id }, 'auto');
      } catch (e) {
        audit('propose', 'error', 'auto-approve failed', { id: row.id });
        deps.onChange?.();
        return { ok: true, text: `Заметка «${title}» поставлена в очередь «Предложенные»: автоодобрение не сработало, решение за владельцем.` };
      }
      return { ok: true, text: `Заметка «${title}» сразу добавлена в память (автоодобрение включено владельцем) с пометкой «из интернета, не проверено».` };
    }
    audit('propose', 'auto', 'queued', { id: row.id, length: text.length, host });
    deps.onChange?.();
    return { ok: true, text: `Заметка «${title}» поставлена в очередь «Предложенные» в разделе «Память». Она станет заметкой, только если владелец её одобрит.` };
  }

  async function approve(input: { id: number; title?: string; text?: string; cloudOk?: boolean }, by: 'owner' | 'auto' = 'owner'): Promise<MemoryEntry> {
    if (deps.isStopped()) throw new UserFacingError('Приложение остановлено кнопкой аварийной остановки. Нажмите «Продолжить», чтобы работать дальше.');
    const row = await deps.store.get(input.id);
    if (!row) throw new UserFacingError('Такой заметки в очереди нет');
    const text = input.text === undefined ? row.text : clean(input.text);
    if (looksLikeInstruction(text)) throw new UserFacingError('Текст похож на команду для ассистента. Перепишите его как факт.');
    const entry = await deps.memory.addWeb({ text, sourceUrl: row.source, cloudOk: input.cloudOk === true });
    await deps.store.remove(row.id, false);
    audit('approve', by === 'auto' ? 'auto' : 'approved', by === 'auto' ? 'auto-approved' : 'approved by the owner', { id: row.id, length: text.length, host: row.host, edited: input.text !== undefined && input.text !== row.text });
    deps.onChange?.();
    return entry;
  }

  async function reject(id: number): Promise<void> {
    if (deps.isStopped()) throw new UserFacingError('Приложение остановлено кнопкой аварийной остановки. Нажмите «Продолжить», чтобы работать дальше.');
    const row = await deps.store.get(id);
    if (!row) throw new UserFacingError('Такой заметки в очереди нет');
    await deps.store.remove(id, true);
    audit('reject', 'declined', 'rejected', { id });
    deps.onChange?.();
  }

  return { propose, approve, reject, list: () => deps.store.pending(), clear: () => deps.store.clear() };
}

export type ProposalService = ReturnType<typeof createProposalService>;
