import { describe, expect, it } from 'vitest';
import { blockedAtPoint, blockedWindowReason, type WinInfo, type WindowRules } from '../src/app/main/screen/window-guard.js';
import { forbiddenHotkey } from '../src/app/main/screen/control-guard.js';
import { badgeText, formatRemaining } from '../src/app/main/screen/overlay-text.js';
import { createScreenService, type ScreenDeps } from '../src/app/main/screen/screen-service.js';
import { DEFAULT_AUTOMAT_SETTINGS, type AutomatSettings, type ComputerCallMessage } from '../src/app/shared/computer.js';

const win = (over: Partial<WinInfo> = {}): WinInfo => ({ hwnd: 2, title: 'Блокнот', process: 'notepad.exe', pid: 500, rect: { x: 0, y: 0, w: 800, h: 600 }, elevated: false, ...over });
const rules: WindowRules = { selfPids: [10, 11], selfImages: ['magnus.exe'], folderTitles: ['MagnusData'], extraTitles: [] };

describe('window-guard: the one point-check used before and after every mouse move', () => {
  it('a point inside a blocked window is refused; an ordinary window is fine', () => {
    const windows = [win({ hwnd: 1, pid: 10, process: 'magnus.exe', title: 'M.A.G.N.U.S', rect: { x: 0, y: 0, w: 300, h: 300 } }), win({ hwnd: 2 })];
    expect(blockedAtPoint(windows, rules, { x: 100, y: 100 })).toBeTypeOf('string');
    expect(blockedAtPoint(windows, rules, { x: 500, y: 500 })).toBeUndefined();
    expect(blockedAtPoint(windows, rules, { x: 9000, y: 9000 })).toBeUndefined();
  });
});

describe('B4е: the screen path cannot reach autostart, services, the task scheduler, the registry or the UAC settings by GUI', () => {
  it.each([
    ['the Registry Editor', win({ process: 'regedit.exe', title: 'Редактор реестра' })],
    ['a console hosted by mmc.exe (services, task scheduler, group/local policy, computer management)', win({ process: 'mmc.exe', title: 'Службы' })],
    ['another mmc.exe console by a different title', win({ process: 'mmc.exe', title: 'Task Scheduler' })],
    ['Task Manager', win({ process: 'taskmgr.exe', title: 'Диспетчер задач' })],
  ])('%s is closed to the agent', (_name, w) => {
    expect(blockedWindowReason(w, rules)).toBeTypeOf('string');
  });
  it('an ordinary window naming "services" in its title (not the mmc.exe console) is not blocked by this rule', () => {
    expect(blockedWindowReason(win({ process: 'notepad.exe', title: 'services.txt' }), rules)).toBeUndefined();
  });
});

describe('overlay-text: the badge "Магнус управляет компьютером"', () => {
  it('formats the remaining time, and "без ограничения" when there is none', () => {
    expect(formatRemaining(null)).toBe('без ограничения');
    expect(formatRemaining(0)).toBe('0:00');
    expect(formatRemaining(130_000)).toBe('2:10');
    expect(formatRemaining(-5000)).toBe('0:00');
  });
  it('the whole badge names the stop hotkey and the time left', () => {
    expect(badgeText(1_000_000 + 130_000, 1_000_000)).toBe('Магнус управляет компьютером · Стоп: Ctrl+Alt+Shift+K · осталось 2:10');
    expect(badgeText(null, 1_000_000)).toContain('без ограничения');
  });
});

describe('B4з (hotkeys): combinations that act on the whole system, not a window, are refused outright', () => {
  it.each([
    ['Task Manager', ['ctrl', 'shift', 'esc']],
    ['the secure attention sequence', ['ctrl', 'alt', 'del']],
    ['the Run dialog', ['win', 'r']],
    ['the lock screen', ['win', 'l']],
    ['the quick-link menu', ['win', 'x']],
  ])('%s is forbidden regardless of case, order or synonyms', (_name, keys) => {
    expect(forbiddenHotkey(keys)).toBeTypeOf('string');
    expect(forbiddenHotkey([...keys].reverse())).toBeTypeOf('string');
    expect(forbiddenHotkey(keys.map((k) => k.toUpperCase()))).toBeTypeOf('string');
  });
  it('Control/Windows spelled out, or Lwin/Rwin, are recognised the same way', () => {
    expect(forbiddenHotkey(['control', 'shift', 'escape'])).toBeTypeOf('string');
    expect(forbiddenHotkey(['windows', 'r'])).toBeTypeOf('string');
    expect(forbiddenHotkey(['lwin', 'r'])).toBeTypeOf('string');
  });
  it('an ordinary combination (not in the list) is fine', () => {
    expect(forbiddenHotkey(['ctrl', 'a'])).toBeUndefined();
    expect(forbiddenHotkey(['ctrl', 's'])).toBeUndefined();
    expect(forbiddenHotkey(['alt', 'tab'])).toBeUndefined();
  });
});

const msg = (tool: string, args: Record<string, unknown>, over: Partial<ComputerCallMessage> = {}): ComputerCallMessage => ({ type: 'computer_call', callId: 'c', runId: 'r', tool: tool as never, args, localOnly: false, ...over });

function service(
  over: {
    windows?: WinInfo[];
    foreground?: WinInfo;
    elevated?: boolean;
    settings?: () => AutomatSettings;
    automatActive?: () => boolean;
    killed?: () => boolean;
    idleMs?: number;
    cursor?: { x: number; y: number };
    isPassword?: boolean;
    passwordIds?: string[];
    helperOverrides?: Record<string, (r: Record<string, unknown>) => unknown>;
    spendStep?: () => boolean;
    approvalOnScreen?: () => boolean;
  } = {},
) {
  const calls: { op: string; [k: string]: unknown }[] = [];
  const journal: { tool: string; args: unknown; decision: string; result: unknown }[] = [];
  const windows = over.windows ?? [win({ hwnd: 2 })];
  const saved: unknown[] = [];
  let idleMs = over.idleMs ?? 10_000;
  // when the test does not pin a cursor, the fake tracks our own moves (as GetCursorPos really would); a pinned cursor
  // simulates something else (the owner's hand) sitting there regardless of what we command.
  let pinned = over.cursor !== undefined;
  let fakeCursor = over.cursor ?? { x: 1, y: 1 };
  const deps: ScreenDeps = {
    helper: {
      request: async (r) => {
        calls.push(r as never);
        if (!pinned) {
          if (r.op === 'mouse_move' || r.op === 'mouse_click' || r.op === 'mouse_scroll') fakeCursor = { x: r['x'] as number, y: r['y'] as number };
          if (r.op === 'mouse_drag') fakeCursor = { x: r['toX'] as number, y: r['toY'] as number };
        }
        const custom = over.helperOverrides?.[r.op as string];
        if (custom) return custom(r as never);
        if (r.op === 'list_windows') return { windows };
        if (r.op === 'foreground') return { window: over.foreground ?? windows[0] };
        if (r.op === 'input_state') return { idleMs, cursor: fakeCursor };
        if (r.op === 'focused') return { isPassword: over.isPassword ?? false };
        if (r.op === 'ui_tree') return { text: 'e1 Button "OK"\ne2 Edit ""', passwordIds: over.passwordIds ?? [] };
        if (r.op === 'ocr') return { text: '', lines: [] };
        return {};
      },
      stopAll: async () => undefined,
    },
    capture: async () => ({ jpegBase64: 'AAAA', hash: 'H', frame: { originX: 0, originY: 0, physW: 1920, physH: 1080, imgW: 1280, imgH: 720 } }),
    rules: () => rules,
    monitors: () => [{ id: 1, x: 0, y: 0, w: 1920, h: 1080, scale: 1 }],
    settings: over.settings ?? (() => DEFAULT_AUTOMAT_SETTINGS),
    automatActive: over.automatActive ?? (() => true),
    spendCapture: () => true,
    spendStep: over.spendStep ?? (() => true),
    killed: over.killed ?? (() => false),
    approvalOnScreen: over.approvalOnScreen ?? (() => false),
    actionLog: { append: (e) => void journal.push(e as never) },
    isElevated: () => over.elevated ?? false,
    runSeesImages: () => true,
    onFrame: (x) => void saved.push(x),
    now: () => 1_000_000,
  };
  return { svc: createScreenService(deps), calls, journal, saved, setIdle: (v: number) => (idleMs = v), unpin: () => void (pinned = false) };
}

describe('B4(а, б, в, г): the gate every input action goes through', () => {
  it('out of a session the agent cannot click, type or move a window', async () => {
    const t = service({ automatActive: () => false });
    for (const [tool, args] of [['mouse_click', { x: 1, y: 1 }], ['type_text', { text: 'hi' }], ['focus_window', { window: 2 }]] as const) {
      const r = await t.svc.call(msg(tool, args), args, true);
      expect(r.ok).toBe(false);
      expect(r.text).toMatch(/Автомата/);
    }
  });
  it('the stop switches every input off too', async () => {
    const t = service({ killed: () => true });
    expect((await t.svc.call(msg('mouse_click', { x: 1, y: 1 }), { x: 1, y: 1 }, true)).ok).toBe(false);
    expect(t.calls).toHaveLength(0);
  });
  it('while an approval window is on screen, input is paused', async () => {
    const t = service({ approvalOnScreen: () => true });
    const r = await t.svc.call(msg('mouse_click', { x: 1, y: 1 }), { x: 1, y: 1 }, true);
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/окно одобрения/);
  });
  it('the owner moving the mouse pauses input, and it resumes after a few seconds of quiet', async () => {
    const t = service({ idleMs: 50, cursor: { x: 1, y: 1 } });
    await t.svc.call(msg('mouse_move', { x: 10, y: 10 }), { x: 10, y: 10 }, true); // establishes our own last position
    t.setIdle(50);
    const r1 = await t.svc.call(msg('mouse_click', { x: 10, y: 10 }), { x: 10, y: 10 }, true);
    expect(r1.ok).toBe(false);
    expect(r1.text).toMatch(/сами работаете/);
    t.setIdle(5000);
    t.unpin();
    const r2 =await t.svc.call(msg('mouse_click', { x: 10, y: 10 }), { x: 10, y: 10 }, true);
    expect(r2.ok).toBe(true);
  });
  it('the takeover switch off: the owner moving the mouse does not pause anything', async () => {
    const t = service({ idleMs: 50, cursor: { x: 1, y: 1 }, settings: () => ({ ...DEFAULT_AUTOMAT_SETTINGS, takeover: false }) });
    await t.svc.call(msg('mouse_move', { x: 10, y: 10 }), { x: 10, y: 10 }, true);
    t.setIdle(50);
    const r = await t.svc.call(msg('mouse_click', { x: 10, y: 10 }), { x: 10, y: 10 }, true);
    expect(r.ok).toBe(true);
  });
});

describe('B4(а): the window under the point is checked before the move and again after it', () => {
  it('a click into a point covered by a window of Magnus is refused before anything moves', async () => {
    const t = service({ windows: [win({ hwnd: 1, pid: 10, process: 'magnus.exe', title: 'M.A.G.N.U.S', rect: { x: 0, y: 0, w: 400, h: 400 } })] });
    const r = await t.svc.call(msg('mouse_click', { x: 100, y: 100 }), { x: 100, y: 100 }, true);
    expect(r.ok).toBe(false);
    expect(t.calls.some((c) => c.op === 'mouse_move' || c.op === 'mouse_click')).toBe(false);
  });
  it('a window of Magnus that appears only AFTER the move (checked again) stops the click', async () => {
    let moved = false;
    const t = service({
      helperOverrides: {
        list_windows: () => ({ windows: moved ? [win({ hwnd: 1, pid: 10, process: 'magnus.exe', title: 'M.A.G.N.U.S', rect: { x: 0, y: 0, w: 400, h: 400 } })] : [win({ hwnd: 9, rect: { x: 0, y: 0, w: 400, h: 400 } })] }),
        foreground: () => ({ window: win({ hwnd: 9 }) }),
        input_state: () => ({ idleMs: 10_000, cursor: { x: 1, y: 1 } }),
        mouse_move: () => {
          moved = true;
          return {};
        },
      },
    });
    const r = await t.svc.call(msg('mouse_click', { x: 100, y: 100 }), { x: 100, y: 100 }, true);
    expect(r.ok).toBe(false);
    expect(t.calls.some((c) => c.op === 'mouse_click')).toBe(false);
  });
  it('an elevated window while Magnus has no rights: the way of admin_restart, same as observation', async () => {
    const t = service({ windows: [win({ hwnd: 2, elevated: true })], elevated: false });
    const r = await t.svc.call(msg('mouse_click', { x: 10, y: 10 }), { x: 10, y: 10 }, true);
    expect(r.ok).toBe(false);
    expect(r.text).toContain('admin_restart');
  });
});

describe('B2: the mechanics of each input tool', () => {
  it('mouse_click moves the cursor then clicks there (left by default), spends a step', async () => {
    const t = service();
    const r = await t.svc.call(msg('mouse_click', { x: 50, y: 60 }), { x: 50, y: 60 }, true);
    expect(r.ok).toBe(true);
    expect(t.calls.map((c) => c.op)).toContain('mouse_move');
    const click = t.calls.find((c) => c.op === 'mouse_click');
    expect(click).toMatchObject({ x: 50, y: 60 });
  });
  it('mouse_drag checks both ends before moving anything', async () => {
    const t = service({ windows: [win({ hwnd: 1, pid: 10, process: 'magnus.exe', title: 'M.A.G.N.U.S', rect: { x: 900, y: 900, w: 50, h: 50 } }), win({ hwnd: 2 })] });
    const r = await t.svc.call(msg('mouse_drag', { fromX: 10, fromY: 10, toX: 920, toY: 920 }), { fromX: 10, fromY: 10, toX: 920, toY: 920 }, true);
    expect(r.ok).toBe(false);
    expect(t.calls.map((c) => c.op)).toEqual(['input_state', 'list_windows']); // the gate and the point lookup only, nothing moved
  });
  it('mouse_scroll moves to the point and scrolls', async () => {
    const t = service();
    const r = await t.svc.call(msg('mouse_scroll', { x: 10, y: 10, amount: -3 }), { x: 10, y: 10, amount: -3 }, true);
    expect(r.ok).toBe(true);
    expect(t.calls.find((c) => c.op === 'mouse_scroll')).toMatchObject({ amount: -3 });
  });
  it('key_press and hotkey check the foreground window, not a point', async () => {
    const t = service({ foreground: win({ hwnd: 2 }) });
    expect((await t.svc.call(msg('key_press', { key: 'Enter' }), { key: 'Enter' }, true)).ok).toBe(true);
    expect((await t.svc.call(msg('hotkey', { keys: ['ctrl', 'a'] }), { keys: ['ctrl', 'a'] }, true)).ok).toBe(true);
  });
  it('key_press refuses when the foreground window is closed to the agent', async () => {
    const t = service({ foreground: win({ hwnd: 1, pid: 10, process: 'magnus.exe', title: 'M.A.G.N.U.S' }) });
    const r = await t.svc.call(msg('key_press', { key: 'Enter' }), { key: 'Enter' }, true);
    expect(r.ok).toBe(false);
  });
  it('type_text goes to the foreground window and is refused on a password field without the switch', async () => {
    const t = service({ isPassword: true });
    const r = await t.svc.call(msg('type_text', { text: 'secret' }), { text: 'secret' }, true);
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/пароля/);
    expect(t.calls.some((c) => c.op === 'type_text')).toBe(false);
  });
  it('type_text into a password field goes through once the owner turned the question off', async () => {
    const t = service({ isPassword: true, settings: () => ({ ...DEFAULT_AUTOMAT_SETTINGS, noAsk: ['password'] }) });
    const r = await t.svc.call(msg('type_text', { text: 'secret' }), { text: 'secret' }, true);
    expect(r.ok).toBe(true);
  });
  it('hotkey refuses a forbidden system-wide combination before it ever reaches the helper', async () => {
    const t = service({ foreground: win({ hwnd: 2 }) });
    const r = await t.svc.call(msg('hotkey', { keys: ['win', 'r'] }), { keys: ['win', 'r'] }, true);
    expect(r.ok).toBe(false);
    expect(t.calls.some((c) => c.op === 'hotkey')).toBe(false);
  });
});

describe('gap 2 closed: the front/foreground window is checked again right before the send, after the pace delay, not only once at the start', () => {
  it('key_press: a window change that happens between the first check and the send is caught', async () => {
    let fgCalls = 0;
    const t = service({
      helperOverrides: {
        foreground: () => {
          fgCalls++;
          return { window: fgCalls === 1 ? win({ hwnd: 2 }) : win({ hwnd: 1, pid: 10, process: 'magnus.exe', title: 'M.A.G.N.U.S' }) };
        },
      },
    });
    const r = await t.svc.call(msg('key_press', { key: 'Enter' }), { key: 'Enter' }, true);
    expect(r.ok).toBe(false);
    expect(t.calls.some((c) => c.op === 'key_press')).toBe(false);
    expect(fgCalls).toBeGreaterThanOrEqual(2); // proves a second, later check actually happened
  });
  it('hotkey: the same recheck applies', async () => {
    let fgCalls = 0;
    const t = service({
      helperOverrides: {
        foreground: () => {
          fgCalls++;
          return { window: fgCalls === 1 ? win({ hwnd: 2 }) : win({ hwnd: 1, pid: 10, process: 'magnus.exe', title: 'M.A.G.N.U.S' }) };
        },
      },
    });
    const r = await t.svc.call(msg('hotkey', { keys: ['ctrl', 'a'] }), { keys: ['ctrl', 'a'] }, true);
    expect(r.ok).toBe(false);
    expect(t.calls.some((c) => c.op === 'hotkey')).toBe(false);
  });
  it('a window-handle action (close_window) re-checks the window right before acting, not just at the start', async () => {
    let lwCalls = 0;
    const t = service({
      helperOverrides: {
        list_windows: () => {
          lwCalls++;
          return { windows: [lwCalls === 1 ? win({ hwnd: 2 }) : win({ hwnd: 2, pid: 10, process: 'magnus.exe', title: 'M.A.G.N.U.S' })] };
        },
      },
    });
    const r = await t.svc.call(msg('close_window', { window: 2 }), { window: 2 }, true);
    expect(r.ok).toBe(false);
    expect(t.calls.some((c) => c.op === 'close_window')).toBe(false);
    expect(lwCalls).toBeGreaterThanOrEqual(2);
  });
  it('type_text: sent in chunks, each with its own fresh check; a block mid-typing stops further chunks and says how much went through', async () => {
    const longText = 'a'.repeat(120); // 3 chunks of 50/50/20
    let fgCalls = 0;
    const t = service({
      helperOverrides: {
        foreground: () => {
          fgCalls++;
          return { window: fgCalls <= 2 ? win({ hwnd: 2 }) : win({ hwnd: 1, pid: 10, process: 'magnus.exe', title: 'M.A.G.N.U.S' }) };
        },
        focused: () => ({ isPassword: false }),
      },
    });
    const r = await t.svc.call(msg('type_text', { text: longText }), { text: longText }, true);
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/Успели ввести 50 из 120/);
    expect(t.calls.filter((c) => c.op === 'type_text')).toHaveLength(1); // only the first chunk went out before the block was seen
  });
  it('type_text: a long string with nothing blocking it is sent as several chunks, not one', async () => {
    const longText = 'b'.repeat(120);
    const t = service();
    const r = await t.svc.call(msg('type_text', { text: longText }), { text: longText }, true);
    expect(r.ok).toBe(true);
    const chunks = t.calls.filter((c) => c.op === 'type_text');
    expect(chunks.length).toBe(3);
    expect(chunks.map((c) => (c['text'] as string).length)).toEqual([50, 50, 20]);
  });
  it('focus_window, move_resize_window, minimize_window, close_window act on a window found by handle', async () => {
    const t = service();
    for (const [tool, args] of [
      ['focus_window', { window: 2 }],
      ['move_resize_window', { window: 2, x: 0, y: 0, w: 400, h: 300 }],
      ['minimize_window', { window: 2 }],
      ['close_window', { window: 2 }],
    ] as const) {
      const r = await t.svc.call(msg(tool, args), args, true);
      expect(r.ok, `${tool}: ${r.text}`).toBe(true);
    }
  });
  it('a window action on a window closed to the agent is refused', async () => {
    const t = service({ windows: [win({ hwnd: 1, pid: 10, process: 'magnus.exe', title: 'M.A.G.N.U.S' })] });
    const r = await t.svc.call(msg('close_window', { window: 1 }), { window: 1 }, true);
    expect(r.ok).toBe(false);
  });
  it('a window handle that is not in the list is a plain refusal, not a crash', async () => {
    const t = service();
    const r = await t.svc.call(msg('close_window', { window: 999 }), { window: 999 }, true);
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/нет в списке/);
  });
});

describe('B5: ui_invoke and ui_set_text use the element of the last ui_tree', () => {
  it('ui_invoke without a prior ui_tree of this process refuses cleanly', async () => {
    const t = service();
    const r = await t.svc.call(msg('ui_invoke', { element: 'e1' }), { element: 'e1' }, true);
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/ui_tree/);
  });
  it('ui_invoke after ui_tree of an allowed window reaches the helper', async () => {
    const t = service();
    await t.svc.call(msg('ui_tree', { window: 2 }), { window: 2 }, true);
    const r = await t.svc.call(msg('ui_invoke', { element: 'e1' }), { element: 'e1' }, true);
    expect(r.ok).toBe(true);
    expect(t.calls.find((c) => c.op === 'ui_invoke')).toMatchObject({ element: 'e1' });
  });
  it('ui_set_text on an element marked as a password in the last tree is refused without the switch', async () => {
    const t = service({ passwordIds: ['e2'] });
    await t.svc.call(msg('ui_tree', { window: 2 }), { window: 2 }, true);
    const r = await t.svc.call(msg('ui_set_text', { element: 'e2', text: 'secret' }), { element: 'e2', text: 'secret' }, true);
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/пароля/);
  });
  it('ui_set_text on an ordinary element of the last tree works', async () => {
    const t = service();
    await t.svc.call(msg('ui_tree', { window: 2 }), { window: 2 }, true);
    const r = await t.svc.call(msg('ui_set_text', { element: 'e1', text: 'hello' }), { element: 'e1', text: 'hello' }, true);
    expect(r.ok).toBe(true);
  });
  it('ui_invoke re-checks its window right before acting, not just at the start (gap 2)', async () => {
    let lwCalls = 0;
    const t = service({
      helperOverrides: {
        list_windows: () => {
          lwCalls++;
          return { windows: [lwCalls <= 2 ? win({ hwnd: 2 }) : win({ hwnd: 2, pid: 10, process: 'magnus.exe', title: 'M.A.G.N.U.S' })] };
        },
      },
    });
    await t.svc.call(msg('ui_tree', { window: 2 }), { window: 2 }, true); // list_windows call #1
    const r = await t.svc.call(msg('ui_invoke', { element: 'e1' }), { element: 'e1' }, true); // #2 (initial, passes), #3 (recheck, blocked)
    expect(r.ok).toBe(false);
    expect(t.calls.some((c) => c.op === 'ui_invoke')).toBe(false);
    expect(lwCalls).toBeGreaterThanOrEqual(3);
  });
  it('a new ui_tree of another window drops the previous window from being acted on', async () => {
    const t = service({ windows: [win({ hwnd: 2 }), win({ hwnd: 3 })] });
    await t.svc.call(msg('ui_tree', { window: 2 }), { window: 2 }, true);
    await t.svc.call(msg('ui_tree', { window: 3 }), { window: 3 }, true);
    const r = await t.svc.call(msg('ui_invoke', { element: 'e1' }), { element: 'e1' }, true);
    expect(r.ok).toBe(true); // element ids are re-used; the action now targets window 3's cache, not window 2's
    expect(t.journal.filter((j) => j.tool === 'screen:ui_tree')).toHaveLength(2);
  });
});

describe('B6: the budget, the pace, and the loop detector', () => {
  it('an exhausted step budget refuses input but does not touch the helper', async () => {
    const t = service({ spendStep: () => false });
    const r = await t.svc.call(msg('mouse_click', { x: 1, y: 1 }), { x: 1, y: 1 }, true);
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/бюджет/i);
    expect(t.calls.some((c) => c.op === 'mouse_click')).toBe(false);
  });
  it('the same click at the same place three times running is called a loop and refused the third time', async () => {
    const t = service();
    const once = () => t.svc.call(msg('mouse_click', { x: 7, y: 7 }), { x: 7, y: 7 }, true);
    expect((await once()).ok).toBe(true);
    expect((await once()).ok).toBe(true);
    const third = await once();
    expect(third.ok).toBe(false);
    expect(third.text).toMatch(/одно и то же|зацикл/i);
  });
  it('a click elsewhere in between resets the loop count', async () => {
    const t = service();
    const at = (x: number) => t.svc.call(msg('mouse_click', { x, y: 7 }), { x, y: 7 }, true);
    expect((await at(7)).ok).toBe(true);
    expect((await at(7)).ok).toBe(true);
    expect((await at(8)).ok).toBe(true);
    expect((await at(7)).ok).toBe(true);
  });
});

describe('observation tools are unaffected by the input gate (no session needed, no budget spent)', () => {
  it('list_windows, ui_tree and screen_ocr still work without an active session', async () => {
    const t = service({ automatActive: () => false });
    expect((await t.svc.call(msg('list_windows', {}), {}, true)).ok).toBe(true);
    expect((await t.svc.call(msg('ui_tree', { window: 2 }), { window: 2 }, true)).ok).toBe(true);
    expect((await t.svc.call(msg('screen_ocr', {}), {}, true)).ok).toBe(true);
  });
});
