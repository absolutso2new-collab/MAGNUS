import { describe, expect, it } from 'vitest';
import { findTextLine } from '../src/app/main/screen/text-find.js';
import { createScreenService, type ScreenDeps } from '../src/app/main/screen/screen-service.js';
import type { WinInfo, WindowRules } from '../src/app/main/screen/window-guard.js';
import { computerArgsSchemas, DEFAULT_AUTOMAT_SETTINGS, SCREEN_TOOLS, type ComputerCallMessage } from '../src/app/shared/computer.js';

const line = (text: string, x: number, y: number, w = 100, h = 20) => ({ text, x, y, w, h });

describe('findTextLine', () => {
  const lines = [line('Избранное', 20, 100, 120), line('Любимая', 20, 140, 90), line('Любимая 19:35 привет, как дела', 20, 180, 300), line('Настройки', 20, 220, 100)];

  it('an exact line wins over a longer line that contains the text', () => {
    expect(findTextLine(lines, 'любимая')).toMatchObject({ x: 65, y: 150 });
  });

  it('ignores case, ё/е and extra spaces', () => {
    expect(findTextLine([line('Всё  готово', 10, 10, 100)], 'все готово')).toMatchObject({ y: 20 });
  });

  it('inside a long line the click goes to where the text stands, not to the middle of the line', () => {
    const hit = findTextLine([line('Любимая 19:35 привет, как дела', 0, 0, 300, 20)], 'привет');
    expect(hit!.x).toBeGreaterThan(100);
    expect(hit!.x).toBeLessThan(180);
  });

  it('nothing for a missing text or an empty query', () => {
    expect(findTextLine(lines, 'аврора')).toBeUndefined();
    expect(findTextLine(lines, '  ')).toBeUndefined();
    expect(findTextLine([], 'любимая')).toBeUndefined();
  });
});

describe('click_text is a tool of the screen with its own schema', () => {
  it('is in the list and checks its arguments', () => {
    expect(SCREEN_TOOLS).toContain('click_text');
    const s = computerArgsSchemas['click_text'] as { safeParse: (v: unknown) => { success: boolean } };
    expect(s.safeParse({ text: 'Настройки', window: 'Aurogram' }).success).toBe(true);
    expect(s.safeParse({ text: 'Настройки', action: 'hover' }).success).toBe(true);
    expect(s.safeParse({ text: '', window: 5 }).success).toBe(false);
    expect(s.safeParse({ text: 'x', action: 'drag' }).success).toBe(false);
    expect(s.safeParse({ text: 'x', extra: 1 }).success).toBe(false);
  });
});

const win = (over: Partial<WinInfo> = {}): WinInfo => ({ hwnd: 5, title: 'Aurogram', process: 'Aurogram.exe', pid: 700, rect: { x: 0, y: 0, w: 1000, h: 700 }, elevated: false, ...over });
const rules: WindowRules = { selfPids: [10], selfImages: ['magnus.exe'], folderTitles: ['MagnusData'], extraTitles: [] };
const msg = (args: Record<string, unknown>): ComputerCallMessage => ({ type: 'computer_call', callId: 'c', runId: 'r', tool: 'click_text' as never, args, localOnly: true });

function service(over: { windows?: WinInfo[]; lines?: ReturnType<typeof line>[]; automatActive?: boolean } = {}) {
  const calls: { op: string; [k: string]: unknown }[] = [];
  let cursor = { x: 1, y: 1 };
  const windows = over.windows ?? [win()];
  const deps: ScreenDeps = {
    helper: {
      request: async (r) => {
        calls.push(r as never);
        if (r.op === 'mouse_move' || r.op === 'mouse_click') cursor = { x: r['x'] as number, y: r['y'] as number };
        if (r.op === 'list_windows') return { windows };
        if (r.op === 'foreground') return { window: windows[0] };
        if (r.op === 'input_state') return { idleMs: 10_000, cursor };
        if (r.op === 'focused') return { isPassword: false };
        if (r.op === 'ocr') return { text: '', lines: over.lines ?? [line('Избранное', 20, 100, 120), line('Любимая', 20, 140, 90), line('Настройки', 20, 220, 100)] };
        return {};
      },
      stopAll: async () => undefined,
    },
    capture: async () => ({ jpegBase64: 'AAAA', hash: 'H', frame: { originX: 0, originY: 0, physW: 1920, physH: 1080, imgW: 1280, imgH: 720 } }),
    rules: () => rules,
    monitors: () => [{ id: 1, x: 0, y: 0, w: 1920, h: 1080, scale: 1 }],
    settings: () => DEFAULT_AUTOMAT_SETTINGS,
    automatActive: () => over.automatActive ?? true,
    spendCapture: () => true,
    spendStep: () => true,
    killed: () => false,
    approvalOnScreen: () => false,
    actionLog: { append: () => undefined },
    isElevated: () => false,
    runSeesImages: () => false,
    onFrame: () => undefined,
    now: () => 1_000_000,
  };
  return { svc: createScreenService(deps), calls };
}

describe('click_text in the service', () => {
  it('brings the window forward by its name, finds the text on it and clicks it', async () => {
    const t = service();
    const args = { text: 'Любимая', window: 'аурограм' };
    const r = await t.svc.call(msg(args), args, false);
    expect(r.ok).toBe(true);
    const ops = t.calls.map((c) => c.op);
    expect(ops).toContain('focus_window');
    expect(ops).toContain('ocr');
    const click = t.calls.find((c) => c.op === 'mouse_click');
    expect(click).toMatchObject({ x: 65, y: 150 });
    expect(ops.indexOf('focus_window')).toBeLessThan(ops.indexOf('ocr'));
    expect(ops.indexOf('ocr')).toBeLessThan(ops.indexOf('mouse_click'));
  });

  it('hover only moves the pointer', async () => {
    const t = service();
    const args = { text: 'Настройки', window: 'Aurogram', action: 'hover' };
    const r = await t.svc.call(msg(args), args, false);
    expect(r.ok).toBe(true);
    expect(t.calls.some((c) => c.op === 'mouse_click')).toBe(false);
    expect(t.calls.find((c) => c.op === 'mouse_move')).toMatchObject({ x: 70, y: 230 });
  });

  it('double and right click are passed to the click', async () => {
    const t = service();
    const dbl = { text: 'Любимая', window: 5, action: 'double' };
    await t.svc.call(msg(dbl), dbl, false);
    expect(t.calls.find((c) => c.op === 'mouse_click')).toMatchObject({ double: true });
    const t2 = service();
    const right = { text: 'Любимая', window: 5, action: 'right' };
    await t2.svc.call(msg(right), right, false);
    expect(t2.calls.find((c) => c.op === 'mouse_click')).toMatchObject({ button: 'right' });
  });

  it('a text that is not on the window is not clicked, and the answer lists what is seen', async () => {
    const t = service();
    const args = { text: 'Аврора', window: 5 };
    const r = await t.svc.call(msg(args), args, false);
    expect(r.ok).toBe(false);
    expect(r.text).toContain('Избранное');
    expect(r.text).toContain('Настройки');
    expect(t.calls.some((c) => c.op === 'mouse_click')).toBe(false);
  });

  it('outside a session nothing is touched', async () => {
    const t = service({ automatActive: false });
    const args = { text: 'Любимая', window: 5 };
    const r = await t.svc.call(msg(args), args, false);
    expect(r.ok).toBe(false);
    expect(t.calls.some((c) => c.op === 'mouse_click' || c.op === 'focus_window')).toBe(false);
  });

  it('a window closed for the agent is never read or clicked', async () => {
    const t = service({ windows: [win({ hwnd: 6, title: 'KeePass', process: 'KeePass.exe' })] });
    const args = { text: 'Любимая', window: 'KeePass' };
    const r = await t.svc.call(msg(args), args, false);
    expect(r.ok).toBe(false);
    expect(t.calls.some((c) => c.op === 'mouse_click' || c.op === 'ocr')).toBe(false);
  });
});
