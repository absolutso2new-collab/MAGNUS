import { randomUUID } from 'node:crypto';
import type { ProcessRow } from '../../shared/computer.js';
import type { Child, ProcessHost } from './process-host.js';

export const SHELL_DEFAULT_TIMEOUT_S = 120;
export const SHELL_MAX_OUTPUT = 64 * 1024;
const BG_KEEP = 64 * 1024;
const MAX_BG = 20;

const POWERSHELL_ARGS = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', '-'] as const;

/** Keeps the beginning and the end of a long output. */
export function capOutput(text: string, limit = SHELL_MAX_OUTPUT): string {
  if (text.length <= limit) return text;
  const head = Math.floor(limit * 0.4);
  return `${text.slice(0, head)}\n[… вырезано ${text.length - limit} знаков …]\n${text.slice(-(limit - head))}`;
}

/**
 * One command for the session: the text travels in base64, so nothing in it is read by the shell before it is meant to run.
 * After it the session prints a marker with the code and the folder.
 */
export function wrapCommand(command: string, marker: string): string {
  const b64 = Buffer.from(command, 'utf8').toString('base64');
  return `$global:LASTEXITCODE=0;$__ok=$true;try{Invoke-Expression ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}'))) 2>&1 | Out-String -Width 200 | Write-Output}catch{$__ok=$false;Write-Output ($_ | Out-String)};$__c=if(-not $__ok){1}elseif($LASTEXITCODE){$LASTEXITCODE}else{0};[Console]::Out.WriteLine('${marker} '+$__c+' '+$PWD.ProviderPath)\n`;
}

const SETUP = "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);$OutputEncoding=[Console]::OutputEncoding;$ProgressPreference='SilentlyContinue'\n";

export interface ShellResult {
  ok: boolean;
  code: number | null;
  output: string;
  cwd: string;
  timedOut: boolean;
  killed: boolean;
}

export interface ShellDeps {
  host: ProcessHost;
  env: () => Record<string, string>;
  /** A folder the session goes back to if the shell ended up somewhere it may not be. */
  isCwdAllowed: (cwd: string) => boolean;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => { cancel(): void };
  newId?: () => string;
}

interface Background {
  row: ProcessRow;
  child: Child;
  buffer: string;
}

const realTimer = (fn: () => void, ms: number) => {
  const t = setTimeout(fn, ms);
  t.unref?.();
  return { cancel: () => clearTimeout(t) };
};

/**
 * The terminal of the agent: one lasting PowerShell session (the folder and the variables stay between commands), commands one at a time,
 * a time limit that kills the whole tree, output with a limit, and background processes under control. Knows nothing about Electron.
 */
export function createShell(deps: ShellDeps) {
  const now = deps.now ?? (() => Date.now());
  const setTimer = deps.setTimer ?? realTimer;
  const newId = deps.newId ?? (() => randomUUID().replace(/-/g, '').slice(0, 16));
  let child: Child | undefined;
  let currentCwd: string | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  let onData: ((chunk: string) => void) | undefined;
  let onGone: (() => void) | undefined;
  let stoppedAll = false;
  const background = new Map<string, Background>();
  let bgSeq = 0;

  function ensure(cwd: string): Child {
    if (child) return child;
    const c = deps.host.spawn({ command: 'powershell.exe', args: POWERSHELL_ARGS, cwd, env: deps.env() });
    child = c;
    currentCwd = cwd;
    c.onStdout((s) => onData?.(s));
    c.onStderr((s) => onData?.(s));
    c.onExit(() => {
      if (child === c) child = undefined;
      onGone?.();
    });
    c.write(SETUP);
    return c;
  }

  function runOne(command: string, opts: { cwd: string; timeoutSec?: number | undefined }): Promise<ShellResult> {
    return new Promise((resolve) => {
      const marker = `__MAGNUS_END_${newId()}__`;
      let buffer = '';
      let done = false;
      const finish = (r: Omit<ShellResult, 'output'>, output: string) => {
        if (done) return;
        done = true;
        timer.cancel();
        onData = undefined;
        onGone = undefined;
        resolve({ ...r, output: capOutput(output) });
      };
      const c = ensure(opts.cwd);
      const seconds = opts.timeoutSec ?? SHELL_DEFAULT_TIMEOUT_S;
      const timer = setTimer(() => {
        const out = buffer;
        child = undefined;
        finish({ ok: false, code: null, cwd: currentCwd ?? opts.cwd, timedOut: true, killed: false }, `${out}\n[время вышло: ${seconds} с; команда и всё, что она запустила, остановлены. Сессия начнётся заново.]`);
        void c.killTree().catch(() => undefined);
      }, seconds * 1000);
      onData = (s) => {
        buffer += s;
        if (buffer.length > SHELL_MAX_OUTPUT * 8) buffer = capOutput(buffer, SHELL_MAX_OUTPUT * 4); // a flood of output does not grow without limit
        const i = buffer.indexOf(marker);
        if (i < 0) return;
        const nl = buffer.indexOf('\n', i);
        if (nl < 0) return;
        const m = /^\S+ (-?\d+) (.*?)\r?$/.exec(buffer.slice(i, nl));
        const code = m ? Number(m[1]) : null;
        const cwd = m?.[2]?.trim() || currentCwd || opts.cwd;
        currentCwd = cwd;
        finish({ ok: code === 0, code, cwd, timedOut: false, killed: false }, buffer.slice(0, i).replace(/\s+$/, ''));
      };
      onGone = () => finish({ ok: false, code: null, cwd: currentCwd ?? opts.cwd, timedOut: false, killed: stoppedAll }, `${buffer}\n[сессия терминала завершилась]`);
      const needCd = currentCwd !== undefined && currentCwd.toLowerCase() !== opts.cwd.toLowerCase();
      try {
        c.write(wrapCommand(needCd ? `Set-Location -LiteralPath '${opts.cwd.replace(/'/g, "''")}'; ${command}` : command, marker));
      } catch {
        finish({ ok: false, code: null, cwd: opts.cwd, timedOut: false, killed: false }, 'Терминал недоступен.');
      }
    });
  }

  return {
    /** The folder the session is in now, or undefined before the first command. */
    cwd: () => currentCwd,
    async run(command: string, opts: { cwd: string; timeoutSec?: number | undefined }): Promise<ShellResult> {
      stoppedAll = false;
      const task = queue.then(() => runOne(command, opts));
      queue = task.catch(() => undefined);
      const r = await task;
      if (!deps.isCwdAllowed(r.cwd)) currentCwd = undefined; // a folder that may not be used: the next command starts again from the given one
      if (currentCwd === undefined && child) {
        const c = child;
        child = undefined;
        await c.killTree().catch(() => undefined);
      }
      return r;
    },

    startBackground(command: string, opts: { cwd: string; label?: string }): ProcessRow {
      if ([...background.values()].filter((b) => b.row.running).length >= MAX_BG) throw new Error('Слишком много фоновых процессов: сначала остановите ненужные.');
      const c = deps.host.spawn({ command: 'powershell.exe', args: POWERSHELL_ARGS, cwd: opts.cwd, env: deps.env() });
      const row: ProcessRow = { id: `b${++bgSeq}`, pid: c.pid ?? null, label: (opts.label ?? command).slice(0, 120), startedAt: now(), running: true, exitCode: null };
      const bg: Background = { row, child: c, buffer: '' };
      background.set(row.id, bg);
      const add = (s: string) => {
        bg.buffer += s;
        if (bg.buffer.length > BG_KEEP * 2) bg.buffer = bg.buffer.slice(-BG_KEEP);
      };
      c.onStdout(add);
      c.onStderr(add);
      c.onExit((code) => {
        row.running = false;
        row.exitCode = code;
      });
      c.write(SETUP);
      c.write(`Invoke-Expression ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(command, 'utf8').toString('base64')}')))\nexit $LASTEXITCODE\n`);
      c.closeInput();
      return { ...row };
    },

    /** A program started by launch_app: it is on the list and is stopped with the rest. */
    adopt(c: Child, label: string): ProcessRow {
      const row: ProcessRow = { id: `b${++bgSeq}`, pid: c.pid ?? null, label: label.slice(0, 120), startedAt: now(), running: true, exitCode: null };
      background.set(row.id, { row, child: c, buffer: '' });
      c.onExit((code) => {
        row.running = false;
        row.exitCode = code;
      });
      return { ...row };
    },

    list: (): ProcessRow[] => [...background.values()].map((b) => ({ ...b.row })),
    read(id: string): { row: ProcessRow; output: string } | undefined {
      const b = background.get(id);
      return b ? { row: { ...b.row }, output: capOutput(b.buffer) } : undefined;
    },
    async stop(id: string): Promise<boolean> {
      const b = background.get(id);
      if (!b) return false;
      await b.child.killTree().catch(() => undefined);
      b.row.running = false;
      return true;
    },

    /** "Остановить всё": the session and every background process, whole trees. */
    async stopAll(): Promise<void> {
      stoppedAll = true;
      const c = child;
      child = undefined;
      currentCwd = undefined;
      const kills: Promise<unknown>[] = [];
      if (c) kills.push(c.killTree().catch(() => undefined));
      for (const b of background.values()) {
        if (b.row.running) kills.push(b.child.killTree().catch(() => undefined));
        b.row.running = false;
      }
      onGone?.();
      await Promise.all(kills);
    },
  };
}

export type Shell = ReturnType<typeof createShell>;
