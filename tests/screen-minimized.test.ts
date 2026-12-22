import { describe, expect, it } from 'vitest';
import { createScreenService, type ScreenDeps } from '../src/app/main/screen/screen-service.js';
import type { WinInfo, WindowRules } from '../src/app/main/screen/window-guard.js';
import { DEFAULT_AUTOMAT_SETTINGS, type ComputerCallMessage } from '../src/app/shared/computer.js';

const rules: WindowRules = { selfPids: [10], selfImages: ['magnus.exe'], folderTitles: ['MagnusData'], extraTitles: [] };
const minimized: WinInfo = { hwnd: 4064968, title: 'AyuGram', process: 'AyuGram.exe', pid: 700, rect: { x: -32000, y: -32000, w: 160, h: 28 }, elevated: false };
const msg = (tool: string, args: Record<string, unknown>): ComputerCallMessage => ({ type: 'computer_call', callId: 'c', runId: 'r', tool: tool as never, args, localOnly: true });

function service(windows: WinInfo[]) {
  const calls: string[] = [];
  const deps: ScreenDeps = {
    helper: {
      request: async (r) => {
        calls.push(String(r.op));
        if (r.op === 'list_windows') return { windows };
        if (r.op === 'ocr') return { text: '', lines: [] };
        return {};
      },
      stopAll: async () => undefined,
    },
    capture: async () => {
      calls.push('capture');
      return { jpegBase64: 'AAAA', hash: 'H', frame: { originX: 0, originY: 0, physW: 1920, physH: 1080, imgW: 1280, imgH: 720 } };
    },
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
    now: () => 1,
    visionLocal: { read: async () => ({ ok: true, text: 'мусор' }) },
  };
  return { svc: createScreenService(deps), calls };
}

describe('a minimized window has nothing to read', () => {
  it.each(['screen_read', 'screen_ocr'])('%s of it says so and reads nothing', async (tool) => {
    const t = service([minimized]);
    const args = { window: minimized.hwnd, x: -32000, y: -32000, w: 1920, h: 1080 };
    const a = { window: minimized.hwnd };
    const r = await t.svc.call(msg(tool, a), a, false);
    expect(args.window).toBe(a.window);
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/свёрнуто/);
    expect(r.text).toContain('focus_window');
    expect(t.calls).not.toContain('capture');
    expect(t.calls).not.toContain('ocr');
  });

  it('a window on the screen is read as before', async () => {
    const t = service([{ ...minimized, rect: { x: 0, y: 0, w: 800, h: 600 } }]);
    const a = { window: minimized.hwnd };
    const r = await t.svc.call(msg('screen_read', a), a, false);
    expect(r.ok).toBe(true);
  });
});
