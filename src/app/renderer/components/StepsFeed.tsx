import { useId, useState } from 'react';
import type { Phase, ToolNote } from '../../shared/chat.js';
import { describeNow, groupSummary, type StepView } from '../../shared/steps.js';
import { Badge, Button, Icon, Spinner, type IconName, type Tone } from './ui/index.js';

export interface StepComment {
  /** How many steps had been seen when the model said it. */
  at: number;
  text: string;
}

const LABEL: Record<string, string> = {
  read_file: 'Чтение файла',
  list_dir: 'Просмотр папки',
  write_file: 'Запись файла',
  browser_open: 'Открытие страницы',
  browser_search: 'Поиск в интернете',
  browser_read: 'Чтение страницы',
  browser_links: 'Ссылки на странице',
  browser_click: 'Нажатие на странице',
  browser_type: 'Ввод на странице',
  browser_scroll: 'Прокрутка страницы',
  browser_back: 'Назад',
  browser_screenshot: 'Снимок страницы',
  mcp_read: 'MCP: чтение',
  mcp_act: 'MCP: действие',
  memory_propose: 'Предложение заметки',
};

const ICON: Record<string, IconName> = {
  read_file: 'logs',
  list_dir: 'logs',
  write_file: 'logs',
  browser_search: 'search',
  mcp_read: 'tools',
  mcp_act: 'tools',
  memory_propose: 'memory',
};

const STATUS: Record<StepView['status'], { tone: Tone; label: string }> = {
  running: { tone: 'accent', label: 'выполняется' },
  waiting: { tone: 'warn', label: 'ждёт одобрения' },
  ok: { tone: 'ok', label: 'ок' },
  error: { tone: 'danger', label: 'ошибка' },
  not_run: { tone: 'neutral', label: 'не выполнено' },
};

export const toolLabel = (tool: string): string => LABEL[tool] ?? tool;
const iconOf = (tool: string): IconName => ICON[tool] ?? (tool.startsWith('browser_') ? 'globe' : 'tools');

export const timeText = (ms: number | undefined): string => {
  if (ms === undefined) return '';
  if (ms < 1000) return `${Math.round(ms)} мс`;
  return `${(ms / 1000).toFixed(1).replace('.', ',')} с`;
};

/** A stored note of an answer as a step. */
export const viewOfNote = (n: ToolNote, i: number): StepView => ({
  id: `note${i}`,
  tool: n.tool,
  status: n.status,
  args: n.args ?? '',
  ...(n.preview !== undefined ? { preview: n.preview } : {}),
  startedAt: 0,
  ...(n.ms !== undefined ? { ms: n.ms } : {}),
});

type Row = { kind: 'step'; step: StepView } | { kind: 'comment'; text: string };

function rowsOf(steps: readonly StepView[], comments: readonly StepComment[]): Row[] {
  const rows: Row[] = [];
  const used = new Set<number>();
  steps.forEach((step, i) => {
    comments.forEach((c, ci) => {
      if (!used.has(ci) && c.at <= i) {
        used.add(ci);
        rows.push({ kind: 'comment', text: c.text });
      }
    });
    rows.push({ kind: 'step', step });
  });
  comments.forEach((c, ci) => {
    if (!used.has(ci)) rows.push({ kind: 'comment', text: c.text });
  });
  return rows;
}

/** The list: an icon, the tool, the short arguments, the short result, the time and the state of each step, in the order of the calls. */
export function StepsList({ steps, comments = [], id }: { steps: readonly StepView[]; comments?: readonly StepComment[]; id?: string }) {
  return (
    <ol className="steps__list" id={id} data-testid="steps-list">
      {rowsOf(steps, comments).map((row, i) =>
        row.kind === 'comment' ? (
          <li key={`c${i}`} className="steps__comment" data-testid="step-comment">
            {row.text}
          </li>
        ) : (
          <li key={row.step.id} className={`steps__item steps__item--${row.step.status}`} data-testid="step">
            <span className="steps__icon">
              <Icon name={iconOf(row.step.tool)} size="sm" />
            </span>
            <span className="steps__main">
              <span className="steps__tool">{toolLabel(row.step.tool)}</span>
              {row.step.args !== '' ? <span className="steps__args">{row.step.args}</span> : null}
              {row.step.preview ? <span className="steps__preview" role={row.step.status === 'error' ? 'alert' : undefined}>{row.step.preview}</span> : null}
            </span>
            <span className="steps__side">
              {row.step.ms !== undefined ? <span className="steps__time">{timeText(row.step.ms)}</span> : null}
              <Badge tone={STATUS[row.step.status].tone}>{STATUS[row.step.status].label}</Badge>
            </span>
          </li>
        ),
      )}
    </ol>
  );
}

/** Under a finished answer: one line ("Прочитал 5 файлов, выполнено 3 команды") that opens the list. */
export function StepsSummary({ tools }: { tools: readonly ToolNote[] }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const steps = tools.map(viewOfNote);
  const errors = steps.filter((s) => s.status === 'error').length;
  return (
    <div className={errors > 0 ? 'steps steps--done steps--has-error' : 'steps steps--done'} data-testid="tools-note">
      <button type="button" className="steps__toggle" aria-expanded={open} aria-controls={listId} onClick={() => setOpen((v) => !v)}>
        <span className={open ? 'steps__chev steps__chev--open' : 'steps__chev'}>
          <Icon name="chevronRight" size="sm" />
        </span>
        <span className="steps__summary" data-testid="steps-summary">{groupSummary(steps) || 'Шаги агента'}</span>
      </button>
      {open ? <StepsList steps={steps} id={listId} /> : null}
    </div>
  );
}

interface FeedProps {
  steps: readonly StepView[];
  comments: readonly StepComment[];
  phase: Phase;
  onStop: () => void;
}

/** While a task runs: the current action in words, the one Stop button, and the list of steps that opens on click. */
export function StepsFeed({ steps, comments, phase, onStop }: FeedProps) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const current = [...steps].reverse().find((s) => s.status === 'running' || s.status === 'waiting');
  const waiting = phase === 'awaiting_approval' || current?.status === 'waiting';
  const status = waiting ? 'Жду вашего решения в окне одобрения…' : describeNow(current?.tool, current?.args ?? '');
  const failed = steps.filter((s) => s.status === 'error').length;
  return (
    <section className="steps steps--live" aria-label="Шаги агента" data-testid="steps-feed">
      <div className="steps__head">
        <p className="steps__status" role="status" data-testid="steps-status">
          {waiting ? <Icon name="alert" size="sm" /> : <Spinner />}
          <span>{status}</span>
        </p>
        <Button variant="danger" size="sm" icon="stop" onClick={onStop} title="Остановить ответ. Уже полученный текст сохранится. Это не «Остановить всё»">
          Стоп
        </Button>
      </div>
      {steps.length > 0 || comments.length > 0 ? (
        <>
          <button type="button" className="steps__toggle" aria-expanded={open} aria-controls={listId} onClick={() => setOpen((v) => !v)}>
            <span className={open ? 'steps__chev steps__chev--open' : 'steps__chev'}>
              <Icon name="chevronRight" size="sm" />
            </span>
            <span className="steps__summary">{`Шаги: ${steps.length}${failed > 0 ? `, ошибок: ${failed}` : ''}`}</span>
          </button>
          {open ? <StepsList steps={steps} comments={comments} id={listId} /> : null}
        </>
      ) : null}
    </section>
  );
}
