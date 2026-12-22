import { redact } from '../../core/redact.js';
import type { ToolNote } from './chat.js';

/** One step of the agent as the window shows it: a tool call that our code saw in the real stream. */
export interface StepView {
  id: string;
  tool: string;
  status: 'running' | 'waiting' | 'ok' | 'error' | 'not_run';
  /** Short, masked arguments. Never the text of a file that is written or typed. */
  args: string;
  /** Short, masked beginning of the result. */
  preview?: string;
  startedAt: number;
  ms?: number;
}

/** The part of a tool event that the steps use. */
export interface StepEvent {
  tool: string;
  state: 'call' | 'result' | 'error' | 'not_run' | 'waiting';
  toolCallId?: string;
  argsSummary?: string;
  preview?: string;
}

const ARGS_LIMIT = 120;
const PREVIEW_LIMIT = 160;
export const MAX_STEPS = 200;
const SECRET_KEY = /pass|pwd|secret|token|key|auth|cookie|credential|session/i;

const cut = (text: string, limit: number): string => (text.length <= limit ? text : `${text.slice(0, limit - 1)}…`);
const tidy = (text: string): string => redact(text, []).replace(/\s+/g, ' ').trim();

const scalar = (v: unknown): string => {
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return String(v);
  try {
    return JSON.stringify(v) ?? '';
  } catch {
    return '';
  }
};

/** The arguments of a call in a few words: the path, the query, the address. Secrets are hidden, written or typed text is only counted. */
export function stepArgsSummary(tool: string, args: unknown): string {
  if (args === undefined || args === null) return '';
  if (typeof args === 'string') return cut(tidy(args), ARGS_LIMIT);
  if (typeof args !== 'object') return cut(tidy(String(args)), ARGS_LIMIT);
  const a = args as Record<string, unknown>;
  const str = (k: string): string => (typeof a[k] === 'string' ? (a[k] as string) : '');
  const n = typeof a['n'] === 'number' ? a['n'] : undefined;
  let text: string;
  switch (tool) {
    case 'read_file':
    case 'list_dir':
      text = str('path');
      break;
    case 'write_file':
      text = `${str('path')} · ${str('content').length} симв.`;
      break;
    case 'browser_search':
      text = str('query') === '' ? '' : `«${str('query')}»`;
      break;
    case 'browser_open':
      text = str('url').split('?')[0] ?? '';
      break;
    case 'browser_type':
      text = `#${n ?? '?'}, ${str('text').length} симв.`;
      break;
    case 'browser_click':
      text = `#${n ?? '?'}`;
      break;
    default: {
      text = Object.entries(a)
        .map(([k, v]) => `${k}=${SECRET_KEY.test(k) ? '***' : cut(scalar(v), 40)}`)
        .join(', ');
    }
  }
  return cut(tidy(text), ARGS_LIMIT);
}

/** The beginning of a result in one masked line. */
export function stepPreview(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return cut(tidy(value), PREVIEW_LIMIT);
  if (typeof value === 'object') {
    // only the parts that are meant to be read; a path, a size or an unknown shape is not shown
    const o = value as Record<string, unknown>;
    for (const key of ['content', 'text', 'error', 'message', 'summary']) {
      if (typeof o[key] === 'string') return cut(tidy(o[key] as string), PREVIEW_LIMIT);
    }
    for (const key of ['entries', 'files', 'items']) {
      if (Array.isArray(o[key])) return `элементов: ${(o[key] as unknown[]).length}`;
    }
    return '';
  }
  return cut(tidy(scalar(value)), PREVIEW_LIMIT);
}

/** What is happening now, in words, for the status line. */
export function describeNow(tool: string | undefined, args: string): string {
  if (tool === undefined) return 'Думаю…';
  const subject = args.split(' · ')[0] ?? '';
  switch (tool) {
    case 'read_file':
      return `Читаю ${subject === '' ? 'файл' : subject}…`;
    case 'list_dir':
      return `Смотрю папку${subject === '' ? '' : ` ${subject}`}…`;
    case 'write_file':
      return `Записываю ${subject === '' ? 'файл' : subject}…`;
    case 'browser_search':
      return 'Ищу в интернете…';
    case 'browser_open':
      return 'Открываю страницу…';
    case 'browser_read':
      return 'Читаю страницу…';
    case 'browser_links':
      return 'Смотрю ссылки на странице…';
    case 'browser_click':
      return 'Нажимаю на элемент страницы…';
    case 'browser_type':
      return 'Ввожу текст на странице…';
    case 'browser_scroll':
      return 'Прокручиваю страницу…';
    case 'browser_back':
      return 'Возвращаюсь на предыдущую страницу…';
    case 'browser_screenshot':
      return 'Делаю снимок страницы…';
    case 'mcp_read':
    case 'mcp_act':
      return 'Вызываю инструмент MCP…';
    default:
      return `Выполняю ${tool}…`;
  }
}

/** Adds the event to the list of steps. Order is the order of the calls; "not_run" is final. */
export function applyToolEvent(steps: readonly StepView[], e: StepEvent, now: number): StepView[] {
  const list = [...steps];
  const open = (s: StepView) => s.status === 'running' || s.status === 'waiting';
  let at = e.toolCallId !== undefined ? list.findIndex((s) => s.id === e.toolCallId) : -1;
  if (at < 0 && e.toolCallId === undefined && e.state !== 'call') {
    for (let i = list.length - 1; i >= 0; i--) {
      const s = list[i]!;
      if (s.tool === e.tool && open(s)) {
        at = i;
        break;
      }
    }
  }
  if (e.state === 'call') {
    if (at >= 0) {
      list[at] = { ...list[at]!, args: e.argsSummary ?? list[at]!.args };
    } else {
      list.push({ id: e.toolCallId ?? `n${list.length}`, tool: e.tool, status: 'running', args: e.argsSummary ?? '', startedAt: now });
    }
  } else {
    if (at < 0) {
      list.push({ id: e.toolCallId ?? `n${list.length}`, tool: e.tool, status: 'running', args: e.argsSummary ?? '', startedAt: now });
      at = list.length - 1;
    }
    const s = list[at]!;
    if (s.status === 'not_run') return list.slice(-MAX_STEPS);
    if (e.state === 'waiting') {
      if (open(s)) list[at] = { ...s, status: 'waiting' };
    } else {
      const status = e.state === 'result' ? 'ok' : e.state === 'error' ? 'error' : 'not_run';
      list[at] = { ...s, status, ms: Math.max(0, now - s.startedAt), ...(e.preview !== undefined && e.preview !== '' ? { preview: e.preview } : {}), ...(e.argsSummary !== undefined && s.args === '' ? { args: e.argsSummary } : {}) };
    }
  }
  return list.slice(-MAX_STEPS);
}

const plural = (n: number, one: string, few: string, many: string): string => {
  const m100 = n % 100;
  const m10 = n % 10;
  if (m100 >= 11 && m100 <= 14) return many;
  if (m10 === 1) return one;
  if (m10 >= 2 && m10 <= 4) return few;
  return many;
};

type Category = 'read_file' | 'list_dir' | 'write_file' | 'search' | 'open' | 'read_page' | 'browser' | 'note' | 'command';
const CATEGORY: Record<string, Category> = {
  read_file: 'read_file',
  list_dir: 'list_dir',
  write_file: 'write_file',
  browser_search: 'search',
  browser_open: 'open',
  browser_read: 'read_page',
  browser_links: 'browser',
  browser_click: 'browser',
  browser_type: 'browser',
  browser_scroll: 'browser',
  browser_back: 'browser',
  browser_screenshot: 'browser',
  memory_propose: 'note',
};

const PHRASE: Record<Category, (n: number) => string> = {
  read_file: (n) => `прочитал ${n} ${plural(n, 'файл', 'файла', 'файлов')}`,
  list_dir: (n) => `просмотрел ${n} ${plural(n, 'папку', 'папки', 'папок')}`,
  write_file: (n) => `записал ${n} ${plural(n, 'файл', 'файла', 'файлов')}`,
  search: (n) => `искал в интернете ${n} ${plural(n, 'раз', 'раза', 'раз')}`,
  open: (n) => `открыл ${n} ${plural(n, 'страницу', 'страницы', 'страниц')}`,
  read_page: (n) => `прочитал ${n} ${plural(n, 'страницу', 'страницы', 'страниц')}`,
  browser: (n) => `сделал ${n} ${plural(n, 'действие', 'действия', 'действий')} в браузере`,
  note: (n) => `предложил ${n} ${plural(n, 'заметку', 'заметки', 'заметок')}`,
  command: (n) => `${n % 10 === 1 && n % 100 !== 11 ? 'выполнена' : 'выполнено'} ${n} ${plural(n, 'команда', 'команды', 'команд')}`,
};

/** "Прочитал 5 файлов, выполнено 3 команды": the collapsed line of a finished group of steps. */
export function groupSummary(steps: readonly StepView[]): string {
  if (steps.length === 0) return '';
  const counts = new Map<Category, number>();
  for (const s of steps) {
    if (s.status !== 'ok' && s.status !== 'error') continue; // a step that did not run is not counted as done
    const c = CATEGORY[s.tool] ?? 'command';
    counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  const parts = [...counts.entries()].map(([c, n]) => PHRASE[c](n));
  const errors = steps.filter((s) => s.status === 'error').length;
  if (errors > 0) parts.push(`ошибок: ${errors}`);
  const notRun = steps.filter((s) => s.status === 'not_run').length;
  if (notRun > 0) parts.push(`не выполнено: ${notRun}`);
  const text = parts.join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The form that is stored with the answer. A step that never finished is stored as "not run". */
export function noteOfStep(s: StepView): ToolNote {
  const status = s.status === 'ok' || s.status === 'error' ? s.status : 'not_run';
  return { tool: s.tool, status, ...(s.args !== '' ? { args: s.args } : {}), ...(s.preview !== undefined && s.preview !== '' ? { preview: s.preview } : {}), ...(s.ms !== undefined ? { ms: s.ms } : {}) };
}
