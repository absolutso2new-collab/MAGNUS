import type { Child, ProcessHost, SpawnSpec } from '../../src/app/main/computer/process-host.js';

export interface FakeChild extends Child {
  spec: SpawnSpec;
  input: string;
  closed: boolean;
  killed: boolean;
  emitOut(text: string): void;
  emitErr(text: string): void;
  exit(code: number | null): void;
}

/** Stands in for real programs: nothing is started. A test plays the program's part. */
export function createFakeHost(opts: { onSpawn?: (c: FakeChild) => void; fixed?: (command: string, args: readonly string[]) => { code: number | null; stdout: string; stderr: string }; images?: Record<number, string> } = {}) {
  const children: FakeChild[] = [];
  const fixedCalls: { command: string; args: readonly string[]; env?: Record<string, string> | undefined; cwd?: string | undefined }[] = [];
  const kills: (number | string)[] = [];
  const host: ProcessHost & { children: FakeChild[]; fixedCalls: typeof fixedCalls; kills: typeof kills } = {
    children,
    fixedCalls,
    kills,
    spawn(spec) {
      const out: ((s: string) => void)[] = [];
      const err: ((s: string) => void)[] = [];
      const exits: ((c: number | null) => void)[] = [];
      const c: FakeChild = {
        spec,
        pid: 1000 + children.length,
        input: '',
        closed: false,
        killed: false,
        write(t) {
          c.input += t;
        },
        closeInput() {
          c.closed = true;
        },
        onStdout: (cb) => void out.push(cb),
        onStderr: (cb) => void err.push(cb),
        onExit: (cb) => void exits.push(cb),
        async killTree() {
          c.killed = true;
          c.exit(null);
        },
        emitOut: (t) => out.forEach((f) => f(t)),
        emitErr: (t) => err.forEach((f) => f(t)),
        exit: (code) => exits.splice(0).forEach((f) => f(code)),
      };
      children.push(c);
      opts.onSpawn?.(c);
      return c;
    },
    async killByPid(pid) {
      kills.push(pid);
      return { ok: true, text: `killed ${pid}` };
    },
    async killByName(image) {
      kills.push(image);
      return { ok: true, text: `killed ${image}` };
    },
    imageOf: async (pid) => opts.images?.[pid],
    async runFixed(command, args, o) {
      fixedCalls.push({ command, args, env: o.env, cwd: o.cwd });
      return opts.fixed?.(command, args) ?? { code: 0, stdout: '', stderr: '' };
    },
  };
  return host;
}
