import path from 'node:path';
import type { AppEntry, ComputerCallMessage, QuickTool } from '../../shared/computer.js';
import { desktopNames, launchSpec, resolveApp } from './apps.js';
import { findWindows, nameAliases } from './window-match.js';

export interface QuickOutcome {
  ok: boolean;
  text: string;
}

export interface QuickWindow {
  hwnd: number;
  title: string;
  process: string;
}

export interface QuickDeps {
  apps: () => readonly AppEntry[];
  /** Looks at the Start menu again (a program installed a minute ago). */
  rediscover: () => Promise<void>;
  /** Starts a program with its own window; returns its process number when known. */
  spawn: (command: string, args: readonly string[], label: string) => number | undefined;
  /** The system opens the address with the program registered for it (the owner's browser, Telegram). */
  openExternal: (target: string) => Promise<void>;
  /** Opens a file or a folder as a double click does. Returns '' or the reason it failed. */
  openPath: (target: string) => Promise<string>;
  /** False: the path is inside the folders of Magnus or the key store. */
  pathAllowed: (target: string) => boolean;
  windows: () => Promise<QuickWindow[]>;
  foreground: () => Promise<QuickWindow | undefined>;
  /** Keyboard and focus go through the gate of the screen tools (session, stop, windows, the owner's own hand). */
  input: (tool: 'key_press' | 'hotkey' | 'type_text' | 'focus_window', args: Record<string, unknown>, msg: ComputerCallMessage) => Promise<QuickOutcome>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  /** Saves a file from the web into the folder of downloads of the owner. */
  download: (url: string, name: string | undefined) => Promise<{ ok: boolean; file?: string; text: string }>;
  /** winget with fixed arguments (no shell). */
  winget: (args: readonly string[]) => Promise<{ code: number | null; output: string }>;
}

const TELEGRAM_PROCESS = /^(telegram|telegramdesktop|ayugram|aurogram|kotatogram|64gram|unigram)(\.exe)?$/i;
const PAUSED = /сами работаете|Управление на паузе/;
const PAUSE_RETRIES = 10;
const PAUSE_WAIT_MS = 1500;
const PAUSE_GIVE_UP = 'Вы всё время двигаете мышь или нажимаете клавиши, поэтому Магнус не вмешивается. Отпустите мышь на несколько секунд и повторите.';
const CALL_TITLE = /звон|call|видео/i;
const OFFICIAL_TELEGRAM = /^(telegram|telegramdesktop)(\.exe)?$/i;
const TELEGRAM_PLAIN_TITLE = /^(telegram|ayugram|aurogram|kotatogram|64gram|unigram)(\s*\(\d+\))?$/i;
const USERNAME = /^[A-Za-z][A-Za-z0-9_]{3,31}$/;
const SAVED = /^(избранное|избранные|сохран[её]нные|saved( messages)?|себе|мне|я)$/i;

const SEARCH_URL: Readonly<Record<string, (q: string) => string>> = {
  google: (q) => `https://www.google.com/search?q=${q}`,
  yandex: (q) => `https://yandex.ru/search/?text=${q}`,
  youtube: (q) => `https://www.youtube.com/results?search_query=${q}`,
  duckduckgo: (q) => `https://duckduckgo.com/?q=${q}`,
  bing: (q) => `https://www.bing.com/search?q=${q}`,
  maps: (q) => `https://yandex.ru/maps/?text=${q}`,
};

const MEDIA_KEY: Readonly<Record<string, string>> = {
  play_pause: 'mediaplay',
  next: 'medianext',
  previous: 'mediaprev',
  stop: 'mediastop',
  volume_up: 'volumeup',
  volume_down: 'volumedown',
  mute: 'volumemute',
};

/** An address a person typed: "youtube.com" becomes https://youtube.com; only web pages pass. */
export function normalizeUrl(raw: string): string | undefined {
  const t = raw.trim();
  if (t === '' || /[\s"<>`]/.test(t) || /[\u0000-\u001f]/.test(t)) return undefined;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(t) && !/^[a-z0-9.-]+:\d+/i.test(t) ? t : `https://${t}`;
  let u: URL;
  try {
    u = new URL(withScheme);
  } catch {
    return undefined;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined;
  if (u.username !== '' || u.password !== '') return undefined;
  if (!u.hostname.includes('.') && u.hostname !== 'localhost') return undefined;
  return u.toString();
}

export type TelegramTarget = { kind: 'username'; value: string } | { kind: 'phone'; value: string } | { kind: 'saved' } | { kind: 'name'; value: string };

/** What the owner called the chat: a @username or a t.me link, a phone number, "Избранное", or a name to find in the search of Telegram. */
export function parseTelegramTarget(raw: string): TelegramTarget {
  const t = raw.trim();
  const link = /^(?:https?:\/\/)?(?:t\.me|telegram\.me)\/([A-Za-z][A-Za-z0-9_]{3,31})\/?$/i.exec(t);
  if (link) return { kind: 'username', value: link[1]! };
  if (t.startsWith('@') && USERNAME.test(t.slice(1))) return { kind: 'username', value: t.slice(1) };
  const digits = t.replace(/[\s()-]/g, '');
  if (/^\+?\d{10,15}$/.test(digits)) return { kind: 'phone', value: digits.replace(/^\+/, '') };
  if (SAVED.test(t)) return { kind: 'saved' };
  return { kind: 'name', value: t.replace(/^@/, '') };
}

const words = (s: string): string[] => s.toLowerCase().replace(/ё/g, 'е').split(/[^a-zа-я0-9]+/i).filter((w) => w.length >= 3);

/** Does the title of the window of Telegram contradict the chat we wanted? Only a title that names a chat can say "no". */
export function titleContradicts(title: string, wanted: string): boolean {
  const t = title.trim();
  if (t === '' || TELEGRAM_PLAIN_TITLE.test(t)) return false;
  const shown = words(t.replace(/[–—-]\s*(telegram|ayugram|kotatogram|64gram|unigram).*$/i, ''));
  const want = words(wanted);
  if (shown.length === 0 || want.length === 0) return false;
  return !want.some((w) => shown.some((s) => s.startsWith(w.slice(0, Math.max(3, w.length - 2))) || w.startsWith(s.slice(0, Math.max(3, s.length - 2)))));
}

/**
 * The ready-made scripts: each tool is a fixed sequence written here, not improvised by a model. A model names what to open and
 * writes the text of a message; how to open and send is decided by this code. Knows nothing about Electron.
 */
export function createQuickActions(deps: QuickDeps) {
  const waitFor = async (pick: (list: QuickWindow[]) => QuickWindow | undefined, ms: number): Promise<QuickWindow | undefined> => {
    const until = deps.now() + ms;
    for (;;) {
      const hit = pick(await deps.windows().catch(() => []));
      if (hit) return hit;
      if (deps.now() >= until) return undefined;
      await deps.sleep(250);
    }
  };

  /** Input goes through the gate of the screen tools; while the owner works with the mouse or the keyboard it is held, so the step waits and is repeated. */
  async function input(tool: Parameters<QuickDeps['input']>[0], args: Record<string, unknown>, msg: ComputerCallMessage): Promise<QuickOutcome> {
    let r = await deps.input(tool, args, msg);
    for (let i = 0; i < PAUSE_RETRIES && !r.ok && PAUSED.test(r.text); i++) {
      await deps.sleep(PAUSE_WAIT_MS);
      r = await deps.input(tool, args, msg);
    }
    return !r.ok && PAUSED.test(r.text) ? { ok: false, text: PAUSE_GIVE_UP } : r;
  }

  async function startApp(name: string, args: readonly string[]): Promise<{ ok: true; label: string; pid: number | undefined } | { ok: false; text: string }> {
    let match = resolveApp(deps.apps(), name);
    if (!match.entry && !match.builtIn) {
      await deps.rediscover().catch(() => undefined);
      match = resolveApp(deps.apps(), name);
    }
    if (match.entry) {
      const spec = launchSpec(match.entry, args);
      return { ok: true, label: match.entry.name, pid: deps.spawn(spec.command, spec.args, match.entry.name) };
    }
    if (match.builtIn) return { ok: true, label: match.builtIn.name, pid: deps.spawn(match.builtIn.command, [...match.builtIn.args, ...args], match.builtIn.name) };
    const desk = desktopNames(deps.apps()).slice(0, 60);
    return {
      ok: false,
      text: `Программа «${name}» не найдена по этому названию.${match.near.length > 0 ? ` Похожие: ${match.near.join(', ')}.` : ''}${desk.length > 0 ? ` Ярлыки на рабочем столе владельца: ${desk.join(', ')}.` : ''} Если владелец назвал программу по-своему (сокращение, прозвище), выбери из этих названий подходящее и вызови open_app ещё раз с точным названием. Если подходящего нет, спроси владельца, как она называется.`,
    };
  }

  /** The program is already running: its window comes to the front instead of a second copy being started. */
  async function bringRunning(name: string, msg: ComputerCallMessage): Promise<QuickOutcome | undefined> {
    const list = await deps.windows().catch(() => []);
    const match = resolveApp(deps.apps(), name);
    const exe = match.entry ? path.win32.basename(match.entry.path).replace(/\.[^.]*$/, '') : undefined;
    const names = [name, ...nameAliases(name), match.entry?.name, exe, match.builtIn?.name].filter((n): n is string => n !== undefined && n !== '');
    const w = names.map((n) => findWindows(list, n)[0]).find((x) => x !== undefined);
    if (!w) return undefined;
    const r = await input('focus_window', { window: w.hwnd }, msg);
    if (!r.ok) return { ok: false, text: `Программа «${name}» уже запущена (окно «${w.title}»), но вывести окно вперёд не удалось: ${r.text}` };
    const hint = TELEGRAM_PROCESS.test(w.process) ? ' Чтобы написать в чат, вызови telegram_send (он сам найдёт чат).' : '';
    return { ok: true, text: `Уже запущено: «${w.title || w.process}». Окно выведено вперёд.${hint}` };
  }

  async function openApp(a: { name: string; args?: string[] | undefined }, msg: ComputerCallMessage): Promise<QuickOutcome> {
    if ((a.args ?? []).length === 0) {
      const front = await bringRunning(a.name, msg);
      if (front) return front;
    }
    const r = await startApp(a.name, a.args ?? []);
    if (!r.ok) {
      const open = (await deps.windows().catch(() => [])).slice(0, 25).map((w) => w.process).filter((p, i, all) => p !== '' && all.indexOf(p) === i);
      return open.length > 0 ? { ok: false, text: `${r.text} Сейчас открыты окна программ: ${open.join(', ')}.` } : r;
    }
    return { ok: true, text: `Запущено: ${r.label}.` };
  }

  async function openUrl(a: { url?: string | undefined; urls?: string[] | undefined; browser?: string | undefined }): Promise<QuickOutcome> {
    const raw = a.urls ?? [a.url ?? ''];
    const list: string[] = [];
    for (const r of raw) {
      const u = normalizeUrl(r);
      if (u === undefined) return { ok: false, text: `Адрес не принят: «${r.slice(0, 200)}». Нужен адрес страницы (http или https).` };
      list.push(u);
    }
    if (a.browser !== undefined) {
      const r = await startApp(a.browser, list);
      if (!r.ok) return r;
      return { ok: true, text: `Открыто в ${r.label}: ${list.join(', ')}.` };
    }
    for (const [i, u] of list.entries()) {
      if (i > 0) await deps.sleep(200);
      await deps.openExternal(u);
    }
    return { ok: true, text: list.length === 1 ? `Открыто в браузере: ${list[0]}.` : `Открыто вкладок: ${list.length} (${list.join(', ')}).` };
  }

  function webSearch(a: { query: string; engine?: string | undefined; browser?: string | undefined }): Promise<QuickOutcome> {
    const build = SEARCH_URL[a.engine ?? 'google'] ?? SEARCH_URL['google']!;
    return openUrl({ url: build(encodeURIComponent(a.query.trim())), browser: a.browser });
  }

  async function openPath(a: { path: string }): Promise<QuickOutcome> {
    const target = a.path.trim().replace(/^"|"$/g, '');
    if (!path.win32.isAbsolute(target)) return { ok: false, text: 'Нужен полный путь к файлу или папке, например C:\\Users\\имя\\Documents.' };
    if (!deps.pathAllowed(target)) return { ok: false, text: 'Отказ: это папка самого Магнуса или хранилище ключей.' };
    const failed = await deps.openPath(target);
    return failed === '' ? { ok: true, text: `Открыто: ${target}.` } : { ok: false, text: `Не удалось открыть «${target}»: ${failed.slice(0, 200)}` };
  }

  async function downloadFile(a: { url: string; name?: string | undefined; open?: boolean | undefined }): Promise<QuickOutcome> {
    const u = normalizeUrl(a.url);
    if (u === undefined) return { ok: false, text: `Адрес не принят: «${a.url.slice(0, 200)}». Нужна прямая ссылка на файл (http или https).` };
    const r = await deps.download(u, a.name);
    if (!r.ok || r.file === undefined) return { ok: false, text: r.text };
    if (a.open !== true) return { ok: true, text: r.text };
    const failed = await deps.openPath(r.file);
    return failed === '' ? { ok: true, text: `${r.text} Файл открыт.` } : { ok: false, text: `${r.text} Но открыть его не удалось: ${failed.slice(0, 200)}` };
  }

  async function installApp(a: { name: string }): Promise<QuickOutcome> {
    const name = a.name.trim();
    if (!/^[\p{L}\p{N} .+_-]{1,200}$/u.test(name) || name.startsWith('-')) return { ok: false, text: 'Название программы не принято: только буквы, цифры, пробел, точка, плюс, дефис.' };
    const byId = /^[A-Za-z0-9][A-Za-z0-9+-]*(\.[A-Za-z0-9+-]+)+$/.test(name);
    const common = ['--source', 'winget', '--scope', 'user', '--silent', '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity'];
    let r = await deps.winget(['install', ...(byId ? ['--id', name, '--exact'] : [name]), ...common]);
    // some packages have no per-user installer: the same once more without the scope (Windows may then show its own window)
    if (r.code !== 0 && /scope|область|0x8a150056|no applicable installer|подходящ/i.test(r.output)) r = await deps.winget(['install', ...(byId ? ['--id', name, '--exact'] : [name]), ...common.filter((x) => x !== '--scope' && x !== 'user')]);
    const tail = r.output.replace(/[▀-▟█▒░]+/g, '').replace(/\r/g, '\n').split('\n').map((l) => l.trim()).filter((l) => l.length > 2).slice(-25).join('\n').slice(0, 3000);
    if (r.code === 0) {
      await deps.rediscover().catch(() => undefined);
      return { ok: true, text: `Установлено: ${name}.\n${tail}` };
    }
    return { ok: false, text: `winget не установил «${name}» (код ${r.code ?? 'нет'}). Если в выводе несколько вариантов, повтори с точным Id.\n${tail}` };
  }

  /** The main window of the client, not its window of a call. */
  const telegramWindow = (list: QuickWindow[]): QuickWindow | undefined => {
    const mine = list.filter((w) => TELEGRAM_PROCESS.test(w.process));
    return mine.find((w) => !CALL_TITLE.test(w.title)) ?? mine[0];
  };
  /** A client of the Telegram family that is not the official one (Aurogram, AyuGram, ...) and is open: it is used as it is. */
  const otherClient = async (): Promise<QuickWindow | undefined> => {
    const w = telegramWindow(await deps.windows().catch(() => []));
    return w !== undefined && !OFFICIAL_TELEGRAM.test(w.process) ? w : undefined;
  };

  /** Telegram on the screen and in front. A second start of Telegram only shows the window that is already there. */
  async function telegramToFront(msg: ComputerCallMessage, link?: string): Promise<{ ok: true; w: QuickWindow } | { ok: false; text: string }> {
    const other = await otherClient();
    if (other === undefined) {
      if (link !== undefined) await deps.openExternal(link);
      else {
        const started = await startApp('telegram', []);
        if (!started.ok) await deps.openExternal('tg://');
      }
    }
    const w = await waitFor(telegramWindow, 20_000);
    if (!w) return { ok: false, text: 'Окно Telegram не появилось за 20 секунд. Проверь, что Telegram Desktop установлен и в нём выполнен вход.' };
    const front = async () => {
      const f = await deps.foreground().catch(() => undefined);
      return f !== undefined && TELEGRAM_PROCESS.test(f.process);
    };
    for (let i = 0; i < 12 && !(await front()); i++) {
      if (i % 4 === 1) {
        const f = await input('focus_window', { window: w.hwnd }, msg);
        if (!f.ok && f.text === PAUSE_GIVE_UP) return { ok: false, text: PAUSE_GIVE_UP };
      }
      await deps.sleep(250);
    }
    if (!(await front())) return { ok: false, text: 'Telegram открыт, но Windows не вывела его окно вперёд. Щёлкни по окну Telegram и повтори.' };
    if (other !== undefined) {
      await input('hotkey', { keys: ['Win', 'Up'] }, msg).catch(() => undefined);
      await deps.sleep(500);
    }
    return { ok: true, w };
  }

  const must = async (step: Promise<QuickOutcome>): Promise<void> => {
    const r = await step;
    if (!r.ok) throw new QuickStop(r.text);
  };

  /** The chat is found and opened; the cursor stands in the field of the message. */
  async function telegramOpenChat(a: { chat: string }, msg: ComputerCallMessage): Promise<QuickOutcome & { target?: TelegramTarget }> {
    const target = parseTelegramTarget(a.chat);
    try {
      const search = target.kind === 'username' ? `@${target.value}` : target.kind === 'phone' ? `+${target.value}` : undefined;
      if ((target.kind === 'username' || target.kind === 'phone') && (await otherClient()) === undefined) {
        const link = target.kind === 'username' ? `tg://resolve?domain=${target.value}` : `tg://resolve?phone=${target.value}`;
        const front = await telegramToFront(msg, link);
        if (!front.ok) return front;
        await deps.sleep(900);
        return { ok: true, text: `Открыт чат ${target.kind === 'username' ? `@${target.value}` : `+${target.value}`} в Telegram.`, target };
      }
      const front = await telegramToFront(msg);
      if (!front.ok) return front;
      await deps.sleep(300);
      await must(input('key_press', { key: 'Esc' }, msg));
      await deps.sleep(150);
      if (target.kind === 'saved') {
        await must(input('hotkey', { keys: ['Ctrl', '0'] }, msg));
        await deps.sleep(600);
        return { ok: true, text: 'Открыто «Избранное» в Telegram.', target };
      }
      await must(input('key_press', { key: 'Esc' }, msg));
      await deps.sleep(200);
      await must(input('type_text', { text: search ?? (target.kind === 'name' ? target.value : '') }, msg));
      await deps.sleep(1400);
      await must(input('key_press', { key: 'Enter' }, msg));
      await deps.sleep(700);
      const now = await deps.foreground().catch(() => undefined);
      if (now === undefined || !TELEGRAM_PROCESS.test(now.process)) return { ok: false, text: 'Во время поиска чата окно Telegram ушло с переднего плана. Ничего не отправлено.' };
      if (titleContradicts(now.title, target.value)) return { ok: false, text: `Открылся чат «${now.title}», он не похож на «${target.value}». Уточни имя так, как оно записано в Telegram, или дай @username.` };
      return { ok: true, text: `Открыт чат по поиску «${target.value}» в Telegram${TELEGRAM_PLAIN_TITLE.test(now.title.trim()) ? ' (первый результат поиска; название чата окно не показывает)' : `: «${now.title}»`}.`, target };
    } catch (e) {
      if (e instanceof QuickStop) return { ok: false, text: e.message };
      throw e;
    }
  }

  async function telegramSend(a: { chat: string; text: string }, msg: ComputerCallMessage): Promise<QuickOutcome> {
    const opened = await telegramOpenChat({ chat: a.chat }, msg);
    if (!opened.ok) return { ok: false, text: `${opened.text} Сообщение не отправлено.` };
    try {
      const lines = a.text.replace(/\r\n?/g, '\n').split('\n');
      for (const [i, line] of lines.entries()) {
        if (i > 0) await must(input('hotkey', { keys: ['Shift', 'Enter'] }, msg));
        if (line !== '') await must(input('type_text', { text: line }, msg));
      }
      await deps.sleep(250);
      const now = await deps.foreground().catch(() => undefined);
      if (now === undefined || !TELEGRAM_PROCESS.test(now.process)) return { ok: false, text: 'Перед отправкой окно Telegram ушло с переднего плана: текст набран, но Enter не нажат. Проверь окно.' };
      await must(input('key_press', { key: 'Enter' }, msg));
      return { ok: true, text: `${opened.text} Сообщение отправлено (${a.text.length} симв.).` };
    } catch (e) {
      if (e instanceof QuickStop) return { ok: false, text: `${opened.text} Но отправка прервана: ${e.message}` };
      throw e;
    }
  }

  async function mediaControl(a: { action: string; times?: number | undefined }, msg: ComputerCallMessage): Promise<QuickOutcome> {
    const key = MEDIA_KEY[a.action];
    if (key === undefined) return { ok: false, text: 'Неизвестное действие.' };
    const times = a.action.startsWith('volume') ? (a.times ?? 5) : 1;
    for (let i = 0; i < times; i++) {
      const r = await input('key_press', { key }, msg);
      if (!r.ok) return r;
    }
    return { ok: true, text: `Готово: ${a.action}${times > 1 ? ` ×${times}` : ''}.` };
  }

  return {
    async call(tool: QuickTool, args: Record<string, unknown>, msg: ComputerCallMessage): Promise<QuickOutcome> {
      switch (tool) {
        case 'open_app':
          return openApp(args as never, msg);
        case 'open_url':
          return openUrl(args as never);
        case 'web_search':
          return webSearch(args as never);
        case 'open_path':
          return openPath(args as never);
        case 'download_file':
          return downloadFile(args as never);
        case 'install_app':
          return installApp(args as never);
        case 'telegram_open': {
          const r = await telegramOpenChat(args as never, msg);
          return { ok: r.ok, text: r.text };
        }
        case 'telegram_send':
          return telegramSend(args as never, msg);
        case 'media_control':
          return mediaControl(args as never, msg);
        case 'ask_owner': {
          const questions = (args as { questions: string[] }).questions;
          const list = questions.map((q, i) => `${i + 1}. ${q}`).join('\n');
          return { ok: true, text: `Чтобы сделать это, мне нужно уточнить (ответьте одним сообщением):\n${list}\nЧтобы я запомнил ответ насовсем, напишите «запомни: …».` };
        }
      }
    },
  };
}

class QuickStop extends Error {}

export type QuickActions = ReturnType<typeof createQuickActions>;
