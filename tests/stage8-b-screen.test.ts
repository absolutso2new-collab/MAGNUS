import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { fitSize, imageToScreen, monitorAt, type CaptureFrame, type Monitor } from '../src/app/main/screen/coords.js';
import { blockedWindowReason, topWindowAt, type WinInfo, type WindowRules } from '../src/app/main/screen/window-guard.js';
import { createControlGuard, createLoopDetector, createRateLimiter, passwordRule } from '../src/app/main/screen/control-guard.js';
import { HELPER_SCRIPT } from '../src/app/main/screen/helper-script.js';
import { HELPER_SHA256, createHelper, helperBootstrap } from '../src/app/main/screen/helper.js';
import { createScreenService, type ScreenDeps } from '../src/app/main/screen/screen-service.js';
import { modelSeesImages } from '../src/app/shared/vision.js';
import { DEFAULT_AUTOMAT_SETTINGS, type ComputerCallMessage } from '../src/app/shared/computer.js';
import { createFakeHost } from './helpers/fake-host.js';

const M: Monitor[] = [
  { id: 1, x: 0, y: 0, w: 1920, h: 1080, scale: 1 },
  { id: 2, x: -1280, y: -200, w: 1280, h: 1024, scale: 1.25 },
];

describe('B2: the maths of coordinates', () => {
  const frame = (over: Partial<CaptureFrame> = {}): CaptureFrame => ({ originX: 0, originY: 0, physW: 1920, physH: 1080, imgW: 1280, imgH: 720, ...over });
  it('a picture scaled down maps back to physical pixels', () => {
    expect(imageToScreen({ x: 640, y: 360 }, frame())).toEqual({ x: 960, y: 540 });
  });
  it.each([[1, 1920, 1080], [1.25, 2400, 1350], [1.5, 2880, 1620]])('at %s scale the physical size is the base for the maths', (_s, w, h) => {
    const f = frame({ physW: w, physH: h });
    expect(imageToScreen({ x: 1280, y: 720 }, f)).toEqual({ x: w, y: h });
    expect(imageToScreen({ x: 0, y: 0 }, f)).toEqual({ x: 0, y: 0 });
  });
  it('a second monitor with negative coordinates', () => {
    const f = frame({ originX: -1280, originY: -200, physW: 1280, physH: 1024, imgW: 1280, imgH: 1024 });
    expect(imageToScreen({ x: 10, y: 20 }, f)).toEqual({ x: -1270, y: -180 });
    expect(monitorAt(M, { x: -1270, y: -180 })?.id).toBe(2);
    expect(monitorAt(M, { x: 100, y: 100 })?.id).toBe(1);
    expect(monitorAt(M, { x: 5000, y: 5000 })).toBeUndefined();
  });
  it('a size is cut to the longest side and never enlarged', () => {
    expect(fitSize(3840, 2160, 1568)).toEqual({ w: 1568, h: 882 });
    expect(fitSize(800, 600, 1568)).toEqual({ w: 800, h: 600 });
  });
});

const win = (over: Partial<WinInfo>): WinInfo => ({ hwnd: 1, title: 'Блокнот', process: 'notepad.exe', pid: 500, rect: { x: 0, y: 0, w: 800, h: 600 }, elevated: false, ...over });
const rules: WindowRules = { selfPids: [10, 11], selfImages: ['magnus.exe'], folderTitles: ['MagnusData', 'Credentials'], extraTitles: [] };

describe('B4(а): windows the agent does not work with', () => {
  it.each([
    ['a window of Magnus by its process', win({ pid: 10, process: 'magnus.exe', title: 'M.A.G.N.U.S' })],
    ['the approval window (the same process, another title)', win({ pid: 11, process: 'magnus.exe', title: 'Запрос на одобрение' })],
    ['Telegram', win({ process: 'telegram.exe', title: 'Telegram' })],
    ['a Telegram window by the title', win({ process: 'x.exe', title: 'Telegram Web' })],
    ['a folder with the data of Magnus in the explorer', win({ process: 'explorer.exe', title: 'MagnusData' })],
    ['a password manager', win({ process: 'KeePassXC.exe', title: 'Базы' })],
    ['the credential manager of Windows', win({ process: 'control.exe', title: 'Диспетчер учётных данных' })],
    ['the window of the UAC', win({ process: 'consent.exe', title: 'Контроль учётных записей' })],
  ])('%s', (_n, w) => {
    expect(blockedWindowReason(w, rules)).toBeTypeOf('string');
  });
  it('an ordinary window is fine', () => {
    expect(blockedWindowReason(win({}), rules)).toBeUndefined();
    expect(blockedWindowReason(win({ process: 'explorer.exe', title: 'Документы' }), rules)).toBeUndefined();
  });
  it('the click is judged by the window that is really on top at the point', () => {
    const windows = [win({ hwnd: 1, pid: 10, process: 'magnus.exe', title: 'M.A.G.N.U.S', rect: { x: 100, y: 100, w: 300, h: 300 } }), win({ hwnd: 2 })];
    expect(topWindowAt(windows, { x: 150, y: 150 })?.hwnd).toBe(1);
    expect(topWindowAt(windows, { x: 700, y: 500 })?.hwnd).toBe(2);
    expect(topWindowAt(windows, { x: 5000, y: 5000 })).toBeUndefined();
  });
});

describe('B4(б,в,г,д): pauses and the human (ready for the future input)', () => {
  const make = (over: Partial<Parameters<typeof createControlGuard>[0]> = {}) => {
    let now = 10_000;
    let idle = 5000;
    let cursor = { x: 10, y: 10 };
    let approval = false;
    let killed = false;
    const g = createControlGuard({ now: () => now, approvalOnScreen: () => approval, killed: () => killed, takeover: () => true, holdMs: 3000, ...over });
    return { g, set: { idle: (v: number) => (idle = v), cursor: (c: { x: number; y: number }) => (cursor = c), approval: (v: boolean) => (approval = v), killed: (v: boolean) => (killed = v), tick: (ms: number) => (now += ms) }, sample: () => ({ idleMs: idle, cursor }) };
  };
  it('while the approval window is on the screen the control is paused', () => {
    const t = make();
    t.set.approval(true);
    expect(t.g.check(t.sample())).toMatchObject({ ok: false });
    t.set.approval(false);
    expect(t.g.check(t.sample())).toEqual({ ok: true });
  });
  it('the stop wins over everything', () => {
    const t = make();
    t.set.killed(true);
    expect(t.g.check(t.sample())).toMatchObject({ ok: false });
  });
  it('the owner moves the mouse: pause, then go on after 3 s of quiet', () => {
    const t = make();
    t.g.afterOwnAction(t.sample());
    t.set.tick(1000);
    t.set.idle(100);
    t.set.cursor({ x: 300, y: 300 });
    expect(t.g.check(t.sample())).toMatchObject({ ok: false });
    t.set.tick(1000);
    t.set.idle(1100);
    expect(t.g.check(t.sample())).toMatchObject({ ok: false });
    t.set.tick(2500);
    t.set.idle(3600);
    expect(t.g.check(t.sample())).toEqual({ ok: true });
  });
  it('the button "Продолжить" ends the pause at once', () => {
    const t = make();
    t.g.afterOwnAction(t.sample());
    t.set.tick(1000);
    t.set.idle(50);
    t.set.cursor({ x: 500, y: 500 });
    expect(t.g.check(t.sample()).ok).toBe(false);
    t.g.resume(t.sample());
    expect(t.g.check({ idleMs: 50, cursor: { x: 500, y: 500 } })).toEqual({ ok: true });
  });
  it('input of the agent itself is not taken for the owner', () => {
    const t = make();
    t.g.afterOwnAction({ idleMs: 0, cursor: { x: 200, y: 200 } });
    t.set.tick(40);
    expect(t.g.check({ idleMs: 40, cursor: { x: 200, y: 200 } })).toEqual({ ok: true });
  });
  it('the switch off: no takeover', () => {
    const t = make({ takeover: () => false });
    t.g.afterOwnAction(t.sample());
    t.set.tick(1000);
    t.set.idle(10);
    t.set.cursor({ x: 900, y: 900 });
    expect(t.g.check(t.sample())).toEqual({ ok: true });
  });
  it('no text into a password field without the owner switching the question off', () => {
    expect(passwordRule({ isPassword: true }, [])).toMatchObject({ ok: false });
    expect(passwordRule({ isPassword: true }, ['password'])).toEqual({ ok: true });
    expect(passwordRule({ isPassword: false }, [])).toEqual({ ok: true });
    expect(passwordRule(undefined, [])).toEqual({ ok: true });
  });
});

describe('B6: loops and speed', () => {
  it('the same action in the same state three times is a loop', () => {
    const d = createLoopDetector(3);
    expect(d.note('click:10,10', 'S1')).toBe('ok');
    expect(d.note('click:10,10', 'S1')).toBe('ok');
    expect(d.note('click:10,10', 'S1')).toBe('loop');
  });
  it('another state or another action resets it', () => {
    const d = createLoopDetector(3);
    d.note('a', 's');
    d.note('a', 's');
    expect(d.note('a', 's2')).toBe('ok');
    expect(d.note('b', 's2')).toBe('ok');
  });
  it('the speed limit gives the wait', () => {
    let t = 0;
    const r = createRateLimiter({ now: () => t, perSecond: () => 4, pauseMs: () => 100 });
    expect(r.waitMs()).toBe(0);
    r.mark();
    t += 10;
    expect(r.waitMs()).toBe(240);
    t += 300;
    expect(r.waitMs()).toBe(0);
  });
});

describe('B1: the helper and the hash of its script', () => {
  it('the hash in the code is the hash of the script', () => {
    expect(createHash('sha256').update(HELPER_SCRIPT, 'utf8').digest('hex')).toBe(HELPER_SHA256);
  });
  it('the script is plain ASCII (it travels as characters, no encoding to go wrong)', () => {
    expect(/^[\x00-\x7f]*$/.test(HELPER_SCRIPT)).toBe(true);
  });
  it('the script never spawns a process, calls the network, or reads the input of other programs (stage 9: input of its own is now allowed)', () => {
    for (const word of ['mouse_event', 'keybd_event', 'SetWindowsHook', 'GetAsyncKeyState', 'GetKeyboardState', 'SendMessage(', 'Start-Process', 'New-Object -ComObject', 'Invoke-WebRequest', 'Net.WebClient', 'iwr ', 'curl ', 'wget ']) {
      expect(HELPER_SCRIPT, word).not.toContain(word);
    }
    // the one PostMessage of close_window is fixed text (WM_CLOSE, no parameters from the request): never a message built from args
    const postCalls = [...HELPER_SCRIPT.matchAll(/\[N\]::PostMessage\([^;]*\);/g)].map((m) => m[0]);
    expect(postCalls).toEqual(['[N]::PostMessage([IntPtr]::new([long]$r.window),0x0010,[IntPtr]::Zero,[IntPtr]::Zero);']);
  });
  it('the bootstrap is fixed text with no part of anything else in it', () => {
    expect(helperBootstrap).not.toMatch(/\$\{|\+\s*['"]/);
  });
  it('a changed script is not started', async () => {
    const host = createFakeHost();
    const h = createHelper({ host, env: () => ({}), script: `${HELPER_SCRIPT}\n# changed`, expectedSha256: HELPER_SHA256, timeoutMs: 50 });
    await expect(h.request({ op: 'list_windows' })).rejects.toThrow(/подмен|целост|контрольн/i);
    expect(host.children).toHaveLength(0);
  });
  it('starts powershell with fixed arguments, sends the script by stdin, matches answers by id', async () => {
    const host = createFakeHost({
      onSpawn: (c) => {
        const w = c.write.bind(c);
        c.write = (t) => {
          w(t);
          for (const line of t.split('\n')) {
            if (!/^[A-Za-z0-9+/=]{8,}$/.test(line)) continue;
            const req = JSON.parse(Buffer.from(line, 'base64').toString('utf8')) as { id: number; op: string };
            setTimeout(() => c.emitOut(`${Buffer.from(JSON.stringify({ id: req.id, ok: true, data: { echo: req.op } }), 'utf8').toString('base64')}\n`), 0);
          }
        };
      },
    });
    const h = createHelper({ host, env: () => ({ PATH: 'x' }), script: HELPER_SCRIPT, expectedSha256: HELPER_SHA256, timeoutMs: 1000 });
    const [a, b] = await Promise.all([h.request({ op: 'list_windows' }), h.request({ op: 'foreground' })]);
    expect(a).toEqual({ echo: 'list_windows' });
    expect(b).toEqual({ echo: 'foreground' });
    const c = host.children[0]!;
    expect(c.spec.command).toBe('powershell.exe');
    expect(c.spec.args.join(' ')).not.toContain('list_windows');
    expect(c.input.startsWith(`${HELPER_SCRIPT.length}\n${HELPER_SCRIPT}`)).toBe(true);
    expect(host.children).toHaveLength(1);
  });
  it('stopAll ends the process and fails what waits', async () => {
    const host = createFakeHost();
    const h = createHelper({ host, env: () => ({}), script: HELPER_SCRIPT, expectedSha256: HELPER_SHA256, timeoutMs: 2000 });
    const p = h.request({ op: 'ping' }).catch((e: Error) => e.message);
    await h.stopAll();
    expect(host.children[0]!.killed).toBe(true);
    expect(await p).toBeTypeOf('string');
  });
  it('a request that gets no answer fails by time', async () => {
    const host = createFakeHost();
    const h = createHelper({ host, env: () => ({}), script: HELPER_SCRIPT, expectedSha256: HELPER_SHA256, timeoutMs: 20 });
    await expect(h.request({ op: 'ping' })).rejects.toThrow(/вовремя/);
  });
});

describe('vision of models', () => {
  it('Gemini yes; the rest not confirmed', () => {
    expect(modelSeesImages('gemini', 'gemini-flash-lite-latest')).toBe(true);
    expect(modelSeesImages('deepseek', 'deepseek-flash')).toBe(false);
    expect(modelSeesImages('groq', 'openai/gpt-oss-120b')).toBe(false);
    expect(modelSeesImages('openrouter', 'some/model')).toBe(false);
    expect(modelSeesImages('ollama', 'qwen3.5')).toBe(false);
  });
});

const msg = (tool: string, args: Record<string, unknown>, over: Partial<ComputerCallMessage> = {}): ComputerCallMessage => ({ type: 'computer_call', callId: 'c', runId: 'r', tool: tool as never, args, localOnly: false, ...over });

function service(over: { windows?: WinInfo[]; frame?: string; elevated?: boolean; settings?: ScreenDeps['settings']; automatActive?: () => boolean; spendCapture?: () => boolean; runSeesImages?: () => boolean; killed?: () => boolean; helper?: ScreenDeps['helper'] } = {}) {
  const calls: { op: string; [k: string]: unknown }[] = [];
  const journal: { tool: string; args: unknown; decision: string; result: unknown }[] = [];
  const windows = over.windows ?? [win({ hwnd: 2 })];
  let frameHash = over.frame ?? 'F1';
  const saved: unknown[] = [];
  const deps: ScreenDeps = {
    helper: over.helper ?? {
      request: async (r) => {
        calls.push(r as never);
        if (r.op === 'list_windows') return { windows };
        if (r.op === 'ui_tree') return { text: 'e1 Button "OK"', passwordIds: ['e2'] };
        if (r.op === 'ocr') return { text: 'Привет', lines: [{ text: 'Привет', x: 1, y: 2, w: 3, h: 4 }], language: 'ru', note: '' };
        return {};
      },
      stopAll: async () => undefined,
    },
    capture: async () => ({ jpegBase64: 'AAAA', hash: frameHash, frame: { originX: 0, originY: 0, physW: 1920, physH: 1080, imgW: 1280, imgH: 720 } }),
    rules: () => rules,
    monitors: () => M,
    settings: over.settings ?? (() => DEFAULT_AUTOMAT_SETTINGS),
    automatActive: over.automatActive ?? (() => true),
    spendCapture: over.spendCapture ?? (() => true),
    spendStep: () => true,
    approvalOnScreen: () => false,
    killed: over.killed ?? (() => false),
    actionLog: { append: (e) => void journal.push(e as never) },
    isElevated: () => over.elevated ?? false,
    runSeesImages: over.runSeesImages ?? (() => true),
    onFrame: (x) => void saved.push(x),
    now: () => 1_000_000,
  };
  return { svc: createScreenService(deps), calls, journal, saved, setFrame: (h: string) => (frameHash = h) };
}

describe('B1/B3: observation only', () => {
  it('list_windows hides the windows of Magnus, Telegram and the closed ones', async () => {
    const t = service({ windows: [win({ hwnd: 1, pid: 10, process: 'magnus.exe', title: 'M.A.G.N.U.S' }), win({ hwnd: 3, process: 'telegram.exe', title: 'Telegram' }), win({ hwnd: 2, title: 'Блокнот' })] });
    const r = await t.svc.call(msg('list_windows', {}), {}, true);
    expect(r.ok).toBe(true);
    expect(r.text).toContain('Блокнот');
    expect(r.text).not.toContain('M.A.G.N.U.S');
    expect(r.text).not.toContain('Telegram |');
    expect(r.text).toMatch(/Скрыто окон: 2/);
  });
  it('ui_tree and the recognition answer as text and ask for no picture', async () => {
    const t = service();
    const tree = await t.svc.call(msg('ui_tree', { window: 2 }), { window: 2 }, true);
    expect(tree.ok).toBe(true);
    expect(tree.image).toBeUndefined();
    expect(tree.text).toContain('Button');
    expect(tree.text).toContain('e2');
    const ocr = await t.svc.call(msg('screen_ocr', {}), {}, true);
    expect(ocr.text).toContain('Привет');
    expect(JSON.stringify(t.journal)).not.toContain('Привет');
  });
  it('ui_tree of a window of Magnus or a password manager is refused', async () => {
    for (const w of [win({ hwnd: 5, pid: 11, process: 'magnus.exe', title: 'Запрос' }), win({ hwnd: 5, process: 'keepass.exe', title: 'Базы' })]) {
      const t = service({ windows: [w] });
      const r = await t.svc.call(msg('ui_tree', { window: 5 }), { window: 5 }, true);
      expect(r.ok).toBe(false);
      expect(t.calls.some((c) => c.op === 'ui_tree')).toBe(false);
      expect(t.journal.at(-1)).toMatchObject({ decision: 'denied' });
    }
  });
  it('a window of a process with more rights, while Magnus has none: the way of A2а', async () => {
    const t = service({ windows: [win({ hwnd: 2, elevated: true })], elevated: false });
    const r = await t.svc.call(msg('ui_tree', { window: 2 }), { window: 2 }, true);
    expect(r.ok).toBe(false);
    expect(r.text).toContain('admin_restart');
    expect(r.text).toMatch(/минут|другим способом/);
    const own = service({ windows: [win({ hwnd: 2, elevated: true })], elevated: true });
    expect((await own.svc.call(msg('ui_tree', { window: 2 }), { window: 2 }, true)).ok).toBe(true);
  });
  it('the recognition of an area with a window of Magnus in it is refused', async () => {
    const t = service({ windows: [win({ hwnd: 1, pid: 10, process: 'magnus.exe', title: 'M.A.G.N.U.S', rect: { x: 0, y: 0, w: 500, h: 500 } }), win({ hwnd: 2, rect: { x: 600, y: 0, w: 800, h: 600 } })] });
    expect((await t.svc.call(msg('screen_ocr', { x: 100, y: 100, w: 200, h: 200 }), { x: 100, y: 100, w: 200, h: 200 }, true)).ok).toBe(false);
    expect((await t.svc.call(msg('screen_ocr', { window: 2 }), { window: 2 }, true)).ok).toBe(true);
  });
  it('the missing Russian language pack is told in plain words', async () => {
    const t = service({ helper: { request: async (r) => (r.op === 'list_windows' ? { windows: [win({ hwnd: 2 })] } : { text: 'Hi', lines: [], language: 'profile', note: 'no-russian-pack' }), stopAll: async () => undefined } });
    const r = await t.svc.call(msg('screen_ocr', {}), {}, true);
    expect(r.text).toMatch(/русск/i);
    expect(t.svc.panel().ocr).toMatch(/русск/i);
  });
  it('the stop switches the observation off', async () => {
    const t = service({ killed: () => true });
    expect((await t.svc.call(msg('list_windows', {}), {}, true)).ok).toBe(false);
    expect(t.calls).toHaveLength(0);
  });
  it('a failure of the helper is an answer, not a crash', async () => {
    const t = service({ helper: { request: async () => { throw new Error('boom'); }, stopAll: async () => undefined } });
    const r = await t.svc.call(msg('list_windows', {}), {}, true);
    expect(r.ok).toBe(false);
    expect(r.text).toContain('boom');
  });
});

// Input (mouse, keyboard, windows, ui_invoke/ui_set_text) is implemented from stage 9: see tests/stage9-input.test.ts.

describe('B1: three levels of looking, the cheapest that is enough', () => {
  it('the picture: a cloud model gets it, in memory only, not in the journal, once per change', async () => {
    const t = service();
    const a = await t.svc.call(msg('screen_capture', {}), {}, true);
    expect(a.ok).toBe(true);
    expect(a.image).toBe('AAAA');
    const again = await t.svc.call(msg('screen_capture', {}), {}, true);
    expect(again.image).toBeUndefined();
    expect(again.text).toMatch(/не изменил/);
    t.setFrame('F2');
    expect((await t.svc.call(msg('screen_capture', {}), {}, true)).image).toBe('AAAA');
    const all = JSON.stringify(t.journal);
    expect(all).not.toContain('AAAA');
    expect(all).toMatch(/bytes/);
  });
  it('a private run gets no pictures at all (levels 1 and 2 only)', async () => {
    const t = service();
    const r = await t.svc.call(msg('screen_capture', {}, { localOnly: true }), {}, false);
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/Приватно/);
    expect(r.image).toBeUndefined();
    const ocr = await t.svc.call(msg('screen_ocr', {}, { localOnly: true }), {}, false);
    expect(ocr.ok).toBe(true);
  });
  it('the switch off, outside a session, a model without sight, a spent budget: a plain reason each', async () => {
    const off = service({ settings: () => ({ ...DEFAULT_AUTOMAT_SETTINGS, cloudScreen: false }) });
    expect((await off.svc.call(msg('screen_capture', {}), {}, true)).text).toMatch(/выключен/i);
    const out = service({ automatActive: () => false });
    expect((await out.svc.call(msg('screen_capture', {}), {}, true)).ok).toBe(false);
    const blind = service({ runSeesImages: () => false });
    expect((await blind.svc.call(msg('screen_capture', {}), {}, true)).text).toMatch(/не умеет видеть|не подтвержд/i);
    const spent = service({ spendCapture: () => false });
    expect((await spent.svc.call(msg('screen_capture', {}), {}, true)).text).toMatch(/бюджет|лимит/i);
  });
  it('a picture with a window of Magnus or a password manager in it is not made', async () => {
    const t = service({ windows: [win({ hwnd: 1, pid: 10, process: 'magnus.exe', title: 'M.A.G.N.U.S', rect: { x: 0, y: 0, w: 500, h: 500 } }), win({ hwnd: 2, rect: { x: 0, y: 0, w: 1920, h: 1080 } })] });
    const r = await t.svc.call(msg('screen_capture', {}), {}, true);
    expect(r.ok).toBe(false);
    expect(r.image).toBeUndefined();
  });
  it('the picture goes only to the preview in memory (the caller) and nowhere else', async () => {
    const t = service();
    await t.svc.call(msg('screen_capture', {}), {}, true);
    expect(t.saved).toEqual(['AAAA']);
    expect(JSON.stringify(t.journal)).not.toContain('AAAA');
  });
  it('stopAll stops the helper', async () => {
    const stop = vi.fn(async () => undefined);
    const t = service({ helper: { request: async () => ({ windows: [] }), stopAll: stop } });
    await t.svc.stopAll();
    expect(stop).toHaveBeenCalled();
  });
});
