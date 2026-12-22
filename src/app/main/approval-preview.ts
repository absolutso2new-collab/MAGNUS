import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import path from 'node:path';
import type { ApprovalPreview } from '../shared/approval.js';
import { MAX_WRITE_BYTES } from '../../security/file-ops.js';
import { authorizePath, LEVEL_ONE, type RunAccess } from '../../security/access-policy.js';
import { PathGuardError } from '../../security/path-guard.js';
import type { ZoneConfig } from '../../security/zones.js';

export const PREVIEW_CHARS = 2000;
/** Outside the sandbox the owner must see the whole text: longer texts cannot be allowed. */
export const OUTSIDE_PREVIEW_CHARS = 20_000;
const RAW_ARGS_CHARS = 2000;

/** Cuts to `max` UTF-16 units without leaving half of a surrogate pair at the end. */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  const last = head.charCodeAt(head.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? head.slice(0, -1) : head;
}

// Characters that are invisible or change the order of what is shown: made visible as a U+XXXX label. Newline and tab stay.
const HIDDEN = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180E\u200B-\u200F\u2028-\u202E\u2060-\u206F\u2800\u3164\uFE00-\uFE0E\uFEFF\uFFA0\uFFF9-\uFFFB\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]|(?<!\p{Extended_Pictographic})\uFE0F/gu; // U+FE0F right after an emoji is normal and not marked
export function showVisibly(text: string): string {
  return text.replace(HIDDEN, (c) => `‹U+${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}›`);
}

/**
 * What the approval window shows, built from the real arguments of the call (never from the model's text).
 * For write_file the path goes through the same path guard the tool uses; the existing file is only stat-ed, not read.
 */
export function buildApprovalPreview(tool: string, args: unknown, ctx: {
    writeRoot: string;
    backupDir: string;
    /** Forbidden places (default: only the sandbox is known). */
    zones?: ZoneConfig;
    docsRoots?: readonly string[];
    /** Level and chosen folders right now (default: level 1). Only the path is judged here, so localOnly does not matter. */
    access?: () => Pick<RunAccess, 'level' | 'folders'>;
  },
): ApprovalPreview {
  if (tool !== 'write_file') {
    let raw: string;
    try {
      raw = JSON.stringify(args) ?? String(args);
    } catch {
      raw = '[аргументы нельзя показать]';
    }
    return { title: `Действие: ${tool}`, tool, rawArgs: showVisibly(cut(raw, RAW_ARGS_CHARS)), truncated: raw.length > RAW_ARGS_CHARS, allowable: true };
  }

  const base: ApprovalPreview = { title: 'Записать файл', tool, allowable: false };
  const a = args !== null && typeof args === 'object' && !Array.isArray(args) ? (args as Record<string, unknown>) : undefined;
  if (!a || typeof a['path'] !== 'string' || a['path'] === '' || typeof a['content'] !== 'string') {
    return { ...base, pathError: 'Аргументы запроса неверны: нужны путь и текст файла.' };
  }
  const content = a['content'];
  const bytes = Buffer.byteLength(content, 'utf8');
  const contentSha256 = createHash('sha256').update(content, 'utf8').digest('hex');
  const sandboxShown = { bytes, contentSha256, contentPreview: showVisibly(cut(content, PREVIEW_CHARS)), truncated: content.length > PREVIEW_CHARS };
  let shown: typeof sandboxShown = sandboxShown;
  if (bytes > MAX_WRITE_BYTES) return { ...base, ...sandboxShown, pathError: `Текст слишком большой (${bytes} байт, предел ${MAX_WRITE_BYTES}).` };

  let target: string;
  let outsideSandbox = false;
  try {
    const zones = ctx.zones ?? { sandbox: ctx.writeRoot, protectedPaths: [], systemDirs: [] };
    const auth = authorizePath(a['path'], 'write', { ...LEVEL_ONE, ...(ctx.access?.() ?? {}), zones, docsRoots: ctx.docsRoots ?? [] });
    target = auth.real;
    outsideSandbox = !auth.insideSandbox;
    // Outside the sandbox the owner sees everything he approves (up to a limit); a longer text cannot be approved at all.
    if (outsideSandbox) {
      shown = { bytes, contentSha256, contentPreview: showVisibly(cut(content, OUTSIDE_PREVIEW_CHARS)), truncated: content.length > OUTSIDE_PREVIEW_CHARS };
      if (shown.truncated) {
        return { ...base, ...shown, path: showVisibly(target), outsideSandbox: true, pathError: `Текст слишком длинный для просмотра (больше ${OUTSIDE_PREVIEW_CHARS} знаков): вне sandbox такой файл записать нельзя.` };
      }
    }
  } catch (e) {
    const reason = e instanceof PathGuardError ? e.reason : 'invalid';
    return { ...base, ...sandboxShown, pathError: `Путь отклонён защитой (${reason}): запись невозможна.` };
  }

  let exists = false;
  try {
    const st = statSync(target);
    if (!st.isFile()) return { ...base, ...shown, path: showVisibly(target), ...(outsideSandbox ? { outsideSandbox } : {}), pathError: 'Цель существует и не является обычным файлом.' };
    exists = true;
  } catch {
    // does not exist: a new file
  }
  return {
    ...base,
    ...shown,
    path: showVisibly(target),
    ...(outsideSandbox ? { outsideSandbox } : {}),
    mode: exists ? 'overwrite' : 'create',
    ...(exists ? { backupNote: `Старый файл сначала копируется в ${outsideSandbox ? path.join(ctx.backupDir, 'outside') : ctx.backupDir}` } : {}),
    allowable: true,
  };
}
