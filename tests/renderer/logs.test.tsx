// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LogsBox } from '../../src/app/renderer/components/LogsBox.js';
import type { MagnusBridge } from '../../src/app/shared/chat.js';
import type { LogEntry, LogPage } from '../../src/app/shared/logs.js';

afterEach(cleanup);

const entry = (i: number, over: Partial<LogEntry> = {}): LogEntry => ({ id: `app-2026-10-28.jsonl:${i}`, ts: `2026-10-28T10:00:${String(i).padStart(2, '0')}.000Z`, level: 'info', taskId: 't1', title: `message ${i}`, details: '', causes: [], ...over });
const page = (entries: LogEntry[], over: Partial<LogPage> = {}): LogPage => ({ entries, nextCursor: null, scannedBytes: 1000, skipped: 0, fileSize: 1000, ...over });
const FILES = [
  { name: 'app-2026-10-28.jsonl', size: 2048 },
  { name: 'app-2026-10-27.jsonl', size: 4096 },
  { name: 'actions.jsonl', size: 512 },
];

function fakeBridge(read: (input: Record<string, unknown>) => Promise<unknown> | unknown = () => ({ ok: true, data: page([entry(2), entry(1)]) })) {
  const mocks = {
    listLogs: vi.fn(async () => ({ ok: true, data: { files: FILES } })),
    readLogs: vi.fn(async (input: Record<string, unknown>) => read(input)),
  };
  return { bridge: mocks as unknown as MagnusBridge, mocks };
}
const lastCall = (m: ReturnType<typeof fakeBridge>['mocks']) => m.readLogs.mock.calls.at(-1)![0] as Record<string, unknown>;

describe('LogsBox', () => {
  it('lists the files, opens the newest one and shows its records, newest first', async () => {
    const { bridge, mocks } = fakeBridge();
    render(<LogsBox bridge={bridge} />);
    await screen.findByText('message 2');
    expect(mocks.readLogs).toHaveBeenCalledTimes(1);
    expect(mocks.readLogs).toHaveBeenCalledWith({ file: 'app-2026-10-28.jsonl', limit: 100 });
    const rows = screen.getAllByRole('listitem').map((li) => li.textContent);
    expect(rows[0]).toContain('message 2');
    expect(rows[1]).toContain('message 1');
  });

  it('the file switcher offers the files and reads the chosen one from the start', async () => {
    const { bridge, mocks } = fakeBridge();
    render(<LogsBox bridge={bridge} />);
    await screen.findByText('message 2');
    const select = screen.getByLabelText('Файл') as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(['app-2026-10-28.jsonl', 'app-2026-10-27.jsonl', 'actions.jsonl']);
    fireEvent.change(select, { target: { value: 'actions.jsonl' } });
    await waitFor(() => expect(lastCall(mocks)).toEqual({ file: 'actions.jsonl', limit: 100 }));
  });

  it('filters are sent only when applied, and only the ones that are set', async () => {
    const { bridge, mocks } = fakeBridge();
    render(<LogsBox bridge={bridge} />);
    await screen.findByText('message 2');
    fireEvent.change(screen.getByLabelText('Уровень'), { target: { value: 'warn' } });
    fireEvent.change(screen.getByLabelText('Задача (taskId)'), { target: { value: 'abc123' } });
    fireEvent.change(screen.getByLabelText('Поиск'), { target: { value: 'таймаут' } });
    fireEvent.click(screen.getByLabelText('Только ошибки'));
    expect(mocks.readLogs).toHaveBeenCalledTimes(1); // nothing yet
    fireEvent.click(screen.getByRole('button', { name: 'Показать' }));
    await waitFor(() => expect(mocks.readLogs).toHaveBeenCalledTimes(2));
    expect(lastCall(mocks)).toEqual({ file: 'app-2026-10-28.jsonl', limit: 100, level: 'warn', taskId: 'abc123', search: 'таймаут', onlyErrors: true });
  });

  it('"Загрузить ещё" asks for the next older page with the cursor and appends without repeats', async () => {
    const { bridge, mocks } = fakeBridge((input) => (input.cursor === undefined ? { ok: true, data: page([entry(3), entry(2)], { nextCursor: 400 }) } : { ok: true, data: page([entry(2), entry(1)], { nextCursor: null }) }));
    render(<LogsBox bridge={bridge} />);
    await screen.findByText('message 3');
    fireEvent.click(screen.getByRole('button', { name: 'Загрузить ещё' }));
    await screen.findByText('message 1');
    expect(lastCall(mocks)).toMatchObject({ cursor: 400, limit: 100 });
    expect(screen.getAllByText('message 2')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Загрузить ещё' })).toBeNull();
  });

  it('when the scanned part had no match but the file goes on, it says so and offers to search further', async () => {
    const { bridge, mocks } = fakeBridge((input) => (input.cursor === undefined ? { ok: true, data: page([], { nextCursor: 500, scannedBytes: 4 * 1024 * 1024, fileSize: 90 * 1024 * 1024 }) } : { ok: true, data: page([entry(1)]) }));
    render(<LogsBox bridge={bridge} />);
    await screen.findByText(/Ничего не найдено в просмотренной части/);
    expect(document.body.textContent).toMatch(/4 МБ/);
    fireEvent.click(screen.getByRole('button', { name: 'Искать дальше' }));
    await screen.findByText('message 1');
    expect(lastCall(mocks)).toMatchObject({ cursor: 500 });
  });

  it('an empty file with nothing more to read says "записей нет"', async () => {
    const { bridge } = fakeBridge(() => ({ ok: true, data: page([]) }));
    render(<LogsBox bridge={bridge} />);
    await screen.findByText(/Записей нет/);
  });

  it('shows level, time, task id, details; the chain of causes is folded and opens on a click', async () => {
    const e = entry(5, { level: 'error', title: 'agent failed', details: '{"x":1}', causes: ['Error: outer', 'TypeError: fetch failed', 'Error: connect ECONNREFUSED [ECONNREFUSED]'] });
    const { bridge } = fakeBridge(() => ({ ok: true, data: page([e]) }));
    render(<LogsBox bridge={bridge} />);
    const row = (await screen.findByText('agent failed')).closest('li') as HTMLElement;
    expect(row.textContent).toMatch(/error/i);
    expect(row.textContent).toContain('t1');
    expect(row.textContent).toContain('{"x":1}');
    const fold = row.querySelector('details') as HTMLDetailsElement;
    expect(fold).not.toBeNull();
    expect(fold.open).toBe(false);
    expect(within(fold).getByText(/Причины \(3\)/)).toBeTruthy();
    expect([...fold.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['Error: outer', 'TypeError: fetch failed', 'Error: connect ECONNREFUSED [ECONNREFUSED]']);
    fireEvent.click(within(fold).getByText(/Причины/));
  });

  it('a record without causes has no fold', async () => {
    const { bridge } = fakeBridge();
    render(<LogsBox bridge={bridge} />);
    await screen.findByText('message 2');
    expect(document.querySelector('li details')).toBeNull();
  });

  it('record text is shown as plain text: markup in a log line does not become elements', async () => {
    const evil = '<img src=x onerror=alert(1)><script>alert(2)</script>';
    const { bridge } = fakeBridge(() => ({ ok: true, data: page([entry(1, { title: evil, details: evil, causes: [evil] })]) }));
    render(<LogsBox bridge={bridge} />);
    expect((await screen.findAllByText(evil, { exact: false })).length).toBe(3); // title, details and cause: text, not markup
    expect(document.querySelector('img')).toBeNull();
    expect(document.querySelector('script')).toBeNull();
  });

  it('notes lines that could not be shown', async () => {
    const { bridge } = fakeBridge(() => ({ ok: true, data: page([entry(1)], { skipped: 3 }) }));
    render(<LogsBox bridge={bridge} />);
    await screen.findByText(/не удалось показать: 3/);
  });

  it('an error from main is shown as text', async () => {
    const { bridge } = fakeBridge(() => ({ ok: false, error: 'Этот файл нельзя открыть' }));
    render(<LogsBox bridge={bridge} />);
    await screen.findByText('Этот файл нельзя открыть');
  });

  it('a slow answer for an old choice does not replace the newer one', async () => {
    const resolvers: Array<(v: unknown) => void> = [];
    const { bridge } = fakeBridge(() => new Promise((r) => void resolvers.push(r)));
    render(<LogsBox bridge={bridge} />);
    await waitFor(() => expect(resolvers).toHaveLength(1));
    fireEvent.change(await screen.findByLabelText('Файл'), { target: { value: 'actions.jsonl' } });
    await waitFor(() => expect(resolvers).toHaveLength(2));
    await act(async () => resolvers[1]!({ ok: true, data: page([entry(7, { title: 'from actions' })]) }));
    await act(async () => resolvers[0]!({ ok: true, data: page([entry(8, { title: 'stale answer' })]) }));
    expect(screen.queryByText('stale answer')).toBeNull();
    expect(screen.getByText('from actions')).toBeTruthy();
  });

  it('"Обновить" reads the newest records again', async () => {
    const { bridge, mocks } = fakeBridge();
    render(<LogsBox bridge={bridge} />);
    await screen.findByText('message 2');
    fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));
    await waitFor(() => expect(mocks.readLogs).toHaveBeenCalledTimes(2));
  });

  it('has no way to change anything: no input of a file name, no delete or write controls', async () => {
    const { bridge } = fakeBridge();
    render(<LogsBox bridge={bridge} />);
    await screen.findByText('message 2');
    const buttons = screen.getAllByRole('button').map((b) => b.textContent);
    expect(buttons.join(' ')).not.toMatch(/удал|очист|сохран|записать/i);
    expect(document.querySelectorAll('input[type="file"]').length).toBe(0);
  });
});
