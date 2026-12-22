import { describe, expect, it } from 'vitest';
import { createQuickActions, type QuickDeps, type QuickWindow } from '../src/app/main/computer/quick-actions.js';
import { findWindows, normName, translit } from '../src/app/main/computer/window-match.js';
import { computerArgsSchemas, type AppEntry, type ComputerCallMessage } from '../src/app/shared/computer.js';

const W = (hwnd: number, title: string, process: string) => ({ hwnd, title, process });
const LIST = [W(1, 'Диспетчер задач', 'Taskmgr.exe'), W(2, 'Aurogram', 'Aurogram.exe'), W(3, 'Работа – Google Chrome', 'chrome.exe'), W(4, 'Новая вкладка – Google Chrome', 'chrome.exe'), W(5, 'Калькулятор', 'CalculatorApp.exe')];

describe('translit and normName', () => {
  it('writes Russian names with Latin letters', () => {
    expect(translit('аурограм')).toBe('aurogram');
    expect(translit('Телеграм')).toBe('Telegram'.toLowerCase());
    expect(normName('Aurogram.exe')).toBe('aurogram');
    expect(normName('  Google Chrome ')).toBe('googlechrome');
  });
});

describe('findWindows', () => {
  it('finds a window by the name of the program in Russian or English', () => {
    expect(findWindows(LIST, 'аурограм').map((w) => w.hwnd)).toEqual([2]);
    expect(findWindows(LIST, 'Aurogram').map((w) => w.hwnd)).toEqual([2]);
    expect(findWindows(LIST, 'aurogram.exe').map((w) => w.hwnd)).toEqual([2]);
  });
  it('a process name beats a word in a title, and several windows of one program all come back', () => {
    expect(findWindows(LIST, 'chrome').map((w) => w.hwnd)).toEqual([3, 4]);
  });
  it('finds by a part of the title', () => {
    expect(findWindows(LIST, 'диспетчер').map((w) => w.hwnd)).toEqual([1]);
    expect(findWindows(LIST, 'новая вкладка').map((w) => w.hwnd)).toEqual([4]);
  });
  it('nothing for an unknown name or a too short one', () => {
    expect(findWindows(LIST, 'фотошоп')).toEqual([]);
    expect(findWindows(LIST, 'a')).toEqual([]);
    expect(findWindows(LIST, '   ')).toEqual([]);
  });
});

describe('the window argument of the screen tools', () => {
  it('takes a handle or a name', () => {
    for (const tool of ['focus_window', 'screen_read', 'screen_ocr', 'screen_capture', 'ui_tree'] as const) {
      const schema = computerArgsSchemas[tool] as { safeParse: (v: unknown) => { success: boolean } };
      expect(schema.safeParse({ window: 12 }).success, tool).toBe(true);
      expect(schema.safeParse({ window: 'Aurogram' }).success, tool).toBe(true);
      expect(schema.safeParse({ window: '' }).success, tool).toBe(false);
    }
  });
  it('destructive window tools still take only a handle', () => {
    const close = computerArgsSchemas['close_window'] as { safeParse: (v: unknown) => { success: boolean } };
    expect(close.safeParse({ window: 'Aurogram' }).success).toBe(false);
    expect(close.safeParse({ window: 5 }).success).toBe(true);
  });
});

const APPS: AppEntry[] = [{ name: 'Steam', path: 'C:\\Program Files (x86)\\Steam\\steam.exe' }];
const MSG: ComputerCallMessage = { type: 'computer_call', callId: 'c1', runId: 'r1', tool: 'open_app', args: {}, localOnly: false };

function quick(windows: QuickWindow[], over: Partial<QuickDeps> = {}) {
  const trace: string[] = [];
  let t = 0;
  const deps: QuickDeps = {
    apps: () => APPS,
    rediscover: async () => undefined,
    spawn: (command, args) => (trace.push(`spawn ${command} ${args.join(' ')}`.trim()), 1),
    openExternal: async () => undefined,
    openPath: async () => '',
    pathAllowed: () => true,
    windows: async () => windows,
    foreground: async () => undefined,
    input: async (tool, args) => (trace.push(`${tool} ${JSON.stringify(args)}`), { ok: true, text: '' }),
    sleep: async (ms) => void (t += ms),
    now: () => t,
    download: async () => ({ ok: true, text: '' }),
    winget: async () => ({ code: 0, output: '' }),
    ...over,
  };
  return { q: createQuickActions(deps), trace };
}

describe('open_app on a program that is already running', () => {
  it('a program that is not in the list of shortcuts but has a window is brought to the front', async () => {
    const { q, trace } = quick([W(2, 'Aurogram', 'Aurogram.exe')]);
    const r = await q.call('open_app', { name: 'аурограм' }, MSG);
    expect(r.ok).toBe(true);
    expect(r.text).toMatch(/уже запущ/i);
    expect(trace).toEqual(['focus_window {"window":2}']);
  });

  it('a program that has a shortcut and a window is not started a second time', async () => {
    const { q, trace } = quick([W(9, 'Steam', 'steam.exe')]);
    const r = await q.call('open_app', { name: 'стим' }, MSG);
    expect(r.ok).toBe(true);
    expect(trace).toEqual(['focus_window {"window":9}']);
  });

  it('with arguments the program is started as before', async () => {
    const { q, trace } = quick([W(9, 'Steam', 'steam.exe')]);
    await q.call('open_app', { name: 'steam', args: ['-silent'] }, MSG);
    expect(trace).toEqual(['spawn C:\\Program Files (x86)\\Steam\\steam.exe -silent']);
  });

  it('no window and no shortcut: the answer still lists what is open', async () => {
    const { q, trace } = quick([W(1, 'Диспетчер задач', 'Taskmgr.exe')]);
    const r = await q.call('open_app', { name: 'фотошоп' }, MSG);
    expect(r.ok).toBe(false);
    expect(r.text).toContain('Taskmgr');
    expect(trace).toEqual([]);
  });

  it('if the window could not be brought forward the answer says so, and nothing is started', async () => {
    const { q, trace } = quick([W(2, 'Aurogram', 'Aurogram.exe')], { input: async () => ({ ok: false, text: 'не отдаёт фокус' }) });
    const r = await q.call('open_app', { name: 'аурограм' }, MSG);
    expect(r.ok).toBe(false);
    expect(r.text).toContain('не отдаёт фокус');
    expect(trace).toEqual([]);
  });
});
