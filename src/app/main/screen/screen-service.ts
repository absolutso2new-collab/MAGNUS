import { findWindows } from '../computer/window-match.js';
import { findTextLine, type OcrLine } from './text-find.js';
import type { ActionEntry } from '../../../security/action-log.js';
import type { AutomatSettings, ComputerCallMessage } from '../../shared/computer.js';
import { isScreenTool } from '../../shared/computer.js';
import { createControlGuard, createLoopDetector, createRateLimiter, forbiddenHotkey, HUMAN_PAUSE_TEXT, passwordRule, paymentRule, type InputSample } from './control-guard.js';
import type { CaptureFrame, Monitor, Point } from './coords.js';
import { fitSize } from './coords.js';
import type { Helper } from './helper.js';
import { blockedAtPointForInput, blockedForInputReason, blockedWindowReason, rectsOverlap, type Rect, type WinInfo, type WindowRules } from './window-guard.js';

export interface ScreenOutcome {
  ok: boolean;
  text: string;
  image?: string;
}

export interface CapturedFrame {
  jpegBase64: string;
  /** Hash of the pixels, to tell whether the screen changed. */
  hash: string;
  frame: CaptureFrame;
}

export interface ScreenDeps {
  helper: Pick<Helper, 'request' | 'stopAll'>;
  /** The region in physical pixels of the desktop, scaled so that the longest side is at most `maxSide`. In memory only. */
  capture: (region: Rect, maxSide: number) => Promise<CapturedFrame>;
  rules: () => WindowRules;
  monitors: () => readonly Monitor[];
  settings: () => AutomatSettings;
  automatActive: () => boolean;
  spendCapture: () => boolean;
  /** One unit of the step budget of the session (B4ж): every input action spends one; observation does not. */
  spendStep: () => boolean;
  killed: () => boolean;
  /** Is a window of Magnus (approval or access) waiting for the owner right now: input is paused while it is (B4б). */
  approvalOnScreen: () => boolean;
  actionLog: { append(e: ActionEntry): void };
  isElevated: () => boolean;
  /** Does the model of this run take pictures (by the documentation of its provider). */
  runSeesImages: (msg: ComputerCallMessage) => boolean;
  /** The last picture for the tab "Автомат": kept in memory by the caller, never written anywhere. */
  onFrame: (jpegBase64: string, at: number) => void;
  now: () => number;
  /** Local vision model for screen_read. */
  visionLocal?: { read: (imageJpegBase64: string, question?: string) => Promise<{ ok: boolean; text: string }> };
  /** Told the point the last input action worked at (or the monitor's own cursor), for the overlay to outline the right monitor. */
  onCursor?: (p: Point) => void;
  /** Moves the main Magnus window aside when it blocks reading a target window (never approval/access windows). */
  stepAside?: () => Promise<void>;
  /** Wait briefly for human input idle when the user just pressed Enter to send the prompt. */
  waitQuiet?: boolean;
}

const ELEVATED_TEXT = 'Окно принадлежит программе с правами администратора, а Магнус запущен без них: Windows не даёт его читать. Запроси права через admin_restart (владелец нажмёт окно UAC, ждём около минуты) или сделай это другим способом.';
export const OCR_PACK_NOTE = 'Не установлен русский языковой пакет для распознавания текста: Параметры, Время и язык, Язык и регион, Добавить язык, Русский (с распознаванием текста). Пока читается английский текст.';
const SESSION_TEXT = 'Управление компьютером (мышь, клавиатура, окна) работает только внутри сеанса «Автомата» с его бюджетом. Наблюдение (list_windows, ui_tree, screen_ocr, screen_capture) работает и без сеанса.';
const STOP_TEXT = 'Включена аварийная остановка: управление выключено.';
const BUDGET_TEXT = 'Бюджет шагов этого сеанса закончился (вкладка «Автомат», блок «Автомат»). Сообщи владельцу, что сделано и что осталось, или дождись продления.';
const LOOP_TEXT = 'Это одно и то же действие в одном и том же состоянии третий раз подряд: похоже на зацикливание. Смени подход (другой способ, другое окно) или остановись и спроси владельца.';
const NO_TREE_TEXT = 'У этого элемента нет свежего ui_tree: вызови ui_tree нужного окна и возьми id оттуда (элементы прошлого окна не действуют).';
const MINIMIZED_TEXT = 'Окно свёрнуто, его нет на экране: читать нечего. Сначала вызови focus_window для этого окна (оно развернётся), потом читай.';
const NOT_LISTED_TEXT = 'Такого окна нет в списке. Возьми номер из list_windows.';

const DEFAULT_MAX_SIDE = 1280;
/** type_text is cut into pieces this big, each with its own fresh foreground-window check right before it is sent (boundary B4а for the keyboard). */
const TYPE_CHUNK_CHARS = 50;
const sizeOf = (b64: string) => Math.floor((b64.length * 3) / 4);
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const SETTLE_MS = 350;

/** The tools of the screen: observation (always available) and input (mouse, keyboard, windows, UI Automation, inside a session only). */
export function createScreenService(deps: ScreenDeps) {
  let lastHash: string | undefined;
  let lastShotAt = 0;
  let lastOcrNote = '';
  let seen: { hwnd: number; title: string; process: string }[] = [];
  let lastTreeWindow: number | undefined;
  let lastPasswordIds = new Set<string>();

  const controlGuard = createControlGuard({
    now: deps.now,
    approvalOnScreen: deps.approvalOnScreen,
    killed: deps.killed,
    takeover: () => deps.settings().takeover,
    holdMs: 3000,
  });
  const loop = createLoopDetector(3);
  const rate = createRateLimiter({ now: deps.now, perSecond: () => deps.settings().actionsPerSecond, pauseMs: () => deps.settings().actionPauseMs });

  const journal = (tool: string, args: Record<string, unknown>, decision: ActionEntry['decision'], result: unknown, runId: string) => {
    try {
      deps.actionLog.append({ tool: `screen:${tool}`, args, decision, result, taskId: runId });
    } catch {
      // the journal must not block a refusal
    }
  };
  const deny = (msg: ComputerCallMessage, text: string, rule: string): ScreenOutcome => {
    journal(msg.tool, {}, 'denied', { rule }, msg.runId);
    return { ok: false, text };
  };
  const ok = (msg: ComputerCallMessage, text: string, result: unknown = {}): ScreenOutcome => {
    journal(msg.tool, {}, 'auto', result, msg.runId);
    return { ok: true, text };
  };

  async function windows(): Promise<WinInfo[]> {
    const r = (await deps.helper.request({ op: 'list_windows' })) as { windows?: WinInfo[] };
    return r.windows ?? [];
  }
  async function foreground(): Promise<WinInfo | undefined> {
    const r = (await deps.helper.request({ op: 'foreground' })) as { window?: WinInfo };
    return r.window;
  }

  /**
   * A window closed for the agent that the picture of this region would show. The list runs from the top window down: for a picture
   * of one window (`target`) only the windows above it count, a window of Magnus that lies behind it is not in the picture.
   */
  const blockedIn = (list: readonly WinInfo[], region: Rect, target?: number): string | undefined => {
    for (const w of list) {
      if (target !== undefined && w.hwnd === target) break;
      if (!rectsOverlap(w.rect, region)) continue;
      const why = blockedWindowReason(w, deps.rules());
      if (why) return why;
    }
    return undefined;
  };

  function regionOf(args: Record<string, unknown>, list: readonly WinInfo[]): Rect | { error: string } {
    const num = (k: string) => (typeof args[k] === 'number' ? (args[k] as number) : undefined);
    if (typeof args['window'] === 'number') {
      const w = list.find((x) => x.hwnd === args['window']);
      if (w && (w.rect.x <= -30_000 || w.rect.y <= -30_000)) return { error: MINIMIZED_TEXT };
      return w ? w.rect : { error: NOT_LISTED_TEXT };
    }
    const [x, y, w, h] = [num('x'), num('y'), num('w'), num('h')];
    if (x !== undefined && y !== undefined && w !== undefined && h !== undefined) return { x, y, w, h };
    const primary = deps.monitors()[0];
    return primary ? { x: primary.x, y: primary.y, w: primary.w, h: primary.h } : { error: 'Мониторы не найдены.' };
  }

  /** A name the model gave instead of a handle: only windows the agent may see are searched; the first of several wins. */
  async function resolveWindowName(name: string): Promise<number | string> {
    const all = await windows();
    const shown = all.filter((w) => blockedWindowReason(w, deps.rules()) === undefined);
    seen = shown.map((w) => ({ hwnd: w.hwnd, title: w.title, process: w.process }));
    const found = findWindows(shown, name);
    if (found.length > 0) return found[0]!.hwnd;
    const open = shown.slice(0, 25).map((w) => `${w.process} «${w.title}»`).join('; ');
    return `Окно «${name.slice(0, 100)}» не найдено среди открытых.${open !== '' ? ` Открыты: ${open}.` : ''} Если программа не запущена, запусти её через open_app.`;
  }

  // --- observation (no session needed) --------------------------------------------------------------------

  async function listWindows(msg: ComputerCallMessage): Promise<ScreenOutcome> {
    const all = await windows();
    const shown = all.filter((w) => blockedWindowReason(w, deps.rules()) === undefined);
    seen = shown.map((w) => ({ hwnd: w.hwnd, title: w.title, process: w.process }));
    journal(msg.tool, {}, 'auto', { count: shown.length }, msg.runId);
    const rows = shown.map((w) => `${w.hwnd} | ${w.title} | ${w.process} | ${w.rect.x},${w.rect.y},${w.rect.w},${w.rect.h}${w.elevated ? ' | права администратора' : ''}`);
    const hidden = all.length - shown.length;
    return { ok: true, text: `${rows.join('\n')}${hidden > 0 ? `\nСкрыто окон: ${hidden} (окна Магнуса и закрытые для агента).` : ''}` };
  }

  async function uiTree(msg: ComputerCallMessage, args: { window: number; depth?: number }): Promise<ScreenOutcome> {
    const w = (await windows()).find((x) => x.hwnd === args.window);
    if (!w) return { ok: false, text: NOT_LISTED_TEXT };
    const why = blockedWindowReason(w, deps.rules());
    if (why) return deny(msg, `Это окно закрыто для агента: ${why}.`, 'window');
    if (w.elevated && !deps.isElevated()) return deny(msg, ELEVATED_TEXT, 'uipi');
    const r = (await deps.helper.request({ op: 'ui_tree', window: w.hwnd, ...(args.depth !== undefined ? { depth: args.depth } : {}) })) as { text?: string; passwordIds?: string[] };
    lastTreeWindow = w.hwnd;
    lastPasswordIds = new Set(r.passwordIds ?? []);
    journal(msg.tool, { level: 1 }, 'auto', { length: (r.text ?? '').length }, msg.runId);
    const pw = r.passwordIds ?? [];
    return { ok: true, text: `${r.text ?? ''}${pw.length > 0 ? `\nПоля пароля: ${pw.join(', ')} (их названия скрыты).` : ''}` };
  }

  async function resolveRegionAndGate(
    msg: ComputerCallMessage,
    args: Record<string, unknown>,
  ): Promise<{ list: WinInfo[]; region: Rect } | { outcome: ScreenOutcome }> {
    const target = typeof args['window'] === 'number' ? (args['window'] as number) : undefined;
    let list = await windows();
    let region = regionOf(args, list);
    if ('error' in region) return { outcome: { ok: false, text: region.error } };
    let why = blockedIn(list, region, target);
    if (why && target !== undefined && why.includes('самого Магнуса') && deps.stepAside && !deps.approvalOnScreen()) {
      if (deps.automatActive()) {
        await deps.helper.request({ op: 'focus_window', window: target }).catch(() => undefined);
      }
      list = await windows();
      region = regionOf(args, list);
      if ('error' in region) return { outcome: { ok: false, text: region.error } };
      why = blockedIn(list, region, target);
      if (why && why.includes('самого Магнуса') && !deps.approvalOnScreen()) {
        await deps.stepAside().catch(() => undefined);
        await sleep(180);
        list = await windows();
        region = regionOf(args, list);
        if ('error' in region) return { outcome: { ok: false, text: region.error } };
        why = blockedIn(list, region, target);
      }
    }
    if (why) {
      const text =
        msg.tool === 'screen_ocr' || msg.tool === 'click_text'
          ? `В этой области есть окно, закрытое для агента (${why}). Укажи окно (window) или область без него.`
          : `В кадр попало бы окно, закрытое для агента (${why}). Снимок не сделан. Укажи окно (window) или область без него.`;
      return { outcome: deny(msg, text, 'window') };
    }
    return { list, region };
  }

  async function ocr(msg: ComputerCallMessage, args: Record<string, unknown>): Promise<ScreenOutcome> {
    const gated = await resolveRegionAndGate(msg, args);
    if ('outcome' in gated) return gated.outcome;
    const { region } = gated;
    const r = (await deps.helper.request({ op: 'ocr', x: region.x, y: region.y, w: region.w, h: region.h })) as { text?: string; lines?: { text: string; x: number; y: number; w: number; h: number }[]; note?: string };
    lastOcrNote = r.note === 'no-russian-pack' ? OCR_PACK_NOTE : '';
    journal(msg.tool, { level: 2 }, 'auto', { length: (r.text ?? '').length }, msg.runId);
    const lines = (r.lines ?? []).map((l) => `"${l.text}" [${l.x},${l.y},${l.w},${l.h}]`).join('\n');
    return { ok: true, text: `${lines === '' ? 'Текст не найден.' : lines}${lastOcrNote === '' ? '' : `\n${lastOcrNote}`}` };
  }

  async function capture(msg: ComputerCallMessage, args: Record<string, unknown>, cloud: boolean): Promise<ScreenOutcome> {
    const s = deps.settings();
    if (!deps.automatActive()) return deny(msg, 'Снимки экрана делаются только внутри сеанса «Автомата». Пока достаточно ui_tree и screen_ocr.', 'session');
    if (!cloud) return deny(msg, 'В режиме «Приватно» снимков нет: доступны только ui_tree и screen_ocr (уровни 1 и 2), всё остаётся на компьютере.', 'private');
    if (!s.cloudScreen) return deny(msg, 'Показ экрана облачной модели выключен в Настройках (вкладка «Автомат», блок «Экран»). Работай по ui_tree и screen_ocr.', 'switch');
    if (!deps.runSeesImages(msg)) return deny(msg, 'Модель этого запуска не умеет видеть изображения (не подтверждено по документации провайдера). Работай по ui_tree и screen_ocr; картинки видит Gemini при ключе и согласии.', 'vision');
    const gated = await resolveRegionAndGate(msg, args);
    if ('outcome' in gated) return gated.outcome;
    const { region } = gated;
    const maxSide = typeof args['maxSide'] === 'number' ? Math.min(1568, Math.max(640, args['maxSide'])) : DEFAULT_MAX_SIDE;
    const shot = await deps.capture(region, maxSide);
    if (shot.hash === lastHash) {
      journal(msg.tool, { level: 3 }, 'auto', { changed: false }, msg.runId);
      return { ok: true, text: 'Экран не изменился с прошлого снимка: картинка не отправляется.' };
    }
    if (!deps.spendCapture()) return deny(msg, 'Бюджет снимков этого сеанса исчерпан (лимит в Настройках, вкладка «Автомат»). Работай по ui_tree и screen_ocr.', 'budget');
    lastHash = shot.hash;
    lastShotAt = deps.now();
    deps.onFrame(shot.jpegBase64, lastShotAt);
    const size = fitSize(region.w, region.h, maxSide);
    journal(msg.tool, { level: 3 }, 'auto', { changed: true, bytes: sizeOf(shot.jpegBase64), w: size.w, h: size.h }, msg.runId);
    return { ok: true, text: `Снимок ${shot.frame.imgW}x${shot.frame.imgH} (область ${region.x},${region.y},${region.w},${region.h} в пикселях экрана).`, image: shot.jpegBase64 };
  }

  async function screenRead(msg: ComputerCallMessage, args: Record<string, unknown>): Promise<ScreenOutcome> {
    if (!deps.visionLocal) {
      return deny(msg, 'Локальная модель зрения не подключена. Выберите модель в «Моделях и ключах».', 'vision');
    }
    const gated = await resolveRegionAndGate(msg, args);
    if ('outcome' in gated) return gated.outcome;
    const { region } = gated;
    const shot = await deps.capture(region, 1568);
    const q = typeof args['question'] === 'string' ? args['question'] : undefined;
    const r = await deps.visionLocal.read(shot.jpegBase64, q);
    journal(msg.tool, { level: 2 }, 'auto', { w: region.w, h: region.h, answerLength: (r.text ?? '').length }, msg.runId);
    return { ok: r.ok, text: r.text };
  }

  // --- input (B4а-з): the gate every action below goes through first --------------------------------------

  /** Boundaries j/в/б/г: session, stop, approval window, the owner's own hand. Cheap checks first, no helper call while any of them refuses. */
  async function controlGate(msg: ComputerCallMessage, allowWait = false): Promise<ScreenOutcome | { sample: InputSample }> {
    if (deps.killed()) return deny(msg, STOP_TEXT, 'stop');
    if (!deps.automatActive()) return deny(msg, SESSION_TEXT, 'session');
    if (deps.approvalOnScreen()) return deny(msg, 'Управление на паузе: на экране окно одобрения Магнуса. Решите в нём; потом работа продолжится.', 'approval');
    let sample = (await deps.helper.request({ op: 'input_state' })) as InputSample;
    let verdict = controlGuard.check(sample);
    if (!verdict.ok && allowWait && deps.waitQuiet === true) {
      for (let i = 0; i < 3; i++) {
        await sleep(1100);
        if (deps.killed()) return deny(msg, STOP_TEXT, 'stop');
        if (deps.approvalOnScreen()) return deny(msg, 'Управление на паузе: на экране окно одобрения Магнуса. Решите в нём; потом работа продолжится.', 'approval');
        sample = (await deps.helper.request({ op: 'input_state' })) as InputSample;
        verdict = controlGuard.check(sample);
        if (verdict.ok) break;
      }
    }
    if (!verdict.ok) return deny(msg, verdict.text, 'control');
    return { sample };
  }

  /** Boundary з: the loop detector and the step budget, once the control gate is through. */
  function paceGate(msg: ComputerCallMessage, actionKey: string, stateKey: string): ScreenOutcome | undefined {
    if (loop.note(actionKey, stateKey) === 'loop') return deny(msg, LOOP_TEXT, 'loop');
    if (!deps.spendStep()) return deny(msg, BUDGET_TEXT, 'budget');
    return undefined;
  }

  async function pace(): Promise<void> {
    const wait = rate.waitMs();
    if (wait > 0) await sleep(wait);
    rate.mark();
  }

  const afterAction = (sample: InputSample, cursor?: Point): void => {
    controlGuard.afterOwnAction({ idleMs: 0, cursor: cursor ?? sample.cursor });
    if (cursor) deps.onCursor?.(cursor);
  };

  /** Boundary а: the window really under a point, checked before the move and again after it lands there. Consoles count as closed. */
  async function pointGate(msg: ComputerCallMessage, p: Point): Promise<ScreenOutcome | { hwnd: number | undefined }> {
    const list = await windows();
    const why = blockedAtPointForInput(list, deps.rules(), p);
    if (why) return deny(msg, `В этой точке окно, закрытое для агента (${why}).`, 'window');
    const elevated = list.some((w) => rectsOverlap(w.rect, { x: p.x, y: p.y, w: 1, h: 1 }) && w.elevated);
    if (elevated && !deps.isElevated()) return deny(msg, ELEVATED_TEXT, 'uipi');
    return { hwnd: list.find((w) => rectsOverlap(w.rect, { x: p.x, y: p.y, w: 1, h: 1 }))?.hwnd };
  }

  /** Moves the cursor to `p`, judging the point before the move and again once it has landed (boundary а). */
  async function moveAndRecheck(msg: ComputerCallMessage, p: Point): Promise<ScreenOutcome | { hwnd: number | undefined }> {
    const before = await pointGate(msg, p);
    if ('ok' in before) return before;
    const again = await controlGate(msg);
    if ('ok' in again) return again;
    await deps.helper.request({ op: 'mouse_move', x: p.x, y: p.y });
    const after = await pointGate(msg, p);
    if ('ok' in after) return after;
    return after;
  }

  /**
   * The cursor goes to `p` for a click or a scroll, which is sent after it: the stop, the approval window and the owner's hand are read
   * again before the move and once more after it (the move is the agent's own input, so it is noted before the second reading), each
   * time together with the window under the point.
   */
  async function moveForSend(msg: ComputerCallMessage, p: Point): Promise<ScreenOutcome | { hwnd: number | undefined }> {
    const before = await pointGate(msg, p);
    if ('ok' in before) return before;
    const again = await controlGate(msg);
    if ('ok' in again) return again;
    await deps.helper.request({ op: 'mouse_move', x: p.x, y: p.y });
    controlGuard.afterOwnAction({ idleMs: 0, cursor: p });
    const after = await pointGate(msg, p);
    if ('ok' in after) return after;
    const again2 = await controlGate(msg);
    if ('ok' in again2) return again2;
    return after;
  }

  /** Boundary а, е: a window found by handle, judged the same way as a point (closed windows, UIPI). */
  async function windowGate(msg: ComputerCallMessage, hwnd: number): Promise<ScreenOutcome | { w: WinInfo }> {
    const w = (await windows()).find((x) => x.hwnd === hwnd);
    if (!w) return { ok: false, text: NOT_LISTED_TEXT };
    const why = blockedForInputReason(w, deps.rules());
    if (why) return deny(msg, `Это окно закрыто для агента: ${why}.`, 'window');
    if (w.elevated && !deps.isElevated()) return deny(msg, ELEVATED_TEXT, 'uipi');
    return { w };
  }

  async function mouseClick(msg: ComputerCallMessage, a: { x: number; y: number; button?: 'left' | 'right'; double?: boolean }): Promise<ScreenOutcome> {
    const gate = await controlGate(msg, true);
    if ('ok' in gate) return gate;
    const before = await pointGate(msg, { x: a.x, y: a.y });
    if ('ok' in before) return before;
    const pace1 = paceGate(msg, `mouse_click:${a.x},${a.y},${a.button ?? 'left'},${a.double ?? false}`, `${before.hwnd ?? 'none'}`);
    if (pace1) return pace1;
    await pace(); // the pause/rate limit happens here, so the recheck right below is the last thing before the click, not before a sleep
    const after = await moveForSend(msg, { x: a.x, y: a.y });
    if ('ok' in after) return after;
    await deps.helper.request({ op: 'mouse_click', x: a.x, y: a.y, ...(a.button ? { button: a.button } : {}), ...(a.double !== undefined ? { double: a.double } : {}) });
    afterAction(gate.sample, { x: a.x, y: a.y });
    return ok(msg, `Клик (${a.button ?? 'left'}${a.double === true ? ', двойной' : ''}) в точке ${a.x},${a.y}.`);
  }

  const UI_LINE_RE = /^\s*e\d+\s+\S+\s+"([^"]*)"\s+\[(-?\d+),(-?\d+),(\d+),(\d+)\](.*)$/;

  function findInUiTree(treeText: string, query: string, region: Rect): { x: number; y: number; text: string } | undefined {
    const items: OcrLine[] = [];
    for (const raw of treeText.split(/\r?\n/)) {
      const m = UI_LINE_RE.exec(raw);
      if (!m) continue;
      const label = m[1]!.trim();
      const tail = m[6] ?? '';
      if (label === '' || tail.includes('disabled') || tail.includes('PASSWORD')) continue;
      const x = Number(m[2]);
      const y = Number(m[3]);
      const w = Number(m[4]);
      const h = Number(m[5]);
      if (w <= 0 || h <= 0) continue;
      const cx = x + w / 2;
      const cy = y + h / 2;
      if (cx < region.x || cx > region.x + region.w || cy < region.y || cy > region.y + region.h) continue;
      items.push({ text: label, x, y, w, h });
    }
    const hit = findTextLine(items, query);
    if (!hit) return undefined;
    return { x: Math.round(hit.line.x + hit.line.w / 2), y: Math.round(hit.line.y + hit.line.h / 2), text: hit.line.text };
  }

  /** Finds a text on the window (or the screen) via UI Automation first, then Windows OCR, and clicks or hovers it. */
  async function clickText(msg: ComputerCallMessage, a: { text: string; window?: number; action?: 'click' | 'double' | 'right' | 'hover' }): Promise<ScreenOutcome> {
    if (a.window !== undefined) {
      const focused = await focusWindow(msg, { window: a.window });
      if (!focused.ok) return focused;
      await sleep(SETTLE_MS);
    }
    const gated = await resolveRegionAndGate(msg, a.window !== undefined ? { window: a.window } : {});
    if ('outcome' in gated) return gated.outcome;
    const { region } = gated;
    if (a.window !== undefined) {
      try {
        const tree = (await deps.helper.request({ op: 'ui_tree', window: a.window, depth: 8 })) as { text?: string };
        if (typeof tree.text === 'string' && tree.text !== '') {
          const uiHit = findInUiTree(tree.text, a.text, region);
          if (uiHit) {
            if (a.action === 'hover') return mouseMove(msg, { x: uiHit.x, y: uiHit.y });
            return mouseClick(msg, { x: uiHit.x, y: uiHit.y, ...(a.action === 'right' ? { button: 'right' as const } : {}), ...(a.action === 'double' ? { double: true } : {}) });
          }
        }
      } catch {
        // fall back to Windows OCR below
      }
    }
    const r = (await deps.helper.request({ op: 'ocr', x: region.x, y: region.y, w: region.w, h: region.h })) as { lines?: OcrLine[] };
    const lines = r.lines ?? [];
    const hit = findTextLine(lines, a.text);
    if (!hit) {
      const seen = lines.slice(0, 15).map((l) => `«${l.text}»`).join(', ');
      return { ok: false, text: `Текст «${a.text.slice(0, 100)}» на ${a.window !== undefined ? 'окне' : 'экране'} не найден.${seen !== '' ? ` Видно: ${seen}.` : ' Распознавание ничего не увидело.'} Попробуй другое слово, прокрути список или прочитай окно через screen_read.` };
    }
    if (a.action === 'hover') return mouseMove(msg, { x: hit.x, y: hit.y });
    return mouseClick(msg, { x: hit.x, y: hit.y, ...(a.action === 'right' ? { button: 'right' as const } : {}), ...(a.action === 'double' ? { double: true } : {}) });
  }

  async function mouseMove(msg: ComputerCallMessage, a: { x: number; y: number }): Promise<ScreenOutcome> {
    const gate = await controlGate(msg, true);
    if ('ok' in gate) return gate;
    const before = await pointGate(msg, { x: a.x, y: a.y });
    if ('ok' in before) return before;
    const pace1 = paceGate(msg, `mouse_move:${a.x},${a.y}`, `${before.hwnd ?? 'none'}`);
    if (pace1) return pace1;
    await pace();
    const moved = await moveAndRecheck(msg, { x: a.x, y: a.y });
    if ('ok' in moved) return moved;
    afterAction(gate.sample, { x: a.x, y: a.y });
    return ok(msg, `Курсор в точке ${a.x},${a.y}.`);
  }

  async function mouseDrag(msg: ComputerCallMessage, a: { fromX: number; fromY: number; toX: number; toY: number }): Promise<ScreenOutcome> {
    const gate = await controlGate(msg, true);
    if ('ok' in gate) return gate;
    const pace1 = paceGate(msg, `mouse_drag:${a.fromX},${a.fromY},${a.toX},${a.toY}`, 'drag');
    if (pace1) return pace1;
    await pace(); // sleep first, so the checks right below (the last thing before the drag) are not followed by one
    const list = await windows();
    const fromWhy = blockedAtPointForInput(list, deps.rules(), { x: a.fromX, y: a.fromY });
    if (fromWhy) return deny(msg, `В начальной точке окно, закрытое для агента (${fromWhy}).`, 'window');
    const toWhy = blockedAtPointForInput(list, deps.rules(), { x: a.toX, y: a.toY });
    if (toWhy) return deny(msg, `В конечной точке окно, закрытое для агента (${toWhy}).`, 'window');
    const elevatedAt = (p: Point) => list.some((w) => rectsOverlap(w.rect, { x: p.x, y: p.y, w: 1, h: 1 }) && w.elevated);
    if ((elevatedAt({ x: a.fromX, y: a.fromY }) || elevatedAt({ x: a.toX, y: a.toY })) && !deps.isElevated()) return deny(msg, ELEVATED_TEXT, 'uipi');
    const again = await controlGate(msg);
    if ('ok' in again) return again;
    await deps.helper.request({ op: 'mouse_drag', fromX: a.fromX, fromY: a.fromY, toX: a.toX, toY: a.toY });
    afterAction(gate.sample, { x: a.toX, y: a.toY });
    return ok(msg, `Перетащено из ${a.fromX},${a.fromY} в ${a.toX},${a.toY}.`);
  }

  async function mouseScroll(msg: ComputerCallMessage, a: { x: number; y: number; amount: number }): Promise<ScreenOutcome> {
    const gate = await controlGate(msg, true);
    if ('ok' in gate) return gate;
    const before = await pointGate(msg, { x: a.x, y: a.y });
    if ('ok' in before) return before;
    const pace1 = paceGate(msg, `mouse_scroll:${a.x},${a.y}`, `${before.hwnd ?? 'none'}`);
    if (pace1) return pace1;
    await pace();
    const after = await moveForSend(msg, { x: a.x, y: a.y });
    if ('ok' in after) return after;
    await deps.helper.request({ op: 'mouse_scroll', x: a.x, y: a.y, amount: a.amount });
    afterAction(gate.sample, { x: a.x, y: a.y });
    return ok(msg, `Прокрутка (${a.amount}) в точке ${a.x},${a.y}.`);
  }

  /** Keyboard goes wherever Windows has the focus: the foreground window is judged instead of a point (boundary а, е). */
  async function focusedWindowGate(msg: ComputerCallMessage): Promise<ScreenOutcome | { w: WinInfo | undefined }> {
    const w = await foreground();
    if (!w) return { w: undefined };
    const why = blockedForInputReason(w, deps.rules());
    if (why) return deny(msg, `Окно с фокусом закрыто для агента: ${why}. Активируй нужное окно (focus_window) или проверь, что открыто.`, 'window');
    if (w.elevated && !deps.isElevated()) return deny(msg, ELEVATED_TEXT, 'uipi');
    return { w };
  }

  async function keyPress(msg: ComputerCallMessage, a: { key: string }): Promise<ScreenOutcome> {
    const gate = await controlGate(msg, true);
    if ('ok' in gate) return gate;
    const focus0 = await focusedWindowGate(msg);
    if ('ok' in focus0) return focus0;
    const pace1 = paceGate(msg, `key_press:${a.key}`, `${focus0.w?.hwnd ?? 'none'}`);
    if (pace1) return pace1;
    await pace();
    const focus = await focusedWindowGate(msg); // the window with focus is read again right here: nothing else happens between this and the send
    if ('ok' in focus) return focus;
    const again = await controlGate(msg);
    if ('ok' in again) return again;
    await deps.helper.request({ op: 'key_press', key: a.key });
    afterAction(gate.sample);
    return ok(msg, `Клавиша «${a.key}».`);
  }

  /** Keys held down for a time (games: walking, running). Judged like a hotkey: the same forbidden combinations, the same window with focus. */
  async function keyHold(msg: ComputerCallMessage, a: { keys: string[]; ms: number }): Promise<ScreenOutcome> {
    const gate = await controlGate(msg, true);
    if ('ok' in gate) return gate;
    const forbidden = forbiddenHotkey(a.keys, deps.rules().open === true);
    if (forbidden) return deny(msg, forbidden, 'forbidden_hotkey');
    const focus0 = await focusedWindowGate(msg);
    if ('ok' in focus0) return focus0;
    if (!deps.spendStep()) return deny(msg, BUDGET_TEXT, 'budget');
    await pace();
    const focus = await focusedWindowGate(msg);
    if ('ok' in focus) return focus;
    const again = await controlGate(msg);
    if ('ok' in again) return again;
    await deps.helper.request({ op: 'key_hold', keys: a.keys, ms: a.ms });
    afterAction(gate.sample);
    return ok(msg, `Клавиши ${a.keys.join('+')} удержаны ${a.ms} мс.`);
  }

  async function hotkey(msg: ComputerCallMessage, a: { keys: string[] }): Promise<ScreenOutcome> {
    const gate = await controlGate(msg, true);
    if ('ok' in gate) return gate;
    const forbidden = forbiddenHotkey(a.keys, deps.rules().open === true);
    if (forbidden) return deny(msg, forbidden, 'forbidden_hotkey');
    const focus0 = await focusedWindowGate(msg);
    if ('ok' in focus0) return focus0;
    const pace1 = paceGate(msg, `hotkey:${a.keys.join('+')}`, `${focus0.w?.hwnd ?? 'none'}`);
    if (pace1) return pace1;
    await pace();
    const focus = await focusedWindowGate(msg);
    if ('ok' in focus) return focus;
    const again = await controlGate(msg);
    if ('ok' in again) return again;
    await deps.helper.request({ op: 'hotkey', keys: a.keys });
    afterAction(gate.sample);
    return ok(msg, `Сочетание ${a.keys.join('+')}.`);
  }

  async function typeText(msg: ComputerCallMessage, a: { text: string }): Promise<ScreenOutcome> {
    const gate = await controlGate(msg, true);
    if ('ok' in gate) return gate;
    const focus0 = await focusedWindowGate(msg);
    if ('ok' in focus0) return focus0;
    const focused = (await deps.helper.request({ op: 'focused' })) as { isPassword?: boolean };
    const pw = passwordRule(focused.isPassword !== undefined ? { isPassword: focused.isPassword } : undefined, deps.settings().noAsk);
    if (!pw.ok) return deny(msg, pw.text, 'password');
    const card = paymentRule(a.text, deps.settings().noAsk);
    if (!card.ok) return deny(msg, card.text, 'payment');
    const pace1 = paceGate(msg, `type_text:${a.text.length}`, `${focus0.w?.hwnd ?? 'none'}`);
    if (pace1) return pace1;
    await pace();
    // sent in pieces, the window with focus checked fresh before EACH one: a long string must not type blind for seconds
    for (let i = 0; i < a.text.length; i += TYPE_CHUNK_CHARS) {
      const focus = await focusedWindowGate(msg);
      if ('ok' in focus) return i > 0 ? { ...focus, text: `Успели ввести ${i} из ${a.text.length} симв., потом: ${focus.text}` } : focus;
      const again = await controlGate(msg);
      if ('ok' in again) return i > 0 ? { ...again, text: `Успели ввести ${i} из ${a.text.length} симв., потом: ${again.text}` } : again;
      await deps.helper.request({ op: 'type_text', text: a.text.slice(i, i + TYPE_CHUNK_CHARS) });
      controlGuard.afterOwnAction({ idleMs: 0, cursor: again.sample.cursor });
    }
    afterAction(gate.sample);
    return ok(msg, `Введён текст (${a.text.length} симв.).`);
  }

  async function focusWindow(msg: ComputerCallMessage, a: { window: number }): Promise<ScreenOutcome> {
    const gate = await controlGate(msg, true);
    if ('ok' in gate) return gate;
    const w0 = await windowGate(msg, a.window);
    if ('ok' in w0) return w0;
    const pace1 = paceGate(msg, 'focus_window', `${w0.w.hwnd}:${w0.w.rect.x},${w0.w.rect.y}`);
    if (pace1) return pace1;
    await pace();
    const w = await windowGate(msg, a.window);
    if ('ok' in w) return w;
    const again = await controlGate(msg);
    if ('ok' in again) return again;
    const r = (await deps.helper.request({ op: 'focus_window', window: a.window })) as { ok?: boolean };
    afterAction(gate.sample);
    return ok(msg, r.ok === true ? `Окно «${w.w.title}» активировано.` : `Попытка активировать окно «${w.w.title}»: Windows не отдаёт фокус программе, которая сейчас не на переднем плане. Попробуй снова или другим способом.`);
  }

  async function moveResizeWindow(msg: ComputerCallMessage, a: { window: number; x: number; y: number; w: number; h: number }): Promise<ScreenOutcome> {
    const gate = await controlGate(msg, true);
    if ('ok' in gate) return gate;
    const w0 = await windowGate(msg, a.window);
    if ('ok' in w0) return w0;
    const pace1 = paceGate(msg, `move_resize_window:${a.x},${a.y},${a.w},${a.h}`, `${w0.w.hwnd}`);
    if (pace1) return pace1;
    await pace();
    const w = await windowGate(msg, a.window);
    if ('ok' in w) return w;
    const again = await controlGate(msg);
    if ('ok' in again) return again;
    await deps.helper.request({ op: 'move_resize_window', window: a.window, x: a.x, y: a.y, w: a.w, h: a.h });
    afterAction(gate.sample);
    return ok(msg, `Окно «${w.w.title}» перемещено и изменено: ${a.x},${a.y},${a.w},${a.h}.`);
  }

  async function minimizeWindow(msg: ComputerCallMessage, a: { window: number }): Promise<ScreenOutcome> {
    const gate = await controlGate(msg, true);
    if ('ok' in gate) return gate;
    const w0 = await windowGate(msg, a.window);
    if ('ok' in w0) return w0;
    const pace1 = paceGate(msg, 'minimize_window', `${w0.w.hwnd}`);
    if (pace1) return pace1;
    await pace();
    const w = await windowGate(msg, a.window);
    if ('ok' in w) return w;
    const again = await controlGate(msg);
    if ('ok' in again) return again;
    await deps.helper.request({ op: 'minimize_window', window: a.window });
    afterAction(gate.sample);
    return ok(msg, `Окно «${w.w.title}» свёрнуто.`);
  }

  async function maximizeWindow(msg: ComputerCallMessage, a: { window: number }): Promise<ScreenOutcome> {
    const gate = await controlGate(msg, true);
    if ('ok' in gate) return gate;
    const w0 = await windowGate(msg, a.window);
    if ('ok' in w0) return w0;
    const pace1 = paceGate(msg, 'maximize_window', `${w0.w.hwnd}`);
    if (pace1) return pace1;
    await pace();
    const w = await windowGate(msg, a.window);
    if ('ok' in w) return w;
    const again = await controlGate(msg);
    if ('ok' in again) return again;
    await deps.helper.request({ op: 'maximize_window', window: a.window });
    afterAction(gate.sample);
    return ok(msg, `Окно «${w.w.title}» развёрнуто.`);
  }

  async function closeWindow(msg: ComputerCallMessage, a: { window: number }): Promise<ScreenOutcome> {
    const gate = await controlGate(msg, true);
    if ('ok' in gate) return gate;
    const w0 = await windowGate(msg, a.window);
    if ('ok' in w0) return w0;
    const pace1 = paceGate(msg, 'close_window', `${w0.w.hwnd}:${w0.w.title}`);
    if (pace1) return pace1;
    await pace();
    const w = await windowGate(msg, a.window);
    if ('ok' in w) return w;
    const again = await controlGate(msg);
    if ('ok' in again) return again;
    await deps.helper.request({ op: 'close_window', window: a.window });
    afterAction(gate.sample);
    return ok(msg, `Окну «${w.w.title}» послано мягкое закрытие (WM_CLOSE): если в нём есть несохранённые изменения, оно может спросить.`);
  }

  async function waitMs(msg: ComputerCallMessage, a: { ms: number }): Promise<ScreenOutcome> {
    if (deps.killed()) return deny(msg, STOP_TEXT, 'stop');
    const ms = Math.min(10_000, Math.max(100, Math.round(a.ms)));
    const endAt = Date.now() + ms;
    while (Date.now() < endAt) {
      if (deps.killed()) return deny(msg, STOP_TEXT, 'stop');
      await sleep(Math.min(250, Math.max(1, endAt - Date.now())));
    }
    return ok(msg, `Пауза ${ms} мс завершена.`);
  }

  async function uiInvoke(msg: ComputerCallMessage, a: { element: string }): Promise<ScreenOutcome> {
    const gate = await controlGate(msg, true);
    if ('ok' in gate) return gate;
    if (lastTreeWindow === undefined) return deny(msg, NO_TREE_TEXT, 'no_tree');
    const w0 = await windowGate(msg, lastTreeWindow);
    if ('ok' in w0) return w0;
    const pace1 = paceGate(msg, `ui_invoke:${a.element}`, `${w0.w.hwnd}`);
    if (pace1) return pace1;
    await pace();
    const w = await windowGate(msg, lastTreeWindow);
    if ('ok' in w) return w;
    const again = await controlGate(msg);
    if ('ok' in again) return again;
    const r = (await deps.helper.request({ op: 'ui_invoke', element: a.element })) as Record<string, unknown>;
    afterAction(gate.sample);
    return ok(msg, `Элемент ${a.element} вызван (${Object.keys(r).join(', ') || 'готово'}).`);
  }

  async function uiSetText(msg: ComputerCallMessage, a: { element: string; text: string }): Promise<ScreenOutcome> {
    const gate = await controlGate(msg, true);
    if ('ok' in gate) return gate;
    if (lastTreeWindow === undefined) return deny(msg, NO_TREE_TEXT, 'no_tree');
    const w0 = await windowGate(msg, lastTreeWindow);
    if ('ok' in w0) return w0;
    const pw = passwordRule(lastPasswordIds.has(a.element) ? { isPassword: true } : { isPassword: false }, deps.settings().noAsk);
    if (!pw.ok) return deny(msg, pw.text, 'password');
    const card = paymentRule(a.text, deps.settings().noAsk);
    if (!card.ok) return deny(msg, card.text, 'payment');
    const pace1 = paceGate(msg, `ui_set_text:${a.element}:${a.text.length}`, `${w0.w.hwnd}`);
    if (pace1) return pace1;
    await pace();
    const w = await windowGate(msg, lastTreeWindow);
    if ('ok' in w) return w;
    const again = await controlGate(msg);
    if ('ok' in again) return again;
    await deps.helper.request({ op: 'ui_set_text', element: a.element, text: a.text });
    afterAction(gate.sample);
    return ok(msg, `Текст элемента ${a.element} установлен (${a.text.length} симв.).`);
  }

  return {
    async call(msg: ComputerCallMessage, args: Record<string, unknown>, cloud: boolean): Promise<ScreenOutcome> {
      if (!isScreenTool(msg.tool)) return { ok: false, text: 'Это не инструмент экрана.' };
      if (deps.killed()) return { ok: false, text: 'Включена аварийная остановка: экран выключен.' };
      try {
        if (typeof args['window'] === 'string') {
          const named = await resolveWindowName(args['window']);
          if (typeof named === 'string') return { ok: false, text: named };
          args = { ...args, window: named };
        }
        switch (msg.tool) {
          case 'list_windows':
            return await listWindows(msg);
          case 'ui_tree':
            return await uiTree(msg, args as { window: number; depth?: number });
          case 'screen_ocr':
            return await ocr(msg, args);
          case 'screen_read':
            return await screenRead(msg, args);
          case 'screen_capture':
            return await capture(msg, args, cloud);
          case 'click_text':
            return await clickText(msg, args as { text: string; window?: number; action?: 'click' | 'double' | 'right' | 'hover' });
          case 'mouse_move':
            return await mouseMove(msg, args as { x: number; y: number });
          case 'mouse_click':
            return await mouseClick(msg, args as { x: number; y: number; button?: 'left' | 'right'; double?: boolean });
          case 'mouse_drag':
            return await mouseDrag(msg, args as { fromX: number; fromY: number; toX: number; toY: number });
          case 'mouse_scroll':
            return await mouseScroll(msg, args as { x: number; y: number; amount: number });
          case 'key_press':
            return await keyPress(msg, args as { key: string });
          case 'key_hold':
            return await keyHold(msg, args as { keys: string[]; ms: number });
          case 'hotkey':
            return await hotkey(msg, args as { keys: string[] });
          case 'type_text':
            return await typeText(msg, args as { text: string });
          case 'focus_window':
            return await focusWindow(msg, args as { window: number });
          case 'move_resize_window':
            return await moveResizeWindow(msg, args as { window: number; x: number; y: number; w: number; h: number });
          case 'minimize_window':
            return await minimizeWindow(msg, args as { window: number });
          case 'maximize_window':
            return await maximizeWindow(msg, args as { window: number });
          case 'close_window':
            return await closeWindow(msg, args as { window: number });
          case 'wait_ms':
            return await waitMs(msg, args as { ms: number });
          case 'ui_invoke':
            return await uiInvoke(msg, args as { element: string });
          case 'ui_set_text':
            return await uiSetText(msg, args as { element: string; text: string });
          default:
            return deny(msg, 'Неизвестный инструмент экрана.', 'unknown');
        }
      } catch (e) {
        const text = e instanceof Error ? e.message.slice(0, 300) : 'ошибка';
        journal(msg.tool, {}, 'error', { error: text.slice(0, 120) }, msg.runId);
        return { ok: false, text: `Действие не удалось: ${text}` };
      }
    },
    async stopAll(): Promise<void> {
      lastHash = undefined;
      lastTreeWindow = undefined;
      lastPasswordIds = new Set();
      await deps.helper.stopAll();
    },
    panel: () => ({ lastShot: lastShotAt, windows: seen, ocr: lastOcrNote, paused: controlGuard.paused() ? HUMAN_PAUSE_TEXT : '' }),
  };
}

export type ScreenService = ReturnType<typeof createScreenService>;
