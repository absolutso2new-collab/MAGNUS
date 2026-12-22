/**
 * The one module of the computer tools that starts programs: no shell of Node, the environment is given by the caller, the whole tree
 * is killed on stop. Everything above it takes a `ProcessHost`, so tests never start anything real.
 */
import { execFile, spawn } from 'node:child_process';

export interface Child {
  pid: number | undefined;
  write(text: string): void;
  closeInput(): void;
  onStdout(cb: (chunk: string) => void): void;
  onStderr(cb: (chunk: string) => void): void;
  onExit(cb: (code: number | null) => void): void;
  /** Kills the process and everything it started. */
  killTree(): Promise<void>;
}

export interface SpawnSpec {
  command: string;
  args: readonly string[];
  cwd?: string;
  env: Record<string, string>;
  /** A program with a window of its own (launch_app), not a hidden console. */
  visible?: boolean;
}

export interface ProcessHost {
  spawn(spec: SpawnSpec): Child;
  /** Kills one process tree by its number or its image name. */
  killByPid(pid: number): Promise<{ ok: boolean; text: string }>;
  killByName(image: string): Promise<{ ok: boolean; text: string }>;
  /** The image name of a running process, or undefined. */
  imageOf(pid: number): Promise<string | undefined>;
  /** A short command with fixed arguments and no shell; resolves with its code and output. */
  runFixed(command: string, args: readonly string[], opts: { timeoutMs: number; cwd?: string; env?: Record<string, string> }): Promise<{ code: number | null; stdout: string; stderr: string }>;
}

const MAX_FIXED_OUTPUT = 4 * 1024 * 1024;

const fixed = (command: string, args: readonly string[], opts: { timeoutMs: number; cwd?: string; env?: Record<string, string> }): Promise<{ code: number | null; stdout: string; stderr: string }> =>
  new Promise((resolve) => {
    execFile(command, [...args], { windowsHide: true, timeout: opts.timeoutMs, maxBuffer: MAX_FIXED_OUTPUT, encoding: 'utf8', ...(opts.cwd ? { cwd: opts.cwd } : {}), ...(opts.env ? { env: opts.env } : {}) }, (err, stdout, stderr) => {
      const code = err === null ? 0 : typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : null;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) });
    });
  });

export const realProcessHost: ProcessHost = {
  spawn(spec) {
    const child = spawn(spec.command, [...spec.args], { env: spec.env, shell: false, windowsHide: spec.visible !== true, stdio: spec.visible === true ? ['ignore', 'ignore', 'ignore'] : ['pipe', 'pipe', 'pipe'], ...(spec.cwd ? { cwd: spec.cwd } : {}) });
    child.stdin?.on('error', () => undefined);
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    return {
      pid: child.pid,
      write(text) {
        if (!child.stdin || child.stdin.destroyed) throw new Error('stdin closed');
        child.stdin.write(text);
      },
      closeInput: () => void child.stdin?.end(),
      onStdout: (cb) => void child.stdout?.on('data', (c: string) => cb(c)),
      onStderr: (cb) => void child.stderr?.on('data', (c: string) => cb(c)),
      onExit(cb) {
        child.once('exit', (code) => cb(code));
        child.once('error', () => cb(null));
      },
      async killTree() {
        if (child.pid === undefined || child.exitCode !== null) return;
        await fixed('taskkill', ['/PID', String(child.pid), '/T', '/F'], { timeoutMs: 5000 });
        try {
          child.kill();
        } catch {
          // already gone
        }
      },
    };
  },
  async killByPid(pid) {
    const r = await fixed('taskkill', ['/PID', String(pid), '/T', '/F'], { timeoutMs: 5000 });
    return { ok: r.code === 0, text: r.code === 0 ? `Процесс ${pid} завершён.` : `Процесс ${pid} завершить не удалось.` };
  },
  async killByName(image) {
    const r = await fixed('taskkill', ['/IM', image, '/T', '/F'], { timeoutMs: 5000 });
    return { ok: r.code === 0, text: r.code === 0 ? `Процессы ${image} завершены.` : `Процессы ${image} завершить не удалось.` };
  },
  async imageOf(pid) {
    const r = await fixed('tasklist', ['/FO', 'CSV', '/NH', '/FI', `PID eq ${pid}`], { timeoutMs: 5000 });
    const m = r.stdout.trim().match(/^"([^"]+)"/);
    return m ? m[1] : undefined;
  },
  runFixed: fixed,
};
