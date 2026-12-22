import { createHash } from 'node:crypto';
import type { Child, ProcessHost } from '../computer/process-host.js';
import { HELPER_OPS, HELPER_SCRIPT } from './helper-script.js';

export { HELPER_SCRIPT };

/** SHA-256 of HELPER_SCRIPT. A change of the script must change this line on purpose; the test and the start both compare them. */
export const HELPER_SHA256 = '28812ea2511bc9f7c4d34eb3b9006516195d8b8ad18ca1fb548a58eeb37eeb39';

/**
 * The only text on the command line: fixed, no part of anything else in it. It reads the length of the script from the first line of
 * stdin, then that many characters, and runs them. The script comes from the app, never from a model or a file.
 */
export const helperBootstrap = '$n=[int][Console]::In.ReadLine();$b=New-Object char[] $n;$r=0;while($r -lt $n){$r+=[Console]::In.Read($b,$r,$n-$r)};Invoke-Expression (-join $b)';

const TAMPERED = 'Скрипт помощника экрана не совпал с контрольной суммой (подмена или повреждение): он не запущен.';

export type HelperOp = (typeof HELPER_OPS)[number];
export type HelperRequest = { op: HelperOp | string; [k: string]: unknown };

export interface HelperDeps {
  host: ProcessHost;
  env: () => Record<string, string>;
  script: string;
  expectedSha256: string;
  timeoutMs: number;
}

/** One persistent PowerShell: requests go in as base64(JSON) lines, answers come back the same way, matched by id. */
export function createHelper(deps: HelperDeps) {
  let child: Child | undefined;
  let nextId = 1;
  let buffer = '';
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();

  const failAll = (why: string) => {
    for (const [id, p] of pending) {
      clearTimeout(p.timer);
      p.reject(new Error(why));
      pending.delete(id);
    }
  };

  const onData = (chunk: string) => {
    buffer += chunk;
    for (;;) {
      const at = buffer.indexOf('\n');
      if (at < 0) break;
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      if (!/^[A-Za-z0-9+/=]{8,}$/.test(line)) continue;
      let msg: { id?: number; ok?: boolean; data?: unknown; error?: string };
      try {
        msg = JSON.parse(Buffer.from(line, 'base64').toString('utf8'));
      } catch {
        continue;
      }
      const p = typeof msg.id === 'number' ? pending.get(msg.id) : undefined;
      if (!p || typeof msg.id !== 'number') continue;
      clearTimeout(p.timer);
      pending.delete(msg.id);
      if (msg.ok === true) p.resolve(msg.data);
      else p.reject(new Error(String(msg.error ?? 'helper error').slice(0, 300)));
    }
  };

  function start(): Child {
    if (createHash('sha256').update(deps.script, 'utf8').digest('hex') !== deps.expectedSha256) throw new Error(TAMPERED);
    const c = deps.host.spawn({ command: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', helperBootstrap], env: deps.env() });
    buffer = '';
    c.onStdout(onData);
    c.onStderr(() => undefined);
    c.onExit(() => {
      if (child === c) child = undefined;
      failAll('Помощник экрана завершился.');
    });
    c.write(`${deps.script.length}\n${deps.script}`);
    child = c;
    return c;
  }

  return {
    request(req: HelperRequest): Promise<unknown> {
      return new Promise((resolve, reject) => {
        let c: Child;
        try {
          c = child ?? start();
        } catch (e) {
          reject(e instanceof Error ? e : new Error(String(e)));
          return;
        }
        const id = nextId++;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error('Помощник экрана не ответил вовремя.'));
        }, deps.timeoutMs);
        pending.set(id, { resolve, reject, timer });
        c.write(`${Buffer.from(JSON.stringify({ ...req, id }), 'utf8').toString('base64')}\n`);
      });
    },
    async stopAll(): Promise<void> {
      const c = child;
      child = undefined;
      failAll('Помощник экрана остановлен.');
      await c?.killTree();
    },
  };
}

export type Helper = ReturnType<typeof createHelper>;
