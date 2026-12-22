import type { Phase } from '../shared/chat.js';

/** All user-facing wording of the chat in one place (Russian). */

export const PHASE_LABEL: Record<Phase, string> = {
  idle: '○ Готов',
  thinking: '◔ Думает…',
  awaiting_approval: '◆ Ждёт одобрения',
  stopped: '■ Остановлено',
};

export const PRIVATE_LABEL = '🔒 Приватно';

/** Why a model was skipped (the router's error kinds): one list for the window and for the notice in the chat. */
export { reasonText } from '../shared/reasons.js';

/** Technical error codes from the main process, in plain words. Anything else is already a readable message. */
const ERROR_LABEL: Record<string, string> = {
  forbidden: 'Запрос отклонён: неизвестный источник.',
  invalid_request: 'Некорректный запрос.',
  internal_error: 'Внутренняя ошибка. Подробности в журнале.',
};
export const errorText = (code: string): string => ERROR_LABEL[code] ?? code;

export const PERMISSION_LABEL: Record<'read' | 'write' | 'cloud', { name: string; hint: string }> = {
  read: { name: 'Чтение', hint: 'Агент может читать файлы в sandbox и docs' },
  write: { name: 'Запись', hint: 'Агент может просить запись в sandbox; каждая запись всё равно требует вашего одобрения' },
  cloud: { name: 'Облако', hint: 'Разрешить облачные модели для неприватных запросов' },
};

const TOOL_STATUS: Record<'ok' | 'error' | 'not_run', string> = { ok: 'выполнен', error: 'ошибка', not_run: 'не выполнен' };

/** The note under an answer. Made from the recorded tool events; undefined = the message is older than the record. */
export function toolsNoteText(tools: ReadonlyArray<{ tool: string; status: 'ok' | 'error' | 'not_run' }> | undefined): string {
  if (tools === undefined) return 'Инструменты: нет данных';
  if (tools.length === 0) return 'Инструменты: не вызывались';
  const list = tools.map((t) => `${t.tool} (${TOOL_STATUS[t.status]})`).join(', ');
  return tools.every((t) => t.status === 'not_run') ? `Инструменты: запрошены, но не выполнены — ${list}` : `Инструменты: вызваны — ${list}`;
}

/** The one-line summary of the tool calls of an answer (the foldable line under it): "использован read_file". */
export function toolSummaryText(tools: ReadonlyArray<{ tool: string; status: 'ok' | 'error' | 'not_run' }>): string {
  const names = (list: ReadonlyArray<{ tool: string }>) => [...new Set(list.map((t) => t.tool))].join(', ');
  const ok = tools.filter((t) => t.status === 'ok');
  const failed = tools.filter((t) => t.status === 'error');
  const notRun = tools.filter((t) => t.status === 'not_run');
  const parts: string[] = [];
  if (ok.length > 0) parts.push(`использован ${names(ok)}`);
  if (failed.length > 0) parts.push(`ошибка: ${names(failed)}`);
  if (notRun.length > 0) parts.push(`запрошен ${names(notRun)}, не выполнен`);
  return parts.join(' · ');
}
