import { describe, expect, it } from 'vitest';
import { createScreenService, type ScreenDeps } from '../src/app/main/screen/screen-service.js';
import type { WinInfo, WindowRules } from '../src/app/main/screen/window-guard.js';
import { DEFAULT_AUTOMAT_SETTINGS, type ComputerCallMessage } from '../src/app/shared/computer.js';

const rules: WindowRules = { selfPids: [10], selfImages: ['magnus.exe'], folderTitles: ['MagnusData'], extraTitles: [] };
const rect = { x: 0, y: 0, w: 1920, h: 1000 };
const ayu: WinInfo = { hwnd: 4, title: 'AyuGram', process: 'AyuGram.exe', pid: 700, rect, elevated: false };
const magnus: WinInfo = { hwnd: 5, title: 'M.A.G.N.U.S', process: 'Magnus.exe', pid: 10, rect: { x: 400, y: 100, w: 900, h: 700 }, elevated: false };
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
    visionLocal: { read: async () => ({ ok: true, text: 'Любимая, Избранное' }) },
  };
  return { svc: createScreenService(deps), calls };
}

describe('a window of Magnus behind the window that is read is not in the picture', () => {
  it('the list goes from the top window down: Magnus below AyuGram does not block reading AyuGram', async () => {
    const t = service([ayu, magnus]);
    const a = { window: 4 };
    const r = await t.svc.call(msg('screen_read', a), a, false);
    expect(r.ok).toBe(true);
    expect(t.calls).toContain('capture');
    const o = await t.svc.call(msg('screen_ocr', a), a, false);
    expect(o.ok).toBe(true);
  });

  it('Magnus above the window that is read would be in the picture, so it is refused', async () => {
    const t = service([magnus, ayu]);
    const a = { window: 4 };
    const r = await t.svc.call(msg('screen_read', a), a, false);
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/Магнуса/);
    expect(t.calls).not.toContain('capture');
  });

  it('a region given by coordinates is refused whenever a window of Magnus touches it', async () => {
    const t = service([ayu, magnus]);
    const a = { x: 0, y: 0, w: 1920, h: 1000 };
    const r = await t.svc.call(msg('screen_read', a), a, false);
    expect(r.ok).toBe(false);
    expect(t.calls).not.toContain('capture');
  });
});
