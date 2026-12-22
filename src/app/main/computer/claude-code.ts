import type { Child, ProcessHost } from './process-host.js';

/**
 * Claude Code in non-interactive mode, by its documentation (code.claude.com/docs/en/headless and cli-reference, read 2026-11-03):
 * `claude -p --output-format json`, the prompt on stdin, `--max-turns`, `--permission-mode`, `--settings <file>`,
 * `--permission-prompts none` from v2.1.259. A separate program: what it does inside is its own (see docs/ADMIN-MODE.md).
 */
export const DEFAULT_CLAUDE_TIMEOUT_S = 1800;
export const DEFAULT_CLAUDE_TURNS = 50;
const PROMPTS_FLAG_SINCE: readonly [number, number, number] = [2, 1, 259];

export type ClaudeMode = 'auto' | 'acceptEdits' | 'bypassPermissions';

export function parseVersion(text: string): [number, number, number] | undefined {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(text);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
}
const atLeast = (v: readonly number[], w: readonly number[]) => {
  for (let i = 0; i < 3; i++) if (v[i] !== w[i]) return v[i]! > w[i]!;
  return true;
};

export function claudeArgs(o: { maxTurns: number; mode: ClaudeMode; settingsFile: string; version?: readonly number[] | undefined }): string[] {
  return ['-p', '--output-format', 'json', '--max-turns', String(o.maxTurns), '--permission-mode', o.mode, '--settings', o.settingsFile, ...(o.version && atLeast(o.version, PROMPTS_FLAG_SINCE) ? ['--permission-prompts', 'none'] : [])];
}

export function parseClaudeOutput(stdout: string, limit: number): { ok: boolean; text: string; turns?: number; costUsd?: number } {
  let parsed: { result?: unknown; is_error?: unknown; num_turns?: unknown; total_cost_usd?: unknown };
  try {
    parsed = JSON.parse(stdout.trim()) as typeof parsed;
  } catch {
    return { ok: false, text: `Claude Code вернул не JSON. Начало вывода: ${stdout.slice(0, 500)}` };
  }
  const raw = typeof parsed.result === 'string' ? parsed.result : '';
  const text = raw.length > limit ? `${raw.slice(0, limit)}\n[ответ обрезан: ${raw.length} знаков]` : raw;
  return { ok: parsed.is_error !== true, text, ...(typeof parsed.num_turns === 'number' ? { turns: parsed.num_turns } : {}), ...(typeof parsed.total_cost_usd === 'number' ? { costUsd: parsed.total_cost_usd } : {}) };
}

/** Rules for Claude Code: the folders of Magnus are closed to its own file tools too. Forward slashes: its own path syntax. */
const denySettings = (paths: readonly string[]): string => {
  const rule = (p: string) => `//${p.replace(/^([A-Za-z]):/, (_m, d: string) => d.toLowerCase()).replace(/\\/g, '/')}/**`;
  return JSON.stringify({ permissions: { deny: paths.flatMap((p) => [`Read(${rule(p)})`, `Edit(${rule(p)})`]) } });
};

export function createClaudeCode(deps: { host: ProcessHost; env: () => Record<string, string>; settingsFile: string; writeSettings: (path: string, text: string) => void; denyPaths: () => readonly string[]; mode: () => ClaudeMode; outputLimit?: number }) {
  const limit = deps.outputLimit ?? 60_000;
  const STOPPED = 'Claude Code остановлен по команде «Остановить всё».';
  /** F7: every running child, so that the stop can end the whole tree at once. `epoch` also catches a run that was still looking for the program. */
  const active = new Set<Child>();
  let epoch = 0;
  const NO_CLI = 'Claude Code CLI не установлен или не найден в PATH. Установить его может владелец; пока сделай задачу другим способом.';

  async function locate(): Promise<{ ok: true; path: string; version?: [number, number, number] | undefined } | { ok: false; text: string }> {
    const where = await deps.host.runFixed('where.exe', ['claude'], { timeoutMs: 5000, env: deps.env() });
    const found = where.code === 0 ? where.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [];
    const exe = found.find((p) => /\.exe$/i.test(p)) ?? found.find((p) => /\.cmd$/i.test(p));
    if (!exe) return { ok: false, text: NO_CLI };
    const ver = await deps.host.runFixed(/\.cmd$/i.test(exe) ? 'cmd.exe' : exe, /\.cmd$/i.test(exe) ? ['/d', '/c', exe, '--version'] : ['--version'], { timeoutMs: 15_000, env: deps.env() });
    if (ver.code !== 0) return { ok: false, text: 'Claude Code найден, но команда версии не сработала. Возможно, ему нужен вход: это делает владелец.' };
    return { ok: true, path: exe, version: parseVersion(ver.stdout) };
  }

  return {
    available: locate,
    /** "Остановить всё": every running Claude Code and what it started is killed; runs that have not started yet do not start. */
    async stopAll(): Promise<void> {
      epoch++;
      const children = [...active];
      active.clear();
      await Promise.all(children.map((c) => c.killTree().catch(() => undefined)));
    },
    async run(o: { task: string; cwd: string; timeoutSec?: number | undefined; maxTurns?: number | undefined }): Promise<{ ok: boolean; text: string; turns?: number; costUsd?: number }> {
      const startedEpoch = epoch;
      const cli = await locate();
      if (!cli.ok) return { ok: false, text: cli.text };
      if (epoch !== startedEpoch) return { ok: false, text: STOPPED };
      deps.writeSettings(deps.settingsFile, denySettings(deps.denyPaths()));
      const args = claudeArgs({ maxTurns: o.maxTurns ?? DEFAULT_CLAUDE_TURNS, mode: deps.mode(), settingsFile: deps.settingsFile, version: cli.version });
      const isCmd = /\.cmd$/i.test(cli.path);
      const child = deps.host.spawn({ command: isCmd ? 'cmd.exe' : cli.path, args: isCmd ? ['/d', '/c', cli.path, ...args] : args, cwd: o.cwd, env: deps.env() });
      active.add(child);
      return new Promise((resolve) => {
        let out = '';
        let err = '';
        let done = false;
        const finish = (r: { ok: boolean; text: string; turns?: number; costUsd?: number }) => {
          if (done) return;
          done = true;
          active.delete(child);
          clearTimeout(timer);
          resolve(r);
        };
        const timer = setTimeout(() => {
          finish({ ok: false, text: `Claude Code не закончил за отведённое время (${o.timeoutSec ?? DEFAULT_CLAUDE_TIMEOUT_S} с) и остановлен вместе со всем, что запустил.` });
          void child.killTree().catch(() => undefined);
        }, (o.timeoutSec ?? DEFAULT_CLAUDE_TIMEOUT_S) * 1000);
        child.onStdout((s) => {
          if (out.length < limit * 8) out += s;
        });
        child.onStderr((s) => {
          if (err.length < 4000) err += s;
        });
        child.onExit((code) => {
          if (out.trim() === '') return finish({ ok: false, text: code === null ? STOPPED : `Claude Code завершился с кодом ${code}: ${err.slice(0, 500)}` });
          const parsed = parseClaudeOutput(out, limit);
          finish({ ...parsed, ok: parsed.ok && code === 0 });
        });
        try {
          child.write(o.task);
          child.closeInput();
        } catch {
          finish({ ok: false, text: 'Не удалось передать задание Claude Code.' });
        }
      });
    },
  };
}

export type ClaudeCode = ReturnType<typeof createClaudeCode>;
