import { createHash } from 'node:crypto';
import { redact } from '../../../core/redact.js';
import { hashToolArgs } from '../../../security/approval-hash.js';
import { checkMemoryText } from '../../../security/memory-filter.js';
import { looksLikeKey } from '../../../security/secret-filter.js';
import { assertPublicConnection, assertPublicUrl, hostOf, WebDeniedError, type Resolver } from '../../../security/web-guard.js';
import type { ActionEntry } from '../../../security/action-log.js';
import type { ApprovalPreview } from '../../shared/approval.js';
import { browserArgsSchemas, isBrowserInputTool, isBrowserTool, type BrowserCallMessage, type BrowserPanel, type BrowserStep, type BrowserTool } from '../../shared/browser.js';
import { decideToolUse, wrapUntrusted } from '../../shared/data-label.js';
import { showVisibly } from '../approval-preview.js';
import { checkClick, checkType, elementLabel, formatLinks, formatRead, shortUrl, type RawElement, type RawSnapshot } from './page-text.js';

export const SEARCH_URL = 'https://html.duckduckgo.com/html/';
export const NAV_TIMEOUT_MS = 30_000;
export const SCRIPT_TIMEOUT_MS = 10_000;
export const IDLE_CLOSE_MS = 10 * 60_000;
export const MAX_PAGE_BYTES = 6 * 1024 * 1024;
const MAX_STEPS = 50;

/** What the page layer reports to the service. The service decides; the driver only enforces. */
export interface DriverHooks {
  /** Asked for every request of the page, again for every redirect. Returns a refusal text, or undefined to let it go. */
  checkRequest(url: string, kind: 'main' | 'sub'): Promise<string | undefined>;
  /** The address a connection really used (rebinding between the lookup and the connection). Returns a refusal text or undefined. */
  checkConnection(ip: string | undefined, url: string): string | undefined;
  /** A request was refused: host name and reason, for the history. */
  onBlocked(host: string, reason: string): void;
}

export interface DriverOptions {
  maxPageBytes: number;
  navTimeoutMs: number;
  /** The owner's sign-ins are used: the page runs in the shared session of the profile instead of a new empty one. */
  persistent?: boolean;
}

/** The sign-ins of the owner (level 3 and the switch): asked at the start and at the end of a page. Missing = never used. */
export interface ProfileUse {
  use(): boolean;
  begin(): Promise<void>;
  end(): Promise<void>;
}

/** The page layer (Electron in the app, a made-up one in tests). One page at a time. */
export interface BrowserDriver {
  navigate(url: string): Promise<{ url: string; title: string }>;
  snapshot(): Promise<RawSnapshot>;
  screenshot(): Promise<{ png: Uint8Array; width: number; height: number } | undefined>;
  scroll(direction: 'up' | 'down' | 'top' | 'bottom'): Promise<void>;
  back(): Promise<{ url: string; title: string } | undefined>;
  click(n: number): Promise<{ ok: boolean; url: string; title: string }>;
  type(n: number, text: string): Promise<{ ok: boolean }>;
  currentUrl(): string;
  /** Closes the page and wipes everything the session held (cookies, cache, storage). */
  destroy(): Promise<void>;
}

export type DriverFactory = (hooks: DriverHooks, options: DriverOptions) => Promise<BrowserDriver>;

export interface BrowserDeps {
  driverFactory: DriverFactory;
  /** The sign-ins of the owner. The page uses them only while `use()` is true. */
  profile?: ProfileUse;
  resolver: Resolver;
  actionLog: { append(entry: ActionEntry): void };
  isStopped: () => boolean;
  isPrivate: () => Promise<boolean>;
  allowInPrivate: () => boolean;
  accessLevel: () => 1 | 2 | 3;
  /** Magnus runs as administrator and the owner did not allow the browser there: the reason in words ('' = may). */
  elevatedBlock?: () => string;
  permissions: () => { read: boolean; write: boolean };
  limits: () => { pages: number; pageChars: number };
  /** The one-time click of the owner for (run, call, hash of the real arguments). */
  consumeApproval: (runId: string, callId: string, hash: string) => boolean;
  secrets?: () => readonly (string | undefined)[];
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => { cancel(): void };
  onChange?: (panel: BrowserPanel) => void;
  /** Tests only: replaces the address check. The application never passes it (a test keeps main/index.ts free of it). */
  urlCheck?: (raw: string) => Promise<URL>;
  /** Tests only: replaces the check of the address a connection used. */
  connectionCheck?: (ip: string | undefined) => void;
}

export interface BrowserOutcome {
  ok: boolean;
  text: string;
  /** Base64 PNG, only when the run can use pictures. */
  image?: string;
}

const realTimer = (fn: () => void, ms: number) => {
  const t = setTimeout(fn, ms);
  t.unref?.();
  return { cancel: () => clearTimeout(t) };
};

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: время вышло`)), ms);
    timer.unref?.();
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

const digest = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex').slice(0, 12);

export function createBrowserService(deps: BrowserDeps) {
  const now = deps.now ?? (() => Date.now());
  const setTimer = deps.setTimer ?? realTimer;
  const secrets = () => deps.secrets?.() ?? [];
  let driver: BrowserDriver | undefined;
  let starting: Promise<BrowserDriver> | undefined;
  let snapshot: RawSnapshot | undefined;
  let shotPng: Uint8Array | undefined;
  let shotVersion = 0;
  let host: string | null = null;
  let url: string | null = null;
  let title: string | null = null;
  let steps: BrowserStep[] = [];
  let runId: string | undefined;
  let pagesUsed = 0;
  let idle: { cancel(): void } | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  let blockedHere: string | undefined;

  const panelBlock = async (): Promise<string> => {
    if (deps.isStopped()) return 'Включена аварийная остановка: браузер закрыт, пока вы не нажмёте «Продолжить».';
    if ((await deps.isPrivate()) && !deps.allowInPrivate()) return 'Включён режим «Приватно»: браузер выключен, чтобы ваши запросы не уходили в интернет. Разрешить его в этом режиме можно ниже, на этой вкладке.';
    if (deps.accessLevel() < 2) return 'Браузер доступен с уровня доступа 2. Повысить уровень можно в окне «Доступ к файлам».';
    return deps.elevatedBlock?.() ?? '';
  };

  let lastBlock = '';
  function panel(): BrowserPanel {
    return { active: driver !== undefined, host, url, title, shot: shotPng ? shotVersion : 0, steps: [...steps], blockedNow: lastBlock, allowInPrivate: deps.allowInPrivate(), pagesUsed, pagesLimit: deps.limits().pages };
  }
  const changed = () => {
    void panelBlock().then((b) => {
      lastBlock = b;
      deps.onChange?.(panel());
    });
  };

  const journal = (entry: ActionEntry) => {
    try {
      deps.actionLog.append(entry);
    } catch {
      // the journal must not block the browser; the failure is the journal's own concern
    }
  };

  const step = (tool: string, h: string, decision: BrowserStep['decision'], note?: string) => {
    steps.push({ at: now(), tool, host: h, decision, ...(note ? { note } : {}) });
    if (steps.length > MAX_STEPS) steps = steps.slice(-MAX_STEPS);
  };

  function deny(m: BrowserCallMessage, h: string, decision: 'denied' | 'error' | 'killed', why: string, userText: string): BrowserOutcome {
    journal({ tool: `browser:${m.tool.slice(8)}`, args: { host: h }, decision, result: { reason: why }, taskId: m.runId });
    step(m.tool, h, decision === 'error' ? 'error' : 'denied', why);
    changed();
    return { ok: false, text: userText };
  }

  const hooks: DriverHooks = {
    async checkRequest(raw, kind) {
      try {
        if (kind === 'main') {
          await (deps.urlCheck ?? ((u: string) => assertPublicUrl(u, deps.resolver)))(raw);
        } else {
          const u = new URL(raw);
          if (u.protocol === 'data:' || u.protocol === 'blob:') return undefined;
          const wsSwap = u.protocol === 'wss:' ? raw.replace(/^wss:/, 'https:') : u.protocol === 'ws:' ? raw.replace(/^ws:/, 'http:') : raw;
          await (deps.urlCheck ?? ((x: string) => assertPublicUrl(x, deps.resolver)))(wsSwap);
        }
        return undefined;
      } catch (e) {
        const reason = e instanceof WebDeniedError ? e.reason : 'invalid';
        hooks.onBlocked(hostOf(raw), reason);
        return e instanceof WebDeniedError ? e.message : 'Адрес не принят.';
      }
    },
    checkConnection(ip, address) {
      try {
        (deps.connectionCheck ?? assertPublicConnection)(ip);
        return undefined;
      } catch (e) {
        hooks.onBlocked(hostOf(address), 'connection');
        return e instanceof WebDeniedError ? e.message : 'Соединение отклонено.';
      }
    },
    onBlocked(h, reason) {
      blockedHere = reason;
      journal({ tool: 'browser:request', args: { host: h }, decision: 'denied', result: { reason } });
    },
  };

  let usedProfile = false;

  async function ensure(): Promise<BrowserDriver> {
    if (driver) return driver;
    const persistent = deps.profile?.use() === true;
    starting ??= (persistent ? deps.profile!.begin() : Promise.resolve()).then(() => deps.driverFactory(hooks, { maxPageBytes: MAX_PAGE_BYTES, navTimeoutMs: NAV_TIMEOUT_MS, ...(persistent ? { persistent: true } : {}) })).then(
      (d) => {
        driver = d;
        usedProfile = persistent;
        starting = undefined;
        changed();
        return d;
      },
      (e) => {
        starting = undefined;
        throw e;
      },
    );
    return starting;
  }

  function touch(): void {
    idle?.cancel();
    idle = setTimer(() => void stop('idle'), IDLE_CLOSE_MS);
  }

  async function stop(reason: string): Promise<void> {
    const saveProfile = usedProfile;
    usedProfile = false;
    idle?.cancel();
    idle = undefined;
    const d = driver;
    const pending = starting;
    driver = undefined;
    starting = undefined;
    snapshot = undefined;
    shotPng = undefined;
    host = null;
    url = null;
    title = null;
    if (d || pending) {
      journal({ tool: 'browser:stop', args: { reason }, decision: 'auto', result: 'closed' });
      step('stop', '', 'auto', reason);
    }
    try {
      if (d) await d.destroy();
      else if (pending) await pending.then((x) => x.destroy()).catch(() => undefined);
    } catch {
      // the page is gone either way
    }
    if (saveProfile) await deps.profile?.end().catch(() => undefined); // what the page got is kept encrypted
    changed();
  }

  const noteLocation = (u: string, t: string) => {
    url = shortUrl(u) || null;
    host = hostOf(u) || null;
    title = t.slice(0, 200) || null;
  };

  async function takeShot(d: BrowserDriver): Promise<{ png: Uint8Array } | undefined> {
    try {
      const s = await withTimeout(d.screenshot(), SCRIPT_TIMEOUT_MS, 'снимок');
      if (s) {
        shotPng = s.png;
        shotVersion++;
      }
      return s;
    } catch {
      return undefined;
    }
  }

  const summary = (t: string, u: string, parts: number): string => `Страница: ${t.slice(0, 200) || '(без заголовка)'}\nАдрес: ${shortUrl(u)}\nТекст разбит на части: ${parts}. Чтобы прочитать, вызовите browser_read.`;

  async function loadPage(m: BrowserCallMessage, target: string, h: string, t0: number): Promise<BrowserOutcome> {
    if (pagesUsed >= deps.limits().pages) {
      return deny(m, h, 'denied', 'pages limit', `Лимит страниц за один запрос исчерпан (${deps.limits().pages}). Ответьте по уже прочитанному и честно скажите, чего не хватило. Лимит меняется в Настройки → Модели → Лимиты запуска.`);
    }
    pagesUsed++;
    blockedHere = undefined;
    const d = await ensure();
    let nav: { url: string; title: string };
    try {
      nav = await withTimeout(d.navigate(target), NAV_TIMEOUT_MS + 5_000, 'загрузка');
    } catch (e) {
      const why = blockedHere ? 'blocked' : 'failed';
      return deny(m, h, blockedHere ? 'denied' : 'error', why, blockedHere ? 'Страницу открыть нельзя: запрос к ней или к её части отклонён защитой браузера (внутренний адрес или недопустимый переход).' : `Страницу не удалось открыть: ${e instanceof Error ? e.message.slice(0, 120) : 'ошибка'}.`);
    }
    noteLocation(nav.url, nav.title);
    host = hostOf(nav.url) || h;
    snapshot = undefined;
    let snap: RawSnapshot | undefined;
    try {
      snap = await withTimeout(d.snapshot(), SCRIPT_TIMEOUT_MS, 'чтение страницы');
      snapshot = snap;
    } catch {
      // the page loaded but could not be read: the summary says so
    }
    void takeShot(d).then(() => changed());
    journal({ tool: `browser:${m.tool.slice(8)}`, args: { host: host ?? h, class: 'read', ms: now() - t0 }, decision: 'auto', result: { page: pagesUsed } });
    step(m.tool, host ?? h, 'auto');
    changed();
    const parts = snap ? formatRead(snap, 1, deps.limits().pageChars).pages : 0;
    return { ok: true, text: wrapUntrusted(m.tool, redact(snap ? summary(nav.title, nav.url, parts) : `Страница: ${nav.title.slice(0, 200)}\nАдрес: ${shortUrl(nav.url)}\nПрочитать её не удалось.`, secrets())) };
  }

  function currentElements(): RawElement[] {
    return snapshot?.elements ?? [];
  }

  async function run(m: BrowserCallMessage): Promise<BrowserOutcome> {
    const t0 = now();
    const tool = m.tool as BrowserTool;
    const parsed = browserArgsSchemas[tool].safeParse(m.args);
    if (!parsed.success) return deny(m, '', 'denied', 'bad arguments', 'Аргументы инструмента неверны.');
    const args = parsed.data as Record<string, unknown>;
    const block = await panelBlock();
    if (block !== '') {
      if (deps.isStopped()) {
        return deny(m, '', 'killed', 'stopped', 'Аварийная остановка включена: браузер недоступен.');
      }
      return deny(m, '', 'denied', block.startsWith('Включён') ? 'private mode' : 'level 1', block);
    }
    const perm = deps.permissions();
    if (isBrowserInputTool(tool) ? !perm.write : !perm.read) return deny(m, host ?? '', 'denied', 'permission off', `Нужное право (${isBrowserInputTool(tool) ? 'Запись' : 'Чтение'}) выключено.`);
    const data = decideToolUse(tool, { hasPrivate: m.holdsPrivate, hasWeb: true }, { localOnly: m.localOnly });
    if (!data.ok) return deny(m, host ?? '', 'denied', 'private data in the run', data.reason);

    if (m.runId !== runId) {
      runId = m.runId;
      pagesUsed = 0;
    }
    touch();

    if (isBrowserInputTool(tool)) {
      const hash = hashToolArgs(tool, args);
      if (!m.toolCallId || !deps.consumeApproval(m.runId, m.toolCallId, hash)) return deny(m, host ?? '', 'denied', 'no approval', 'Нет одобрения владельца для этого действия. Ничего не выполнено.');
    }

    if (tool === 'browser_open' || tool === 'browser_search') {
      let target: string;
      if (tool === 'browser_open') {
        try {
          target = (await (deps.urlCheck ?? ((u: string) => assertPublicUrl(u, deps.resolver)))(String(args['url']))).href;
        } catch (e) {
          const why = e instanceof WebDeniedError ? e.reason : 'invalid';
          return deny(m, hostOf(String(args['url'])), 'denied', why, e instanceof WebDeniedError ? e.message : 'Адрес не принят.');
        }
        // F14: the address can carry data out (path, query, fragment): a key-like text, a known secret or a long encoded blob in it is refused
        const carried = carriedByUrl(target);
        if (looksLikeKey(carried) || secrets().some((s) => typeof s === 'string' && s.length >= 6 && carried.includes(s)) || /[A-Za-z0-9+/_=-]{80,}/.test(carried)) return deny(m, hostOf(target), 'denied', 'secret in address', 'Адрес похож на ключ, пароль или закодированные данные: такое в интернет не отправляется.');
      } else {
        const query = String(args['query']).trim();
        const safe = checkMemoryText(query, secrets());
        if (!safe.ok && (safe.reason === 'secret_like' || safe.reason === 'known_secret' || safe.reason === 'control_chars')) return deny(m, 'duckduckgo.com', 'denied', 'secret in query', 'Поисковый запрос похож на пароль или ключ: такое в интернет не отправляется.');
        target = `${SEARCH_URL}?q=${encodeURIComponent(query)}&kl=ru-ru`;
      }
      return loadPage(m, target, hostOf(target), t0);
    }

    const d = driver;
    if (!d) return deny(m, '', 'denied', 'no page', 'Страница не открыта. Сначала вызовите browser_open или browser_search.');

    if (tool === 'browser_read' || tool === 'browser_links') {
      try {
        snapshot = await withTimeout(d.snapshot(), SCRIPT_TIMEOUT_MS, 'чтение страницы');
      } catch {
        return deny(m, host ?? '', 'error', 'read failed', 'Страницу не удалось прочитать.');
      }
      const page = Number(args['page']);
      const out = tool === 'browser_read' ? formatRead(snapshot, page, deps.limits().pageChars) : formatLinks(snapshot, page, deps.limits().pageChars);
      journal({ tool: `browser:${tool.slice(8)}`, args: { host: host ?? '', class: 'read', ms: now() - t0, part: out.page }, decision: 'auto', result: { chars: out.text.length } });
      step(tool, host ?? '', 'auto');
      changed();
      return { ok: true, text: wrapUntrusted(tool, redact(out.text, secrets())) };
    }

    if (tool === 'browser_screenshot') {
      const s = await takeShot(d);
      if (!s) return deny(m, host ?? '', 'error', 'screenshot failed', 'Снимок сделать не удалось.');
      journal({ tool: 'browser:screenshot', args: { host: host ?? '', class: 'read', ms: now() - t0 }, decision: 'auto', result: { bytes: s.png.length } });
      step(tool, host ?? '', 'auto');
      changed();
      const text = `Снимок страницы «${(title ?? '').slice(0, 100)}» сделан и показан владельцу на вкладке «Браузер».${m.vision ? '' : ' Эта модель картинки не получает: опирайтесь на текст страницы.'}`;
      return { ok: true, text: wrapUntrusted(tool, text), ...(m.vision && s.png.length <= 3_000_000 ? { image: Buffer.from(s.png).toString('base64') } : {}) };
    }

    if (tool === 'browser_scroll') {
      await withTimeout(d.scroll(args['direction'] as 'up' | 'down' | 'top' | 'bottom'), SCRIPT_TIMEOUT_MS, 'прокрутка').catch(() => undefined);
      void takeShot(d).then(() => changed());
      journal({ tool: 'browser:scroll', args: { host: host ?? '', class: 'read' }, decision: 'auto', result: 'scrolled' });
      step(tool, host ?? '', 'auto');
      changed();
      return { ok: true, text: 'Страница прокручена. Текст страницы читается целиком через browser_read, прокрутка нужна только для снимка.' };
    }

    if (tool === 'browser_back') {
      let nav: { url: string; title: string } | undefined;
      try {
        nav = await withTimeout(d.back(), NAV_TIMEOUT_MS, 'возврат');
      } catch {
        nav = undefined;
      }
      if (!nav) return deny(m, host ?? '', 'denied', 'no history', 'Назад вернуться нельзя: это первая страница.');
      noteLocation(nav.url, nav.title);
      snapshot = undefined;
      journal({ tool: 'browser:back', args: { host: host ?? '', class: 'read', ms: now() - t0 }, decision: 'auto', result: 'back' });
      step(tool, host ?? '', 'auto');
      void takeShot(d).then(() => changed());
      changed();
      return { ok: true, text: wrapUntrusted(tool, redact(`Страница: ${nav.title.slice(0, 200)}\nАдрес: ${shortUrl(nav.url)}\nЧтобы прочитать, вызовите browser_read.`, secrets())) };
    }

    if (tool === 'browser_click') {
      const n = Number(args['n']);
      const el = currentElements()[n - 1];
      const verdict = checkClick(el, d.currentUrl());
      if (!verdict.ok) return deny(m, host ?? '', 'denied', 'input rule', verdict.reason);
      if (pagesUsed >= deps.limits().pages && el?.tag === 'a') return deny(m, host ?? '', 'denied', 'pages limit', `Лимит страниц за один запрос исчерпан (${deps.limits().pages}).`);
      blockedHere = undefined;
      const before = d.currentUrl();
      let res: { ok: boolean; url: string; title: string };
      try {
        res = await withTimeout(d.click(n), NAV_TIMEOUT_MS, 'нажатие');
      } catch {
        return deny(m, host ?? '', 'error', 'click failed', blockedHere ? 'Переход отклонён защитой браузера.' : 'Нажать не удалось.');
      }
      if (!res.ok) return deny(m, host ?? '', 'error', 'element gone', 'Страница изменилась: элемента больше нет. Прочитайте страницу заново.');
      if (res.url !== before) pagesUsed++;
      noteLocation(res.url, res.title);
      snapshot = undefined;
      journal({ tool: 'browser:click', args: { host: host ?? '', class: 'input', ms: now() - t0, n }, decision: 'approved', result: { navigated: res.url !== before } });
      step(tool, host ?? '', 'approved');
      void takeShot(d).then(() => changed());
      changed();
      return { ok: true, text: wrapUntrusted(tool, redact(`Нажато: [${n}] ${elementLabel(el!)}\nСтраница: ${res.title.slice(0, 200)}\nАдрес: ${shortUrl(res.url)}\nНомера элементов устарели: прочитайте страницу заново (browser_read).`, secrets())) };
    }

    const n = Number(args['n']);
    const text = String(args['text']);
    const el = currentElements()[n - 1];
    const verdict = checkType(el, text, d.currentUrl(), secrets());
    if (!verdict.ok) return deny(m, host ?? '', 'denied', 'input rule', verdict.reason);
    let res: { ok: boolean };
    try {
      res = await withTimeout(d.type(n, text), SCRIPT_TIMEOUT_MS, 'ввод');
    } catch {
      return deny(m, host ?? '', 'error', 'type failed', 'Ввести текст не удалось.');
    }
    if (!res.ok) return deny(m, host ?? '', 'error', 'element gone', 'Страница изменилась: поля больше нет. Прочитайте страницу заново.');
    journal({ tool: 'browser:type', args: { host: host ?? '', class: 'input', ms: now() - t0, n, chars: text.length, sha: digest(text) }, decision: 'approved', result: 'typed' });
    step(tool, host ?? '', 'approved');
    changed();
    return { ok: true, text: `Введено ${text.length} знаков в поле [${n}] ${elementLabel(el!)}. Отправлять форму можно только отдельным нажатием, которое тоже требует одобрения.` };
  }

  async function call(m: BrowserCallMessage): Promise<BrowserOutcome> {
    if (!isBrowserTool(m.tool)) return { ok: false, text: 'Такого инструмента нет.' };
    const job = queue.then(
      () => run(m),
      () => run(m),
    );
    queue = job.catch(() => undefined);
    try {
      return await job;
    } catch (e) {
      return deny(m, host ?? '', 'error', 'exception', `Ошибка браузера: ${e instanceof Error ? e.message.slice(0, 120) : 'неизвестная'}.`);
    }
  }

  /** What the approval window shows for a click or a typed text: the site, the element and, for a text, the whole text. Built from the real arguments. */
  function preview(tool: string, args: unknown): ApprovalPreview {
    const a = args !== null && typeof args === 'object' && !Array.isArray(args) ? (args as Record<string, unknown>) : {};
    const n = typeof a['n'] === 'number' ? (a['n'] as number) : 0;
    const el = currentElements()[n - 1];
    const where = `Сайт: ${host ?? '(страница не открыта)'}\nАдрес: ${url ?? ''}`;
    if (tool === 'browser_click') {
      const verdict = checkClick(el, driver?.currentUrl() ?? '');
      const target = el ? `[${n}] ${elementLabel(el)} (${el.tag === 'a' ? 'ссылка' : el.tag === 'button' ? 'кнопка' : 'поле'})${el.tag === 'a' && el.href ? `\nКуда ведёт: ${shortUrl(el.href) || hostOf(el.href)}` : ''}` : `[${n}] (такого элемента нет)`;
      return { title: 'Браузер: нажать на элемент', tool, rawArgs: showVisibly(`${where}\nЭлемент: ${target}${verdict.ok ? '' : `\n\nНельзя: ${verdict.reason}`}`), allowable: verdict.ok };
    }
    const text = typeof a['text'] === 'string' ? (a['text'] as string) : '';
    const verdict = checkType(el, text, driver?.currentUrl() ?? '', secrets());
    return {
      title: 'Браузер: ввести текст в поле',
      tool,
      rawArgs: showVisibly(`${where}\nПоле: ${el ? `[${n}] ${elementLabel(el)}` : `[${n}] (такого поля нет)`}\nТекст (${text.length} знаков):\n${text}${verdict.ok ? '' : `\n\nНельзя: ${verdict.reason}`}`),
      allowable: verdict.ok,
    };
  }

  return {
    call,
    stop,
    preview,
    panel,
    /** The panel with the reason for a block worked out right now (for the window's own request). */
    async state(): Promise<BrowserPanel> {
      lastBlock = await panelBlock();
      return panel();
    },
    refresh: changed,
    shot: (): Uint8Array | undefined => shotPng,
    active: (): boolean => driver !== undefined,
    /** A new request begins: the budget of pages starts again. */
    newRun(id: string): void {
      runId = id;
      pagesUsed = 0;
    },
  };
}

export type BrowserService = ReturnType<typeof createBrowserService>;

/** What an address carries besides the host: the path, the query string and the fragment, decoded as far as it goes. */
function carriedByUrl(href: string): string {
  try {
    const u = new URL(href);
    const raw = `${u.pathname}${u.search}${u.hash}`;
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  } catch {
    return '';
  }
}
