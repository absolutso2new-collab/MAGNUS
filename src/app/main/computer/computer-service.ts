import { createHash } from 'node:crypto';
import path from 'node:path';
import { redact } from '../../../core/redact.js';
import type { ActionEntry } from '../../../security/action-log.js';
import { checkCommand, type GuardResult } from '../../../security/command-guard.js';
import { classifyDanger } from '../../../security/danger-check.js';
import { filterSecrets } from '../../../security/secret-filter.js';
import { assertHardBoundary, type ZoneConfig } from '../../../security/zones.js';
import { wrapUntrusted } from '../../shared/data-label.js';
import { adminDeniedText, computerArgsSchemas, DANGER_LABEL, isQuickTool, type AdminDenied, type AppEntry, type AutomatSettings, type AutomatStep, type ComputerCallMessage, type ComputerTool, type QuickTool } from '../../shared/computer.js';
import type { createAdminLimiter } from './admin-limiter.js';
import { ADMIN_MAX_BYTES, type ElevatedResult } from './admin-run.js';
import { findApp, launchSpec } from './apps.js';
import type { OwnerAnswer } from './owner-ask.js';
import type { ProcessHost } from './process-host.js';
import type { Shell } from './shell-session.js';

export interface ComputerOutcome {
  ok: boolean;
  text: string;
  image?: string;
}

export interface ComputerDeps {
  host: ProcessHost;
  shell: Shell;
  zones: () => ZoneConfig;
  /** The environment of what the agent starts: without the keys of Magnus. */
  env: () => Record<string, string>;
  actionLog: { append(e: ActionEntry): void };
  isStopped: () => boolean;
  access: () => { level: number; cloudFiles?: boolean };
  writeOn: () => boolean;
  readOn: () => boolean;
  automat: { active(): boolean; spend(what: 'step' | 'claude' | 'capture'): boolean; settings(): AutomatSettings; note(step: AutomatStep): void };
  askOwner: (req: { runId: string; private: boolean; tool: string; args: Record<string, unknown>; timeoutMs?: number }) => Promise<OwnerAnswer>;
  secrets: () => readonly (string | undefined)[];
  secretNames: () => readonly string[];
  isElevated: () => boolean;
  admin: {
    run(o: { command: string; timeoutSec?: number | undefined; cwd?: string | undefined }): Promise<ElevatedResult>;
    restart(why: string): Promise<{ ok: true } | { ok: false; denied: AdminDenied }>;
    limiter: ReturnType<typeof createAdminLimiter>;
  };
  claude: { run(o: { task: string; cwd: string; timeoutSec?: number | undefined; maxTurns?: number | undefined }): Promise<{ ok: boolean; text: string; turns?: number; costUsd?: number }> };
  apps: { list(): readonly AppEntry[] };
  snapshots: { make(label: string): Promise<{ ok: boolean; text: string }> };
  mkdir: (dir: string) => void;
  onChange: () => void;
  /** The image names of Magnus itself (lower case). */
  selfImages?: () => readonly string[];
  selfPids?: () => readonly number[];
  readScript?: (absolutePath: string) => string | undefined | null;
  now?: () => number;
  /** The tools of the other stages: the screen, the strong model through the broker, the queue of routines. */
  screen?: { call(msg: ComputerCallMessage, args: Record<string, unknown>, cloud: boolean): Promise<ComputerOutcome> };
  delegate?: { call(args: { task: string; provider?: string | undefined }, msg: ComputerCallMessage): Promise<ComputerOutcome> };
  playbooks?: { call(tool: 'playbook_propose' | 'playbook_search', args: Record<string, unknown>, msg: ComputerCallMessage): Promise<ComputerOutcome> };
  /** Notes of the session (the tab shows them). */
  note?: (text: string) => void;
  /** The ready-made scripts (stage 12): programs, pages, Telegram. */
  quick?: { call(tool: QuickTool, args: Record<string, unknown>, msg: ComputerCallMessage): Promise<ComputerOutcome> };
  /** The switch "Авто" is on: the check of commands keeps only the boundaries of Magnus, the keys and UAC. */
  relaxed?: () => boolean;
}

/** These only look: they ask nobody. */
const READ_ONLY: ReadonlySet<ComputerTool> = new Set<ComputerTool>(['shell_bg_list', 'shell_bg_read', 'session_note', 'list_windows', 'ui_tree', 'screen_ocr', 'screen_read', 'playbook_search', 'playbook_propose']);
/** Decided inside their own code (a window, the rule of the minute). */
const OWN_DECISION: ReadonlySet<ComputerTool> = new Set<ComputerTool>(['admin_run', 'admin_restart', 'screen_capture', 'click_text', 'mouse_move', 'mouse_click', 'mouse_drag', 'mouse_scroll', 'key_press', 'key_hold', 'hotkey', 'type_text', 'focus_window', 'move_resize_window', 'minimize_window', 'maximize_window', 'close_window', 'wait_ms', 'ui_invoke', 'ui_set_text']);

const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

export const SECRET_WORD = /(^|[\s"'\\/=])(\.env(\.[\w-]+)?|[\w-]+\.env|id_(rsa|ed25519|ecdsa|dsa)(\.pub)?|[\w-]+\.(pem|key|kdbx|pfx|p12|ppk|rdp)|credentials(\.[\w-]+)?|secrets(\.[\w-]+)?|wallet\.(dat|json|txt)|seed\.(txt|json|phrase)|login data|logins\.json|\.ssh|\.aws|\.netrc|\.git-credentials|consolehost_history\.txt|\.(bash|zsh|psql|mysql|python)_history|\.pgpass|cookies(\.sqlite)?|local state|tdata|\.htpasswd|web\.config|appsettings(\.[\w-]+)?\.json|wp-config\.php|unattend\.xml)(?=$|[\s"'\\/;|&])/i;

const refuse = (text: string): ComputerOutcome => ({ ok: false, text });

/**
 * The single place that decides a tool of the computer, for any model. In this order: arguments, the stop, level 3, the cloud rule,
 * the permissions, the boundaries, the budget of the session or the window of the owner. Knows nothing about Electron.
 */
export function createComputerService(deps: ComputerDeps) {
  const now = deps.now ?? (() => Date.now());

  const journal = (tool: string, args: Record<string, unknown>, decision: ActionEntry['decision'], result: unknown, runId?: string) => {
    try {
      deps.actionLog.append({ tool: `computer:${tool}`, args, decision, result, ...(runId ? { taskId: runId } : {}) });
    } catch {
      // the journal must not block a stop or a refusal
    }
  };
  const textMeta = (text: string) => ({ length: text.length, sha256: sha(text) });

  /** What a model reads: never a key of the app; for a cloud run nothing that looks like a secret; always marked as data. */
  const forModel = (tool: string, text: string, cloud: boolean): string => {
    const known = deps.secrets();
    const clean = redact(text, known);
    return wrapUntrusted(tool, cloud ? filterSecrets(clean, { known }) : clean);
  };

  const guardCtx = (cwd: string, cloud: boolean) => ({ cwd, zones: deps.zones(), env: deps.env(), readScript: deps.readScript ?? (() => undefined), selfPids: deps.selfPids?.(), cloud, relaxed: deps.relaxed?.() === true });
  const guard = (text: string, cwd: string, cloud: boolean): GuardResult | { ok: false; rule: 'secret'; text: string } => {
    const r = checkCommand(text, guardCtx(cwd, cloud));
    if (!r.ok) return r;
    if (cloud && SECRET_WORD.test(text)) return { ok: false, rule: 'secret', text: 'секрет скрыт: этот файл не передаётся облачным моделям. Включите «Приватно», если он нужен локальной модели.' };
    return r;
  };

  /** The folder for a command: as given (relative ones start in the working folder), or where the session is, or the working folder. */
  function folderFor(given: string | undefined): string {
    const work = deps.automat.settings().workDir;
    deps.mkdir(work);
    if (given === undefined) return deps.shell.cwd() ?? work;
    return path.win32.resolve(work, given);
  }
  const folderAllowed = (cwd: string): boolean => {
    try {
      assertHardBoundary(cwd, deps.zones());
      return true;
    } catch {
      return false;
    }
  };

  /** In a session a step is spent and only the dangerous categories ask; out of a session the owner decides every action. */
  async function decide(msg: ComputerCallMessage, args: Record<string, unknown>, timeoutMs?: number): Promise<{ ok: true; how: 'auto' | 'approved' } | { ok: false; text: string; answer?: OwnerAnswer }> {
    const asks = (extra: Record<string, unknown> = {}) => deps.askOwner({ runId: msg.runId, private: msg.localOnly, tool: msg.tool, args: { ...args, ...extra }, ...(timeoutMs !== undefined ? { timeoutMs } : {}) });
    if (deps.automat.active()) {
      if (!deps.automat.spend('step')) return { ok: false, text: 'Сеанс «Автомата» закончился: бюджет исчерпан. Сообщи владельцу, что сделано и что осталось.' };
      const danger = classifyDanger(msg.tool, args);
      if (danger === undefined || deps.automat.settings().noAsk.includes(danger)) return { ok: true, how: 'auto' };
      const answer = await asks({ danger: DANGER_LABEL[danger] });
      return answer === 'allow' ? { ok: true, how: 'approved' } : { ok: false, text: `Владелец не разрешил действие категории «${DANGER_LABEL[danger]}». Оно не выполнено.`, answer };
    }
    const answer = await asks();
    return answer === 'allow' ? { ok: true, how: 'approved' } : { ok: false, text: 'Владелец не разрешил это действие. Оно не выполнено.', answer };
  }

  async function shellRun(msg: ComputerCallMessage, a: { command: string; cwd?: string | undefined; timeoutSec?: number | undefined; background?: boolean | undefined }, cloud: boolean): Promise<ComputerOutcome> {
    const cwd = folderFor(a.cwd);
    const verdict = guard(a.command, cwd, cloud);
    if (!verdict.ok) {
      journal('shell_run', { command: textMeta(a.command) }, 'denied', { rule: verdict.rule }, msg.runId);
      return refuse(verdict.text);
    }
    const allowed = await decide(msg, a);
    if (!allowed.ok) {
      journal('shell_run', { command: textMeta(a.command) }, 'denied', { rule: 'owner_or_budget' }, msg.runId);
      return refuse(allowed.text);
    }
    if (a.background === true) {
      const row = deps.shell.startBackground(a.command, { cwd });
      journal('shell_run', { command: textMeta(a.command), background: true }, allowed.how, { id: row.id }, msg.runId);
      deps.onChange();
      return { ok: true, text: `Запущено в фоне, id ${row.id}. Вывод читает shell_bg_read, остановка shell_bg_stop.` };
    }
    const started = now();
    const r = await deps.shell.run(a.command, { cwd, timeoutSec: a.timeoutSec });
    journal('shell_run', { command: textMeta(a.command) }, allowed.how, { code: r.code, ms: now() - started, timedOut: r.timedOut, bytes: r.output.length }, msg.runId);
    return { ok: r.ok, text: forModel('shell_run', `Код: ${r.code ?? 'нет'}. Папка: ${r.cwd}\n${r.output}`, cloud) };
  }

  async function adminRun(msg: ComputerCallMessage, a: { command: string; why: string; timeoutSec?: number | undefined }, cloud: boolean): Promise<ComputerOutcome> {
    const settings = deps.automat.settings();
    const key = sha(a.command);
    const log = (decision: ActionEntry['decision'], result: unknown, started: number) => journal('admin_run', { commandSha256: key }, decision, { ...(result as object), ms: now() - started }, msg.runId);
    const started = now();
    const verdict = guard(a.command, folderFor(undefined), cloud);
    if (!verdict.ok) {
      log('denied', { rule: verdict.rule }, started);
      return refuse(verdict.text);
    }
    const denied = (reason: AdminDenied): ComputerOutcome => {
      if (reason !== 'rate_limited') deps.admin.limiter.denied(key);
      log('denied', { reason }, started);
      return refuse(adminDeniedText(reason, settings.adminRetryMin));
    };
    if (Buffer.byteLength(a.command, 'utf8') > ADMIN_MAX_BYTES) return refuse(`Команда слишком длинная для запуска от администратора (больше ${ADMIN_MAX_BYTES} байт). Положи её в файл и запусти файл.`);
    if (deps.isElevated()) {
      // F6: an elevated Magnus is no way round the gate: the same window, budget and dangerous categories as for shell_run
      const gate = await decide(msg, { command: a.command, why: a.why });
      if (!gate.ok) {
        log('denied', { rule: 'owner_or_budget', elevated: true }, started);
        return refuse(gate.text);
      }
      const r = await deps.shell.run(a.command, { cwd: folderFor(undefined), timeoutSec: a.timeoutSec });
      log(gate.how, { code: r.code, elevated: true }, started);
      return { ok: r.ok, text: forModel('admin_run', `Код: ${r.code ?? 'нет'}\n${r.output}`, cloud) };
    }
    if (!deps.admin.limiter.mayAsk(key, { automat: deps.automat.active() }).ok) return denied('rate_limited');
    // the budget and the dangerous categories in a session; the window with the exact text and the words of the agent out of it
    const allowed = await decide(msg, { command: a.command, why: a.why }, settings.adminWaitSec * 1000);
    if (!allowed.ok) {
      if (deps.isStopped()) return denied('stopped');
      return denied(allowed.answer === 'timeout' ? 'timeout' : allowed.answer === 'decline' ? 'declined' : 'cancelled');
    }
    const r = await deps.admin.run({ command: a.command, timeoutSec: a.timeoutSec, cwd: folderFor(undefined) });
    if (!r.ok) {
      if (r.denied) return denied(r.denied);
      log('error', { ran: 'too long' }, started);
      return refuse(forModel('admin_run', r.text, cloud));
    }
    log(allowed.how, { code: r.code, bytes: r.output.length }, started);
    return { ok: r.code === 0, text: forModel('admin_run', `Код: ${r.code ?? 'нет'}\n${r.output}`, cloud) };
  }

  async function adminRestart(msg: ComputerCallMessage, a: { why: string }): Promise<ComputerOutcome> {
    const settings = deps.automat.settings();
    if (deps.isElevated()) return { ok: true, text: 'Магнус уже работает от администратора.' };
    const key = 'admin_restart';
    const started = now();
    const denied = (reason: AdminDenied): ComputerOutcome => {
      if (reason !== 'rate_limited') deps.admin.limiter.denied(key);
      journal('admin_restart', {}, 'denied', { reason, ms: now() - started }, msg.runId);
      return refuse(adminDeniedText(reason, settings.adminRetryMin));
    };
    if (!deps.admin.limiter.mayAsk(key, { automat: deps.automat.active() }).ok) return denied('rate_limited');
    const allowed = await decide(msg, { why: a.why }, settings.adminWaitSec * 1000);
    if (!allowed.ok) return denied(allowed.answer === 'timeout' ? 'timeout' : allowed.answer === 'decline' ? 'declined' : 'cancelled');
    const r = await deps.admin.restart(a.why);
    if (!r.ok) return denied(r.denied);
    journal('admin_restart', {}, allowed.how, { ms: now() - started }, msg.runId);
    return { ok: true, text: 'Магнус перезапускается от администратора. Задача продолжится там.' };
  }

  async function claudeRun(msg: ComputerCallMessage, a: { task: string; cwd?: string | undefined; timeoutSec?: number | undefined; maxTurns?: number | undefined }, cloud: boolean): Promise<ComputerOutcome> {
    // F9: the task and the files it reads go to the cloud of Anthropic, so a private run never uses it
    if (msg.localOnly) {
      journal('claude_code_run', { task: textMeta(a.task) }, 'denied', { rule: 'private' }, msg.runId);
      return refuse('В режиме «Приватно» Claude Code не вызывается: он работает через облако Anthropic. Выполни задачу локально или попроси владельца выключить «Приватно».');
    }
    const cwd = folderFor(a.cwd);
    const started = now();
    const verdict = guard(a.task, cwd, false);
    if (!verdict.ok) {
      journal('claude_code_run', { task: textMeta(a.task) }, 'denied', { rule: verdict.rule }, msg.runId);
      return refuse(verdict.text);
    }
    const allowed = await decide(msg, a);
    if (!allowed.ok) return refuse(allowed.text);
    if (deps.automat.active() && !deps.automat.spend('claude')) {
      journal('claude_code_run', { task: textMeta(a.task) }, 'denied', { rule: 'limit' }, msg.runId);
      return refuse('Лимит вызовов Claude Code за сеанс исчерпан. Продолжай другим способом или сообщи владельцу: лимит меняется на вкладке «Автомат».');
    }
    deps.mkdir(cwd);
    const r = await deps.claude.run({ task: a.task, cwd, timeoutSec: a.timeoutSec, maxTurns: a.maxTurns });
    journal('claude_code_run', { task: textMeta(a.task) }, r.ok ? allowed.how : 'error', { ms: now() - started, bytes: r.text.length, ...(r.turns !== undefined ? { turns: r.turns } : {}), ...(r.costUsd !== undefined ? { costUsd: r.costUsd } : {}) }, msg.runId);
    return { ok: r.ok, text: forModel('claude_code_run', `${r.text}\nПроверь результат сам: файлы, сборку, тесты.`, cloud) };
  }

  async function launchApp(msg: ComputerCallMessage, a: { name: string; args?: string[] | undefined }): Promise<ComputerOutcome> {
    const entry = findApp(deps.apps.list(), a.name);
    if (!entry) {
      journal('launch_app', { name: a.name }, 'denied', { rule: 'not in the list' }, msg.runId);
      return refuse(`Программа «${a.name}» не найдена в списке этого компьютера (или название подходит к нескольким). Список показывает вкладка «Автомат»; можно запустить её через shell_run.`);
    }
    const verdict = guard(`"${entry.path}" ${(a.args ?? []).map((x) => `"${x}"`).join(' ')}`, folderFor(undefined), false);
    if (!verdict.ok) {
      journal('launch_app', { name: entry.name }, 'denied', { rule: verdict.rule }, msg.runId);
      return refuse(verdict.text);
    }
    const allowed = await decide(msg, { name: entry.name, path: entry.path, args: a.args ?? [] });
    if (!allowed.ok) return refuse(allowed.text);
    const spec = launchSpec(entry, a.args ?? []);
    const child = deps.host.spawn({ command: spec.command, args: spec.args, env: deps.env(), visible: true });
    const row = deps.shell.adopt(child, entry.name);
    journal('launch_app', { name: entry.name }, allowed.how, { pid: row.pid }, msg.runId);
    deps.onChange();
    return { ok: true, text: `Запущено: ${entry.name}, id ${row.id}, PID ${row.pid ?? 'нет'}.` };
  }

  async function killProcess(msg: ComputerCallMessage, a: { name?: string | undefined; pid?: number | undefined }): Promise<ComputerOutcome> {
    const images = (deps.selfImages?.() ?? []).map((s) => s.toLowerCase());
    const isSelf = (image: string) => {
      const low = image.toLowerCase();
      return images.includes(low) || images.includes(`${low}.exe`);
    };
    const self = refuse('Отказ: это процесс самого Магнуса. Эта граница не отключается.');
    if (a.pid !== undefined) {
      if ((deps.selfPids?.() ?? []).includes(a.pid)) return self;
      const image = await deps.host.imageOf(a.pid);
      if (image === undefined) return refuse(`Процесса ${a.pid} нет.`);
      if (isSelf(image)) return self;
    } else if (a.name !== undefined && isSelf(a.name)) {
      journal('kill_process', { name: a.name }, 'denied', { rule: 'self' }, msg.runId);
      return self;
    }
    const allowed = await decide(msg, a);
    if (!allowed.ok) return refuse(allowed.text);
    const name = a.name === undefined ? undefined : /\.exe$/i.test(a.name) ? a.name : `${a.name}.exe`;
    if (name !== undefined && !/^[A-Za-z0-9 ._()-]{1,100}$/.test(name)) return refuse('Имя процесса не принято.');
    const r = name !== undefined ? await deps.host.killByName(name) : await deps.host.killByPid(a.pid!);
    journal('kill_process', a, r.ok ? allowed.how : 'error', { ok: r.ok }, msg.runId);
    return r;
  }

  return {
    async call(msg: ComputerCallMessage): Promise<ComputerOutcome> {
      const schema = computerArgsSchemas[msg.tool];
      const parsed = schema.safeParse(msg.args);
      if (!parsed.success) return refuse('Аргументы инструмента неверны.');
      const args = parsed.data as Record<string, unknown>;
      if (deps.isStopped()) {
        journal(msg.tool, {}, 'killed', 'stopped', msg.runId);
        return refuse('Включена аварийная остановка: ничего не выполняется.');
      }
      const access = deps.access();
      if (access.level !== 3) {
        journal(msg.tool, {}, 'denied', { rule: 'level' }, msg.runId);
        return refuse('Этот инструмент работает только на уровне доступа 3. Включает его владелец в окне доступа.');
      }
      const cloud = !msg.localOnly;
      if (cloud && access.cloudFiles !== true) {
        journal(msg.tool, {}, 'denied', { rule: 'cloud' }, msg.runId);
        return refuse('Результаты этого инструмента сейчас не передаются облачным моделям: владелец выключил это в Настройках. Включите «Приватно» или эту галочку.');
      }
      if (READ_ONLY.has(msg.tool) ? !deps.readOn() : !deps.writeOn()) return refuse(`Нужное право (${READ_ONLY.has(msg.tool) ? 'Чтение' : 'Запись'}) выключено владельцем.`);

      const tool = msg.tool;
      const started = now();
      const summary = (a: Record<string, unknown>): string => {
        const pick = ['command', 'name', 'task', 'chat', 'url', 'query', 'path', 'action'].find((k) => typeof a[k] === 'string');
        const s = pick !== undefined ? (a[pick] as string) : Array.isArray(a['urls']) ? (a['urls'] as unknown[]).join(' ') : '';
        return filterSecrets(redact(s, deps.secrets()), { known: deps.secrets() }).slice(0, 120);
      };
      const finish = (o: ComputerOutcome): ComputerOutcome => {
        deps.automat.note({ at: now(), tool, summary: summary(args), decision: o.ok ? 'auto' : /^(Отказ|секрет)/.test(o.text) ? 'denied' : 'error', ms: now() - started });
        deps.onChange();
        return o;
      };
      switch (tool) {
        case 'shell_run':
          return finish(await shellRun(msg, args as never, cloud));
        case 'shell_bg_list':
          return { ok: true, text: JSON.stringify(deps.shell.list()) };
        case 'shell_bg_read': {
          const r = deps.shell.read((args as { id: string }).id);
          return r ? { ok: true, text: forModel(tool, `Работает: ${r.row.running}. Код: ${r.row.exitCode ?? 'нет'}\n${r.output}`, cloud) } : refuse('Такого процесса нет.');
        }
        case 'shell_bg_stop': {
          const ok = await deps.shell.stop((args as { id: string }).id);
          journal(tool, args, ok ? 'auto' : 'error', { ok }, msg.runId);
          deps.onChange();
          return ok ? { ok: true, text: 'Остановлен вместе со всем, что запустил.' } : refuse('Такого процесса нет.');
        }
        case 'claude_code_run':
          return finish(await claudeRun(msg, args as never, cloud));
        case 'launch_app':
          return finish(await launchApp(msg, args as never));
        case 'kill_process':
          return finish(await killProcess(msg, args as never));
        case 'admin_run':
          return finish(await adminRun(msg, args as never, cloud));
        case 'admin_restart':
          return finish(await adminRestart(msg, args as never));
        case 'snapshot_make': {
          const allowed = deps.automat.active() ? { ok: true as const } : await decide(msg, args);
          if (!allowed.ok) return refuse(allowed.text);
          const r = await deps.snapshots.make((args as { label?: string }).label ?? 'по запросу агента');
          journal(tool, {}, r.ok ? 'auto' : 'error', { ok: r.ok }, msg.runId);
          return finish(r);
        }
        case 'session_note':
          deps.note?.(filterSecrets(redact((args as { text: string }).text, deps.secrets()), { known: deps.secrets() }));
          return { ok: true, text: 'Записано в заметки сеанса.' };
        case 'model_delegate': {
          if (!deps.delegate) return refuse('Этот способ недоступен.');
          const allowed = await decide(msg, args);
          if (!allowed.ok) return refuse(allowed.text);
          return finish(await deps.delegate.call(args as never, msg));
        }
        case 'playbook_propose':
        case 'playbook_search':
          return deps.playbooks ? deps.playbooks.call(tool, args, msg) : refuse('Приёмы недоступны.');
        default:
          void OWN_DECISION;
          if (isQuickTool(tool)) {
            if (!deps.quick) return refuse('Быстрые действия недоступны.');
            const text = typeof args['text'] === 'string' ? args['text'] : undefined;
            // the journal never keeps the text of a message, and nothing of a private request
            const shown = msg.localOnly ? {} : text === undefined ? args : { ...args, text: textMeta(text) };
            const allowed = await decide(msg, args);
            if (!allowed.ok) {
              journal(tool, shown, 'denied', { rule: 'owner_or_budget' }, msg.runId);
              return finish(refuse(allowed.text));
            }
            try {
              const o = await deps.quick.call(tool, args, msg);
              journal(tool, shown, o.ok ? allowed.how : 'error', { ok: o.ok, ms: now() - started }, msg.runId);
              return finish(o);
            } catch (e) {
              journal(tool, shown, 'error', { ms: now() - started }, msg.runId);
              return finish(refuse(`Действие не удалось: ${e instanceof Error ? e.message.slice(0, 300) : 'ошибка'}`));
            }
          }
          if (!deps.screen) return refuse('Управление экраном недоступно.');
          {
            const o = await deps.screen.call(msg, args, cloud);
            return finish(o.ok ? { ...o, text: forModel(tool, o.text, cloud) } : o);
          }
      }
    },
    /** Is the folder usable as a working folder (the owner's setting). */
    folderAllowed,
  };
}

export type ComputerService = ReturnType<typeof createComputerService>;
