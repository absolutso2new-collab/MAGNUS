/**
 * The ONE module that starts an MCP server process (and the only one that may use spawn / taskkill in the app code).
 * No shell, a minimal environment, stderr is drained and capped, the whole process tree is killed on stop.
 *
 * NOT done (and said so in docs/STAGE6-AUDIT-BRIEF.md): a Windows Job object with kill-on-close and memory/process limits.
 * Node has no API for it and a native binding may not be installed in this task. The seam is `launch`: a Job-object launcher
 * can replace it later without touching the rest. Until then a crash of the whole app can leave a server running
 * (the next start of the app does not look for it).
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process';

export interface LaunchSpec {
  command: string;
  args: readonly string[];
  cwd: string;
  env: Record<string, string>;
}

export interface McpProcess {
  pid: number | undefined;
  write(line: string): void;
  onStdout(cb: (chunk: string) => void): void;
  onExit(cb: (code: number | null) => void): void;
  /** Kills the process and everything it started. Resolves when asked, not when the tree is gone. */
  kill(): Promise<void>;
}

export type Launcher = (spec: LaunchSpec) => McpProcess;

const MAX_STDERR = 16 * 1024;

/** Environment variable names that may be given to a server on top of the minimum: never anything that looks like a secret. */
const SECRET_NAME = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|PROXY|AUTH|CRED|COOKIE/i;
const BASE_VARS = ['PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'COMSPEC'];

/** An empty environment plus the minimum Windows needs; `extra` names are copied from the parent only if they do not look secret. */
export function buildMcpEnv(parent: Record<string, string | undefined>, opts: { tempDir: string; extra?: readonly string[] }): Record<string, string> {
  const out: Record<string, string> = {};
  const allowed = new Set([...BASE_VARS, ...(opts.extra ?? [])].map((n) => n.toUpperCase()));
  for (const [name, value] of Object.entries(parent)) {
    if (value === undefined || !allowed.has(name.toUpperCase()) || SECRET_NAME.test(name)) continue;
    out[name] = value;
  }
  out['TEMP'] = opts.tempDir;
  out['TMP'] = opts.tempDir;
  return out;
}

function killTree(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    const pid = child.pid;
    const done = () => resolve();
    if (pid === undefined || child.exitCode !== null) return done();
    if (process.platform === 'win32') {
      try {
        execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 5000 }, () => {
          try {
            child.kill();
          } catch {
            // already gone
          }
          done();
        });
      } catch {
        try {
          child.kill();
        } catch {
          // already gone
        }
        done();
      }
      return;
    }
    try {
      child.kill('SIGKILL');
    } catch {
      // already gone
    }
    done();
  });
}

export const launch: Launcher = (spec) => {
  const child = spawn(spec.command, [...spec.args], {
    cwd: spec.cwd,
    env: spec.env,
    shell: false,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderrBytes = 0;
  child.stderr?.on('data', (d: Buffer) => {
    stderrBytes += d.length; // drained so the pipe never blocks the server; the text is not kept (it may hold anything)
    if (stderrBytes > MAX_STDERR) stderrBytes = MAX_STDERR;
  });
  child.stdin?.on('error', () => undefined);
  child.stdout?.setEncoding('utf8');
  return {
    pid: child.pid,
    write(line) {
      if (!child.stdin || child.stdin.destroyed) throw new Error('stdin closed');
      child.stdin.write(`${line}\n`);
    },
    onStdout: (cb) => void child.stdout?.on('data', (c: string) => cb(c)),
    onExit(cb) {
      child.once('exit', (code) => cb(code));
      child.once('error', () => cb(null));
    },
    kill: () => killTree(child),
  };
};
