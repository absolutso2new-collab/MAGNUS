import type { AdminDenied } from '../../shared/computer.js';
import type { OwnerAnswer } from './owner-ask.js';
import type { ProcessHost } from './process-host.js';

const POLL_MS = 250;

export const UNSAFE_INSTALL_TEXT = 'Программы без прав администратора могут подменить файлы Магнуса в этой папке и при запуске от администратора получат его права. Надёжнее установить Магнус «для всех пользователей» в Program Files (см. INSTALL.md). Разрешить здесь значит запустить как есть, на ваш риск.';

/** Variables that launch-guard refuses or that change what runs: never handed to the new instance. */
const DROP = /^(ELECTRON_RUN_AS_NODE|ELECTRON_EXTRA_LAUNCH_ARGS|ELECTRON_RENDERER_URL|NODE_OPTIONS|MAGNUS_DEVTOOLS)$/i;

export function cleanRelaunchEnv(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined && !DROP.test(k)) out[k] = v;
  return out;
}

/** Fixed values only; the app gets no arguments (launch-guard would refuse any switch). */
export function relaunchArgs(exePath: string): string[] {
  return ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `Start-Process -FilePath '${exePath.replace(/'/g, "''")}' -Verb RunAs`];
}

export interface HandshakeFiles {
  /** The old instance says "a new one is coming". */
  writePending(nonce: string): void;
  /** The new, elevated instance answered. */
  readReady(): { nonce: string } | undefined;
  clear(): void;
}

/**
 * Path B: Magnus starts again as administrator through the ordinary window of Windows. The old instance closes only after the new one has
 * said it started. If it does not start in time, the old one simply goes on, without the rights.
 */
export function createElevatedRestart(deps: {
  host: ProcessHost;
  exePath: string;
  files: HandshakeFiles;
  newNonce: () => string;
  env: () => Record<string, string | undefined>;
  waitMs: () => number;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  isElevated: () => boolean;
  installWritable: () => boolean;
  unsafeAccepted: () => Promise<boolean>;
  acceptUnsafe: () => Promise<void>;
  askOwner: (req: { tool: string; args: Record<string, unknown>; timeoutMs?: number }) => Promise<OwnerAnswer>;
  /** The nonce binds the checkpoint to this restart (F4). */
  writeCheckpoint: (nonce: string) => Promise<void>;
  dropCheckpoint: () => Promise<void>;
  releaseLock: () => void;
  takeLock: () => void;
  quit: () => void;
  onWait: (until: number | null) => void;
  /** The stop button, the hot key, the kill switch (F8). */
  isStopped: () => boolean;
}) {
  return {
    async restart(): Promise<{ ok: true } | { ok: false; denied: AdminDenied }> {
      if (deps.isElevated()) return { ok: true };
      if (deps.isStopped()) return { ok: false, denied: 'stopped' };
      if (deps.installWritable() && !(await deps.unsafeAccepted())) {
        const answer = await deps.askOwner({ tool: 'admin_unsafe_install', args: { text: UNSAFE_INSTALL_TEXT }, timeoutMs: deps.waitMs() });
        if (answer !== 'allow') return { ok: false, denied: answer === 'timeout' ? 'timeout' : 'cancelled' };
        await deps.acceptUnsafe();
      }
      const nonce = deps.newNonce();
      await deps.writeCheckpoint(nonce);
      deps.files.writePending(nonce);
      deps.releaseLock();
      const child = deps.host.spawn({ command: 'powershell.exe', args: relaunchArgs(deps.exePath), env: cleanRelaunchEnv(deps.env()) });
      child.onStdout(() => undefined);
      child.onStderr(() => undefined);
      let launcherCode: number | null | undefined;
      child.onExit((c) => (launcherCode = c));
      const until = deps.now() + deps.waitMs();
      deps.onWait(until);
      const fail = async (denied: AdminDenied) => {
        deps.onWait(null);
        await child.killTree().catch(() => undefined);
        deps.files.clear();
        deps.takeLock();
        await deps.dropCheckpoint();
        return { ok: false as const, denied };
      };
      for (;;) {
        if (deps.isStopped()) return fail('stopped');
        if (deps.files.readReady()?.nonce === nonce) {
          deps.onWait(null);
          deps.files.clear();
          deps.quit();
          return { ok: true };
        }
        if (launcherCode !== undefined && launcherCode !== 0) return fail('declined');
        if (deps.now() >= until) return fail('timeout');
        await deps.sleep(POLL_MS);
      }
    },
  };
}

export type ElevatedRestart = ReturnType<typeof createElevatedRestart>;
