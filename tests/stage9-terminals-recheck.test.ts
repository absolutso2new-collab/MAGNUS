import { describe, expect, it } from 'vitest';
import { blockedAtPointForInput, blockedForInputReason, blockedWindowReason, type WinInfo, type WindowRules } from '../src/app/main/screen/window-guard.js';
import { createScreenService, type ScreenDeps } from '../src/app/main/screen/screen-service.js';
import { DEFAULT_AUTOMAT_SETTINGS, type AutomatSettings, type ComputerCallMessage } from '../src/app/shared/computer.js';

const win = (over: Partial<WinInfo> = {}): WinInfo => ({ hwnd: 2, title: 'Блокнот', process: 'notepad.exe', pid: 500, rect: { x: 0, y: 0, w: 800, h: 600 }, elevated: false, ...over });
const rules: WindowRules = { selfPids: [10, 11], selfImages: ['magnus.exe'], folderTitles: ['MagnusData'], extraTitles: [] };
const TERMINAL_REASON = /shell_run/;

describe('window-guard: consoles, terminals and launcher windows are closed to input', () => {
  it.each([
    ['cmd.exe', win({ process: 'cmd.exe', title: 'Командная строка' })],
    ['powershell.exe', win({ process: 'powershell.exe', title: 'Windows PowerShell' })],
    ['pwsh.exe', win({ process: 'pwsh.exe', title: 'PowerShell 7' })],
    ['WindowsTerminal.exe', win({ process: 'WindowsTerminal.exe', title: 'Терминал' })],
    ['wt.exe', win({ process: 'wt.exe', title: 'Терминал' })],
    ['powershell_ise.exe', win({ process: 'powershell_ise.exe', title: 'Windows PowerShell ISE' })],
    ['conhost.exe',win({ process: 'conhost.exe', title: 'C:\\Windows\\System32\\cmd.exe' })],
    ['OpenConsole.exe', win({ process: 'OpenConsole.exe', title: 'Консоль' })],
    ['wsl.exe', win({ process: 'wsl.exe', title: 'Ubuntu' })],
    ['bash.exe', win({ process: 'bash.exe', title: 'MINGW64:/c/MAGNUS' })],
    ['the Run dialog (Russian title)', win({ process: 'explorer.exe', title: 'Выполнить' })],
    ['the Run dialog (English title)', win({ process: 'explorer.exe', title: 'Run' })],
    ['the Start menu host', win({ process: 'StartMenuExperienceHost.exe', title: 'Пуск' })],
    ['the search host', win({ process: 'SearchHost.exe', title: 'Поиск' })],
    ['the old search app', win({ process: 'SearchApp.exe', title: 'Search' })],
    ['a terminal panel of Visual Studio Code, known by the title', win({ process: 'Code.exe', title: 'Терминал - magnus - Visual Studio Code' })],
    ['a terminal panel of Cursor, known by the title (English)', win({ process: 'Cursor.exe', title: 'Terminal - magnus - Cursor' })],
    ['a terminal tool window of a JetBrains IDE', win({ process: 'idea64.exe', title: 'magnus – Terminal' })],
  ])('%s: refused for input, with the reason shell_run', (_name, w) => {
    expect(blockedForInputReason(w, rules)).toMatch(TERMINAL_REASON);
  });
  it('the process name is judged without regard to case', () => {
    expect(blockedForInputReason(win({ process: 'POWERSHELL.EXE', title: 'x' }), rules)).toMatch(TERMINAL_REASON);
    expect(blockedForInputReason(win({ process: 'Cmd.Exe', title: 'x' }), rules)).toMatch(TERMINAL_REASON);
  });
  it.each([
    ['Notepad', win()],
    ['an editor with an ordinary file title', win({ process: 'Code.exe', title: 'index.ts - magnus - Visual Studio Code' })],
    ['a file explorer window', win({ process: 'explorer.exe', title: 'Документы' })],
    ['a Notepad document that only mentions cmd in its name', win({ title: 'cmd.txt - Блокнот' })],
    ['a browser tab named "Run"', win({ process: 'chrome.exe', title: 'Run' })],
  ])('%s is not blocked', (_name, w) => {
    expect(blockedForInputReason(w, rules)).toBeUndefined();
  });
  it('the observation list stays as before: a console is still readable (blockedWindowReason does not know about it)', () => {
    expect(blockedWindowReason(win({ process: 'cmd.exe', title: 'Командная строка' }), rules)).toBeUndefined();
  });
  it('the old blocks still apply to input', () => {
    expect(blockedForInputReason(win({ process: 'regedit.exe', title: 'x' }), rules)).toBeTypeOf('string');
    expect(blockedForInputReason(win({ pid: 10, process: 'magnus.exe', title: 'M.A.G.N.U.S' }), rules)).toBeTypeOf('string');
  });
  it('a point inside a console is refused for input; a point over an ordinary window is fine', () => {
    const windows = [win({ hwnd: 1, process: 'cmd.exe', title: 'cmd', rect: { x: 0, y: 0, w: 300, h: 300 } }), win({ hwnd: 2 })];
    expect(blockedAtPointForInput(windows, rules, { x: 100, y: 100 })).toMatch(TERMINAL_REASON);
    expect(blockedAtPointForInput(windows, rules, { x: 500, y: 500 })).toBeUndefined();
  });
});

const msg = (tool: string, args: Record<string, unknown>): ComputerCallMessage => ({ type: 'computer_call', callId: 'c', runId: 'r', tool: tool as never, args, localOnly: false });
const CMD = win({ hwnd: 7, process: 'cmd.exe', title: 'Командная строка', rect: { x: 0, y: 0, w: 800, h: 600 } });
const fastSettings: AutomatSettings = { ...DEFAULT_AUTOMAT_SETTINGS, actionPauseMs: 0 };

function build(over: { windows?: WinInfo[]; foreground?: WinInfo; helperOverrides?: Record<string, (r: Record<string, unknown>) => unknown>; killed?: () => boolean; approvalOnScreen?: () => boolean; settings?: () => AutomatSettings } = {}) {
  const calls: { op: string; [k: string]: unknown }[] = [];
  const windows = over.windows ?? [win()];
  let cursor = { x: 1, y: 1 };
  const deps: ScreenDeps = {
    helper: {
      request: async (r) => {
        calls.push(r as never);
        if (r.op === 'mouse_move' || r.op === 'mouse_click' || r.op === 'mouse_scroll') cursor = { x: r['x'] as number, y: r['y'] as number };
        if (r.op === 'mouse_drag') cursor = { x: r['toX'] as number, y: r['toY'] as number };
        const custom = over.helperOverrides?.[r.op as string];
        if (custom) return custom(r as never);
        if (r.op === 'list_windows') return { windows };
        if (r.op === 'foreground') return { window: over.foreground ?? windows[0] };
        if (r.op === 'input_state') return { idleMs: 10_000, cursor };
        if (r.op === 'focused') return { isPassword: false };
        if (r.op === 'ui_tree') return { text: 'e1 Button "OK"', passwordIds: [] };
        return {};
      },
      stopAll: async () => undefined,
    },
    capture: async () => ({ jpegBase64: 'AAAA', hash: 'H', frame: { originX: 0, originY: 0, physW: 1920, physH: 1080, imgW: 1280, imgH: 720 } }),
    rules: () => rules,
    monitors: () => [{ id: 1, x: 0, y: 0, w: 1920, h: 1080, scale: 1 }],
    settings: over.settings ?? (() => fastSettings),
    automatActive: () => true,
    spendCapture: () => true,
    spendStep: () => true,
    killed: over.killed ?? (() => false),
    approvalOnScreen: over.approvalOnScreen ?? (() => false),
    actionLog: { append: () => undefined },
    isElevated: () => false,
    runSeesImages: () => true,
    onFrame: () => undefined,
    now: () => 1_000_000,
  };
  return { svc: createScreenService(deps), calls };
}
const SEND_OPS = ['mouse_move', 'mouse_click', 'mouse_drag', 'mouse_scroll', 'key_press', 'hotkey', 'type_text', 'focus_window', 'move_resize_window', 'minimize_window', 'close_window', 'ui_invoke', 'ui_set_text'];
const sent = (calls: { op: string }[]) => calls.filter((c) => SEND_OPS.includes(c.op));

describe('input into a console or a launcher window is refused on every path, and nothing is sent', () => {
  it.each([
    ['mouse_click', { x: 10, y: 10 }],
    ['mouse_move', { x: 10, y: 10 }],
    ['mouse_scroll', { x: 10, y: 10, amount: 3 }],
    ['mouse_drag', { fromX: 10, fromY: 10, toX: 20, toY: 20 }],
  ] as const)('%s onto a console window', async (tool, args) => {
    const t = build({ windows: [CMD] });
    const r = await t.svc.call(msg(tool, args), args, true);
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(TERMINAL_REASON);
    expect(sent(t.calls)).toHaveLength(0);
  });
  it('mouse_drag that ends in a console window is refused too', async () => {
    const t = build({ windows: [CMD, win({ hwnd: 3, rect: { x: 900, y: 0, w: 500, h: 500 } })] });
    const args = { fromX: 950, fromY: 10, toX: 10, toY: 10 };
    const r = await t.svc.call(msg('mouse_drag', args), args, true);
    expect(r.ok).toBe(false);
    expect(sent(t.calls)).toHaveLength(0);
  });
  it('mouse_drag that starts in a console window is refused too', async () => {
    const t = build({ windows: [CMD, win({ hwnd: 3, rect: { x: 900, y: 0, w: 500, h: 500 } })] });
    const args = { fromX: 10, fromY: 10, toX: 950, toY: 10 };
    const r = await t.svc.call(msg('mouse_drag', args), args, true);
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/начальной/);
    expect(sent(t.calls)).toHaveLength(0);
  });
  it.each([
    ['key_press', { key: 'Enter' }],
    ['hotkey', { keys: ['ctrl', 'c'] }],
    ['type_text', { text: 'dir' }],
  ] as const)('%s with a console in focus', async (tool, args) => {
    const t = build({ windows: [CMD], foreground: CMD });
    const r = await t.svc.call(msg(tool, args), args, true);
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(TERMINAL_REASON);
    expect(sent(t.calls)).toHaveLength(0);
  });
  it.each([
    ['focus_window', { window: 7 }],
    ['move_resize_window', { window: 7, x: 0, y: 0, w: 100, h: 100 }],
    ['minimize_window', { window: 7 }],
    ['close_window', { window: 7 }],
  ] as const)('%s on a console window', async (tool, args) => {
    const t = build({ windows: [CMD] });
    const r = await t.svc.call(msg(tool, args), args, true);
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(TERMINAL_REASON);
    expect(sent(t.calls)).toHaveLength(0);
  });
  it.each([
    ['ui_invoke', { element: 'e1' }],
    ['ui_set_text', { element: 'e1', text: 'x' }],
  ] as const)('%s on an element of a console window (the tree of it was taken earlier: observation is allowed)', async (tool, args) => {
    const t = build({ windows: [CMD] });
    const tree = await t.svc.call(msg('ui_tree', { window: 7 }), { window: 7 }, true);
    expect(tree.ok).toBe(true);
    const r = await t.svc.call(msg(tool, args), args, true);
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(TERMINAL_REASON);
    expect(sent(t.calls)).toHaveLength(0);
  });
  it('a console that takes the focus between the first check and the send stops key_press', async () => {
    let fg = 0;
    const t = build({ helperOverrides: { foreground: () => ({ window: ++fg === 1 ? win() : CMD }) } });
    const r = await t.svc.call(msg('key_press', { key: 'Enter' }), { key: 'Enter' }, true);
    expect(r.ok).toBe(false);
    expect(sent(t.calls)).toHaveLength(0);
  });
  it('a console that takes the focus in the middle of type_text stops the remaining chunks', async () => {
    let fg = 0;
    const text = 'a'.repeat(120);
    const t = build({ helperOverrides: { foreground: () => ({ window: ++fg <= 2 ? win() : CMD }) } });
    const r = await t.svc.call(msg('type_text', { text }), { text }, true);
    expect(r.ok).toBe(false);
    expect(t.calls.filter((c) => c.op === 'type_text')).toHaveLength(1);
  });
  it('the observation tools can still see a console', async () => {
    const t = build({ windows: [CMD] });
    const list = await t.svc.call(msg('list_windows', {}), {}, true);
    expect(list.text).toContain('cmd.exe');
    const tree = await t.svc.call(msg('ui_tree', { window: 7 }), { window: 7 }, true);
    expect(tree.ok).toBe(true);
  });
  it('an ordinary window still works', async () => {
    const t = build();
    const r = await t.svc.call(msg('key_press', { key: 'Enter' }), { key: 'Enter' }, true);
    expect(r.ok).toBe(true);
  });
});

type Flip = { set: (v: boolean) => void; get: () => boolean };
const flip = (): Flip => {
  let v = false;
  return { set: (x) => void (v = x), get: () => v };
};

describe('controlGate is read again right before the send: stop, approval window, owner takeover that appear during the pause cancel the action', () => {
  type Case = { tool: string; args: Record<string, unknown>; sends: string[]; trigger: 'list_windows' | 'foreground'; prior?: boolean };
  const cases: Case[] = [
    { tool: 'mouse_click', args: { x: 10, y: 10 }, sends: ['mouse_click', 'mouse_move'], trigger: 'list_windows' },
    { tool: 'mouse_move', args: { x: 10, y: 10 }, sends: ['mouse_move'], trigger: 'list_windows' },
    { tool: 'mouse_scroll', args: { x: 10, y: 10, amount: 2 }, sends: ['mouse_scroll', 'mouse_move'], trigger: 'list_windows' },
    { tool: 'mouse_drag', args: { fromX: 10, fromY: 10, toX: 30, toY: 30 }, sends: ['mouse_drag'], trigger: 'list_windows' },
    { tool: 'key_press', args: { key: 'Enter' }, sends: ['key_press'], trigger: 'foreground' },
    { tool: 'hotkey', args: { keys: ['ctrl', 'a'] }, sends: ['hotkey'], trigger: 'foreground' },
    { tool: 'type_text', args: { text: 'hello' }, sends: ['type_text'], trigger: 'foreground' },
    { tool: 'focus_window', args: { window: 2 }, sends: ['focus_window'], trigger: 'list_windows' },
    { tool: 'move_resize_window', args: { window: 2, x: 0, y: 0, w: 100, h: 100 }, sends: ['move_resize_window'], trigger: 'list_windows' },
    { tool: 'minimize_window', args: { window: 2 }, sends: ['minimize_window'], trigger: 'list_windows' },
    { tool: 'close_window', args: { window: 2 }, sends: ['close_window'], trigger: 'list_windows' },
    { tool: 'ui_invoke', args: { element: 'e1' }, sends: ['ui_invoke'], trigger: 'list_windows', prior: true },
    { tool: 'ui_set_text', args: { element: 'e1', text: 'x' }, sends: ['ui_set_text'], trigger: 'list_windows', prior: true },
  ];

  type Cond = 'stop' | 'approval' | 'human';
  const REASON: Record<Cond, RegExp> = { stop: /аварийная остановка/, approval: /окно одобрения/, human: /сами работаете/ };
  for (const cond of ['stop', 'approval', 'human'] as const satisfies readonly Cond[]) {
    describe(`${cond} appearing during the pause`, () => {
      it.each(cases)('$tool is cancelled, nothing is sent', async (c) => {
        const armed = flip();
        const stop = flip();
        const approval = flip();
        let phase = 0;
        const fire = () => {
          if (!armed.get()) return;
          if (cond === 'stop') stop.set(true);
          if (cond === 'approval') approval.set(true);
          if (cond === 'human') phase = 1;
        };
        let triggers = 0;
        const hook = (kind: 'list_windows' | 'foreground') => (kind === c.trigger ? (++triggers >= 1 ? fire() : undefined) : undefined);
        const t = build({
          killed: stop.get,
          approvalOnScreen: approval.get,
          helperOverrides: {
            list_windows: () => {
              hook('list_windows');
              return { windows: [win()] };
            },
            foreground: () => {
              hook('foreground');
              return { window: win() };
            },
            input_state: () => ({ idleMs: 10_000, cursor: phase === 0 ? { x: 1, y: 1 } : { x: 500, y: 500 } }),
          },
        });
        if (c.prior) await t.svc.call(msg('ui_tree', { window: 2 }), { window: 2 }, true);
        const before = sent(t.calls).length;
        await t.svc.call(msg('mouse_move', { x: 1, y: 1 }), { x: 1, y: 1 }, true);
        t.calls.length = 0;
        armed.set(true);
        const r = await t.svc.call(msg(c.tool, c.args), c.args, true);
        expect(before).toBe(0);
        expect(r.ok, `${c.tool}: ${r.text}`).toBe(false);
        expect(r.text).toMatch(REASON[cond]);
        expect(sent(t.calls), `${c.tool} sent ${JSON.stringify(t.calls.map((x) => x.op))}`).toHaveLength(0);
      });
    });
  }

  it('the control check at the send is passed when nothing changed (the actions still go through)', async () => {
    const t = build();
    for (const c of cases.filter((x) => !x.prior)) {
      const r = await t.svc.call(msg(c.tool, c.args), c.args, true);
      expect(r.ok, `${c.tool}: ${r.text}`).toBe(true);
    }
  });
});

describe('a click or a scroll: stop, approval window, owner takeover that appear while the cursor is moving cancel the final send', () => {
  it.each([
    ['mouse_click', { x: 10, y: 10 }, 'mouse_click'],
    ['mouse_scroll', { x: 10, y: 10, amount: 2 }, 'mouse_scroll'],
  ] as const)('%s', async (tool, args, finalOp) => {
    for (const cond of ['stop', 'approval', 'human'] as const) {
      const stop = flip();
      const approval = flip();
      let phase = 0;
      const t = build({
        killed: stop.get,
        approvalOnScreen: approval.get,
        helperOverrides: {
          mouse_move: () => {
            if (cond === 'stop') stop.set(true);
            if (cond === 'approval') approval.set(true);
            if (cond === 'human') phase = 1;
            return {};
          },
          input_state: () => ({ idleMs: 10_000, cursor: phase === 0 ? { x: 10, y: 10 } : { x: 500, y: 500 } }),
        },
      });
      const r = await t.svc.call(msg(tool, args), args, true);
      expect(r.ok, `${cond}: ${r.text}`).toBe(false);
      expect(t.calls.some((c) => c.op === finalOp), cond).toBe(false);
    }
  });
});

describe('between the chunks of type_text the stop, the approval window and the owner are read again', () => {
  const longText = 'a'.repeat(120);
  it.each(['stop', 'approval', 'human'] as const)('%s appearing after the first chunk stops the rest and reports how much went through', async (cond) => {
    const stop = flip();
    const approval = flip();
    let phase = 0;
    let chunks = 0;
    const t = build({
      killed: stop.get,
      approvalOnScreen: approval.get,
      helperOverrides: {
        type_text: () => {
          if (++chunks === 1) {
            if (cond === 'stop') stop.set(true);
            if (cond === 'approval') approval.set(true);
            if (cond === 'human') phase = 1;
          }
          return {};
        },
        input_state: () => ({ idleMs: 10_000, cursor: phase === 0 ? { x: 1, y: 1 } : { x: 500, y: 500 } }),
      },
    });
    await t.svc.call(msg('mouse_move', { x: 1, y: 1 }), { x: 1, y: 1 }, true);
    const r = await t.svc.call(msg('type_text', { text: longText }), { text: longText }, true);
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/Успели ввести 50 из 120/);
    expect(t.calls.filter((c) => c.op === 'type_text')).toHaveLength(1);
  });
  it('the agent’s own typing is not taken for the owner: all chunks of a long text go out', async () => {
    const t = build();
    const r = await t.svc.call(msg('type_text', { text: longText }), { text: longText }, true);
    expect(r.ok).toBe(true);
    expect(t.calls.filter((c) => c.op === 'type_text')).toHaveLength(3);
  });
});
