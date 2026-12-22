import { describe, expect, it } from 'vitest';
import { applyToolEvent, describeNow, groupSummary, noteOfStep, stepArgsSummary, stepPreview, type StepView } from '../src/app/shared/steps.js';

const ev = (state: 'call' | 'result' | 'error' | 'not_run', over: Record<string, unknown> = {}) => ({ tool: 'read_file', state, toolCallId: 'c1', ...over }) as never;

describe('stepArgsSummary: short arguments, no secrets, no file contents', () => {
  it('shows the path, the query and the address', () => {
    expect(stepArgsSummary('read_file', { path: 'notes.txt' })).toBe('notes.txt');
    expect(stepArgsSummary('list_dir', { path: 'D:\\' })).toBe('D:\\');
    expect(stepArgsSummary('browser_search', { query: 'что такое Vitest' })).toBe('«что такое Vitest»');
    expect(stepArgsSummary('browser_open', { url: 'https://vitest.dev/guide/' })).toBe('https://vitest.dev/guide/');
  });

  it('never shows the text that is written or typed, only its length', () => {
    const w = stepArgsSummary('write_file', { path: 'a.txt', content: 'MY-PRIVATE-TEXT' });
    expect(w).toContain('a.txt');
    expect(w).not.toContain('PRIVATE');
    expect(w).toContain('15');
    const t = stepArgsSummary('browser_type', { n: 3, text: 'hunter2hunter2' });
    expect(t).not.toContain('hunter2');
    expect(t).toContain('14');
  });

  it('masks keys and tokens in any argument', () => {
    const s = stepArgsSummary('mcp_act', { server: 'x', note: 'use AIzaSyA1234567890abcdefghijklmnopqrstuv now', token: 'abcdef123456' });
    expect(s).not.toContain('AIzaSy');
    expect(s).not.toContain('abcdef123456');
  });

  it('keys named like secrets are hidden whatever the value looks like', () => {
    const s = stepArgsSummary('mcp_act', { password: 'x1', api_key: 'y2', Authorization: 'z3', name: 'ok' });
    expect(s).not.toMatch(/x1|y2|z3/);
    expect(s).toContain('ok');
  });

  it('is cut with a mark and never longer than the limit', () => {
    const s = stepArgsSummary('read_file', { path: 'a'.repeat(1000) });
    expect(s.length).toBeLessThanOrEqual(120);
    expect(s.endsWith('…')).toBe(true);
  });

  it('survives odd input', () => {
    expect(stepArgsSummary('read_file', undefined)).toBe('');
    expect(stepArgsSummary('read_file', null)).toBe('');
    expect(stepArgsSummary('read_file', 'plain')).toBe('plain');
    expect(stepArgsSummary('x', { a: { b: { c: 1 } } }).length).toBeLessThanOrEqual(120);
  });
});

describe('stepPreview: a short result, not the whole content', () => {
  it('cuts, folds lines and masks', () => {
    const p = stepPreview('line1\n\nline2   gsk_abcdefghijklmnopqrstuvwxyz0123 ' + 'x'.repeat(500));
    expect(p.length).toBeLessThanOrEqual(160);
    expect(p).not.toContain('\n');
    expect(p).not.toContain('gsk_abc');
    expect(p.startsWith('line1 line2')).toBe(true);
  });

  it('handles objects and empty values: shows the text part, counts lists, hides paths and unknown shapes', () => {
    expect(stepPreview({ path: 'C:\\Users\\x\\a.txt', content: 'hello there' })).toBe('hello there');
    expect(stepPreview({ entries: [1, 2, 3] })).toBe('элементов: 3');
    expect(stepPreview({ ok: true, files: 3 })).toBe('');
    expect(stepPreview({ path: 'C:\\Users\\x\\a.txt' })).toBe('');
    expect(stepPreview(undefined)).toBe('');
    expect(stepPreview('')).toBe('');
  });
});

describe('describeNow: what is happening, in words', () => {
  it('names the action with the object', () => {
    expect(describeNow('read_file', 'notes.txt')).toBe('Читаю notes.txt…');
    expect(describeNow('browser_search', '«vitest»')).toBe('Ищу в интернете…');
    expect(describeNow('browser_open', 'https://vitest.dev/')).toBe('Открываю страницу…');
    expect(describeNow('write_file', 'a.txt · 5 симв.')).toContain('Записываю');
    expect(describeNow('mcp_act', '')).toContain('MCP');
    expect(describeNow('something_new', '')).toBe('Выполняю something_new…');
    expect(describeNow(undefined, '')).toBe('Думаю…');
  });
});

describe('applyToolEvent: the order and the state of the steps', () => {
  it('a call, then a result: one step, ok, with the time', () => {
    let steps: StepView[] = [];
    steps = applyToolEvent(steps, ev('call', { argsSummary: 'a.txt' }), 1000);
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ tool: 'read_file', status: 'running', args: 'a.txt' });
    steps = applyToolEvent(steps, ev('result', { preview: 'hello' }), 1450);
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ status: 'ok', ms: 450, preview: 'hello' });
  });

  it('steps keep the order of the calls', () => {
    let steps: StepView[] = [];
    steps = applyToolEvent(steps, ev('call', { toolCallId: 'a', tool: 'list_dir' }), 1);
    steps = applyToolEvent(steps, ev('call', { toolCallId: 'b', tool: 'read_file' }), 2);
    steps = applyToolEvent(steps, ev('result', { toolCallId: 'b', tool: 'read_file' }), 3);
    steps = applyToolEvent(steps, ev('result', { toolCallId: 'a', tool: 'list_dir' }), 4);
    expect(steps.map((s) => s.tool)).toEqual(['list_dir', 'read_file']);
    expect(steps.map((s) => s.status)).toEqual(['ok', 'ok']);
  });

  it('an error is an error and carries the short reason', () => {
    let steps = applyToolEvent([], ev('call'), 1);
    steps = applyToolEvent(steps, ev('error', { preview: 'Нет доступа' }), 5);
    expect(steps[0]).toMatchObject({ status: 'error', preview: 'Нет доступа' });
  });

  it('"not_run" is final: a late result does not turn it into success', () => {
    let steps = applyToolEvent([], ev('call'), 1);
    steps = applyToolEvent(steps, ev('not_run'), 2);
    steps = applyToolEvent(steps, ev('result'), 3);
    expect(steps[0]!.status).toBe('not_run');
  });

  it('a result without a call (a lost event) still makes a step', () => {
    const steps = applyToolEvent([], ev('result', { toolCallId: 'z' }), 9);
    expect(steps).toHaveLength(1);
    expect(steps[0]!.status).toBe('ok');
  });

  it('events without an id are told apart by their order', () => {
    let steps = applyToolEvent([], { tool: 'read_file', state: 'call' } as never, 1);
    steps = applyToolEvent(steps, { tool: 'read_file', state: 'result' } as never, 2);
    steps = applyToolEvent(steps, { tool: 'read_file', state: 'call' } as never, 3);
    expect(steps.map((s) => s.status)).toEqual(['ok', 'running']);
  });

  it('a waiting approval marks the running step', () => {
    let steps = applyToolEvent([], ev('call', { tool: 'write_file' }), 1);
    steps = applyToolEvent(steps, { tool: 'write_file', state: 'waiting', toolCallId: 'c1' } as never, 2);
    expect(steps[0]!.status).toBe('waiting');
    steps = applyToolEvent(steps, ev('result', { tool: 'write_file' }), 9);
    expect(steps[0]!.status).toBe('ok');
  });

  it('the list never grows past its limit', () => {
    let steps: StepView[] = [];
    for (let i = 0; i < 400; i++) steps = applyToolEvent(steps, ev('call', { toolCallId: `i${i}` }), i);
    expect(steps.length).toBeLessThanOrEqual(200);
  });
});

describe('groupSummary: the collapsed line', () => {
  const step = (tool: string, status: StepView['status'] = 'ok'): StepView => ({ id: tool + Math.random(), tool, status, args: '', startedAt: 0 });
  it('counts files and commands in Russian', () => {
    const steps = [...Array(5).fill(0).map(() => step('read_file')), ...Array(3).fill(0).map(() => step('mcp_act'))];
    expect(groupSummary(steps)).toBe('Прочитал 5 файлов, выполнено 3 команды');
  });
  it('agrees the number with the word', () => {
    expect(groupSummary([step('read_file')])).toBe('Прочитал 1 файл');
    expect(groupSummary([step('read_file'), step('read_file')])).toBe('Прочитал 2 файла');
    expect(groupSummary(Array(21).fill(0).map(() => step('read_file')))).toBe('Прочитал 21 файл');
    expect(groupSummary([step("mcp_act")])).toBe("Выполнена 1 команда");
  });
  it('web steps and writes have their own words', () => {
    expect(groupSummary([step('browser_search'), step('browser_open'), step('browser_read')])).toBe('Искал в интернете 1 раз, открыл 1 страницу, прочитал 1 страницу');
    expect(groupSummary([step('write_file')])).toBe('Записал 1 файл');
  });
  it('mentions errors', () => {
    expect(groupSummary([step('read_file'), step('read_file', 'error')])).toBe('Прочитал 2 файла, ошибок: 1');
  });
  it('a step that did not run is never counted as done', () => {
    expect(groupSummary([step('write_file', 'not_run')])).toBe('Не выполнено: 1');
    expect(groupSummary([step('read_file'), step('write_file', 'not_run')])).toBe('Прочитал 1 файл, не выполнено: 1');
    expect(groupSummary([step('write_file', 'running')])).toBe('');
  });
  it('is empty for no steps', () => {
    expect(groupSummary([])).toBe('');
  });
});

describe('noteOfStep: what is stored with the answer', () => {
  it('keeps the tool, the status, the short args, the short result and the time', () => {
    const note = noteOfStep({ id: 'x', tool: 'read_file', status: 'ok', args: 'a.txt', preview: 'hi', startedAt: 1, ms: 20 });
    expect(note).toEqual({ tool: 'read_file', status: 'ok', args: 'a.txt', preview: 'hi', ms: 20 });
  });
  it('a step that never finished is stored as not run', () => {
    expect(noteOfStep({ id: 'x', tool: 'read_file', status: 'running', args: '', startedAt: 1 }).status).toBe('not_run');
    expect(noteOfStep({ id: 'x', tool: 'read_file', status: 'waiting', args: '', startedAt: 1 }).status).toBe('not_run');
  });
});
