import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { HELPER_SCRIPT } from '../src/app/main/screen/helper-script.js';
import { HELPER_SHA256 } from '../src/app/main/screen/helper.js';
import { createScreenService, type ScreenDeps } from '../src/app/main/screen/screen-service.js';
import type { WinInfo, WindowRules } from '../src/app/main/screen/window-guard.js';
import { DEFAULT_AUTOMAT_SETTINGS, type ComputerCallMessage } from '../src/app/shared/computer.js';

const rules: WindowRules = { selfPids: [10], selfImages: ['magnus.exe'], folderTitles: ['MagnusData'], extraTitles: [] };
const magnus: WinInfo = { hwnd: 5, title: 'M.A.G.N.U.S', process: 'Magnus.exe', pid: 10, rect: { x: 100, y: 100, w: 900, h: 700 }, elevated: false };
const steam: WinInfo = { hwnd: 42, title: 'Steam', process: 'steam.exe', pid: 700, rect: { x: 0, y: 0, w: 1200, h: 800 }, elevated: false };
const msg = (tool: string, args: Record<string, unknown>): ComputerCallMessage => ({ type: 'computer_call', callId: 'c', runId: 'r', tool: tool as never, args, localOnly: true });

describe('screen Jarvis improvements', () => {
  it('HELPER_SHA256 matches HELPER_SCRIPT and script stays ASCII', () => {
    expect(/^[\x00-\x7f]*$/.test(HELPER_SCRIPT)).toBe(true);
    expect(createHash('sha256').update(HELPER_SCRIPT, 'utf8').digest('hex')).toBe(HELPER_SHA256);
  });

  it('click_text hits UI Automation element center without OCR when present in ui_tree, and falls back to OCR otherwise', async () => {
    const calls: string[] = [];
    let cursor = { x: 0, y: 0 };
    const deps: ScreenDeps = {
      helper: {
        request: async (r) => {
          calls.push(String(r.op));
          if (r.op === 'list_windows') return { windows: [steam] };
          if (r.op === 'foreground') return { window: steam };
          if (r.op === 'input_state') return { idleMs: 10_000, cursor };
          if (r.op === 'ui_tree') return { text: 'e1 Window "Steam" [0,0,1200,800]\n e2 Button "Настройки" [100,50,120,30]\n e3 Button "Библиотека" [240,50,120,30]', passwordIds: [] };
          if (r.op === 'ocr') return { text: 'Магазин', lines: [{ text: 'Магазин', x: 300, y: 50, w: 80, h: 24 }], language: 'ru', note: '' };
          if (r.op === 'mouse_move' || r.op === 'mouse_click') cursor = { x: Number(r['x']), y: Number(r['y']) };
          return {};
        },
        stopAll: async () => undefined,
      },
      capture: vi.fn() as never,
      rules: () => rules,
      monitors: () => [{ id: 1, x: 0, y: 0, w: 1920, h: 1080, scale: 1 }],
      settings: () => DEFAULT_AUTOMAT_SETTINGS,
      automatActive: () => true,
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
    const svc = createScreenService(deps);

    const hitUi = await svc.call(msg('click_text', { text: 'Настройки', window: 42 }), { text: 'Настройки', window: 42 }, false);
    expect(hitUi.ok).toBe(true);
    expect(hitUi.text).toContain('160,65');
    expect(calls).not.toContain('ocr');

    calls.length = 0;
    const hitOcr = await svc.call(msg('click_text', { text: 'Магазин', window: 42 }), { text: 'Магазин', window: 42 }, false);
    expect(hitOcr.ok).toBe(true);
    expect(calls).toContain('ui_tree');
    expect(calls).toContain('ocr');
    expect(hitOcr.text).toContain('340,62');
  });

  it('stepAside moves Magnus out of the way when Magnus overlaps target window during screen_read', async () => {
    let magnusMinimized = false;
    const stepAside = vi.fn(async () => {
      magnusMinimized = true;
    });
    const deps: ScreenDeps = {
      helper: {
        request: async (r) => {
          if (r.op === 'list_windows') {
            return {
              windows: magnusMinimized ? [steam, { ...magnus, rect: { x: -32000, y: -32000, w: 160, h: 28 } }] : [magnus, steam],
            };
          }
          return {};
        },
        stopAll: async () => undefined,
      },
      capture: async () => ({ jpegBase64: 'IMG', hash: 'H', frame: { originX: 0, originY: 0, physW: 1200, physH: 800, imgW: 1200, imgH: 800 } }),
      rules: () => rules,
      monitors: () => [{ id: 1, x: 0, y: 0, w: 1920, h: 1080, scale: 1 }],
      settings: () => DEFAULT_AUTOMAT_SETTINGS,
      automatActive: () => true,
      spendCapture: () => true,
      spendStep: () => true,
      killed: () => false,
      approvalOnScreen: () => false,
      actionLog: { append: () => undefined },
      isElevated: () => false,
      runSeesImages: () => false,
      onFrame: () => undefined,
      visionLocal: { read: async () => ({ ok: true, text: 'Кнопка Настройки' }) },
      stepAside,
      now: () => 1_000_000,
    };
    const svc = createScreenService(deps);
    const res = await svc.call(msg('screen_read', { window: 42 }), { window: 42 }, false);
    expect(stepAside).toHaveBeenCalledTimes(1);
    expect(res.ok).toBe(true);
    expect(res.text).toBe('Кнопка Настройки');
  });

  it('maximize_window and wait_ms obey windowGate and killed state', async () => {
    let killed = false;
    const ops: string[] = [];
    const svc = createScreenService({
      helper: {
        request: async (r) => {
          ops.push(String(r.op));
          if (r.op === 'list_windows') return { windows: [steam, magnus] };
          if (r.op === 'input_state') return { idleMs: 10_000, cursor: { x: 0, y: 0 } };
          return {};
        },
        stopAll: async () => undefined,
      },
      capture: vi.fn() as never,
      rules: () => rules,
      monitors: () => [{ id: 1, x: 0, y: 0, w: 1920, h: 1080, scale: 1 }],
      settings: () => DEFAULT_AUTOMAT_SETTINGS,
      automatActive: () => true,
      spendCapture: () => true,
      spendStep: () => true,
      killed: () => killed,
      approvalOnScreen: () => false,
      actionLog: { append: () => undefined },
      isElevated: () => false,
      runSeesImages: () => false,
      onFrame: () => undefined,
      now: () => 1_000_000,
    });

    const maxOk = await svc.call(msg('maximize_window', { window: 'Steam' }), { window: 'Steam' }, false);
    expect(maxOk.ok).toBe(true);
    expect(ops).toContain('maximize_window');

    const maxBlocked = await svc.call(msg('maximize_window', { window: 5 }), { window: 5 }, false);
    expect(maxBlocked.ok).toBe(false);

    const waitOk = await svc.call(msg('wait_ms', { ms: 100 }), { ms: 100 }, false);
    expect(waitOk.ok).toBe(true);

    killed = true;
    const waitKilled = await svc.call(msg('wait_ms', { ms: 500 }), { ms: 500 }, false);
    expect(waitKilled.ok).toBe(false);
  });
});
