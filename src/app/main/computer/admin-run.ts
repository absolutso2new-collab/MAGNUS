import type { AdminDenied } from '../../shared/computer.js';
import type { ProcessHost } from './process-host.js';
import { capOutput } from './shell-session.js';

/** The size that still fits the command line of Windows after the two layers of base64. */
export const ADMIN_MAX_BYTES = 6000;
const POLL_MS = 250;

const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;

/**
 * What runs elevated. The exact command the owner saw travels as base64 and is opened only there.
 * A click that came after the deadline runs nothing. The output file must not exist yet: a link planted in its place is not written through.
 */
export function adminElevationScript(o: { command: string; outPath: string; exitPath: string; startedPath: string; deadlineUtc: string; cwd?: string }): string {
  const b64 = Buffer.from(o.command, 'utf8').toString('base64');
  const dir = o.outPath.replace(/[\\/][^\\/]*$/, '');
  const cancelPath = `${dir}\\cancel.txt`;
  return [
    // F16: any failed step before the command stops the script (a removed folder, a failed write), so a late click runs nothing
    "$ErrorActionPreference='Stop'",
    `if([DateTime]::UtcNow -gt [DateTime]::Parse(${lit(o.deadlineUtc)}).ToUniversalTime()){exit 98}`,
    `if(-not (Test-Path -LiteralPath ${lit(dir)})){exit 96}`,
    `if(Test-Path -LiteralPath ${lit(cancelPath)}){exit 95}`,
    `$o=${lit(o.outPath)}`,
    'if(Test-Path -LiteralPath $o){exit 97}',
    `[IO.File]::WriteAllText(${lit(o.startedPath)},'1')`,
    ...(o.cwd !== undefined ? [`Set-Location -LiteralPath ${lit(o.cwd)}`] : []),
    "$ErrorActionPreference='Continue'",
    '$global:LASTEXITCODE=0',
    `$r=try{Invoke-Expression ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}'))) 2>&1 | Out-String -Width 200}catch{($_ | Out-String);$global:LASTEXITCODE=1}`,
    '[IO.File]::WriteAllText($o,[string]$r,[Text.UTF8Encoding]::new($false))',
    `[IO.File]::WriteAllText(${lit(o.exitPath)},[string]$LASTEXITCODE)`,
  ].join('\n');
}

/** A plain PowerShell asks Windows to start the elevated one. Everything here is fixed; the script goes as -EncodedCommand. */
export function launcherArgs(script: string): string[] {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `Start-Process -FilePath 'powershell.exe' -Verb RunAs -WindowStyle Hidden -Wait -ArgumentList '-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand','${encoded}'`];
}

export interface AdminFs {
  /** Makes the folder and closes it to everyone but this user, SYSTEM and administrators. Throws when it cannot. */
  mkdirSecure(dir: string): Promise<void>;
  exists(p: string): boolean;
  /** A regular file, not a link. */
  isPlainFile(p: string): boolean;
  /** Puts a mark into the folder: a click on the window of Windows that comes later runs nothing (F16). */
  markCancelled?(dir: string): void;
  readText(p: string): string;
  removeDir(dir: string): void;
}

export type ElevatedResult = { ok: true; code: number | null; output: string } | { ok: false; denied: AdminDenied; text?: string } | { ok: false; denied?: undefined; text: string };

/**
 * Path A: asks Windows to run one command elevated and waits. Waiting for the click has its own limit (the minute); running has another.
 * Magnus cannot stop an elevated process from here: Windows does not let a plain process do it, so the agent is told so.
 */
export async function runElevated(o: {
  host: ProcessHost;
  fs: AdminFs;
  dir: string;
  command: string;
  /** The folder the guard judged the command against: the elevated PowerShell starts in System32 otherwise (F16). */
  cwd?: string;
  waitMs: number;
  runMs: number;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  env: Record<string, string>;
  onWait: (until: number | null) => void;
  stopped?: () => boolean;
}): Promise<ElevatedResult> {
  const p = (name: string) => `${o.dir}\\${name}`;
  try {
    await o.fs.mkdirSecure(o.dir);
  } catch {
    return { ok: false, denied: 'cancelled', text: 'Не удалось подготовить защищённую папку для вывода.' };
  }
  const waitUntil = o.now() + o.waitMs;
  const script = adminElevationScript({ command: o.command, ...(o.cwd !== undefined ? { cwd: o.cwd } : {}), outPath: p('out.txt'), exitPath: p('exit.txt'), startedPath: p('started.txt'), deadlineUtc: new Date(waitUntil).toISOString() });
  const finish = (r: ElevatedResult): ElevatedResult => {
    o.onWait(null);
    if (!r.ok) {
      try {
        o.fs.markCancelled?.(o.dir);
      } catch {
        // the folder is removed next: a script that finds no folder stops by itself
      }
    }
    try {
      o.fs.removeDir(o.dir);
    } catch {
      // an empty folder left behind does no harm
    }
    return r;
  };
  const child = o.host.spawn({ command: 'powershell.exe', args: launcherArgs(script), env: o.env });
  child.onStdout(() => undefined);
  child.onStderr(() => undefined);
  let launcherCode: number | null | undefined;
  child.onExit((c) => (launcherCode = c));
  o.onWait(waitUntil);
  while (!o.fs.exists(p('started.txt'))) {
    if (o.stopped?.()) {
      await child.killTree().catch(() => undefined);
      return finish({ ok: false, denied: 'stopped' });
    }
    if (launcherCode !== undefined && !o.fs.exists(p('started.txt'))) return finish({ ok: false, denied: launcherCode === 0 ? 'timeout' : 'declined' });
    if (o.now() >= waitUntil) {
      await child.killTree().catch(() => undefined);
      return finish({ ok: false, denied: 'timeout' });
    }
    await o.sleep(POLL_MS);
  }
  o.onWait(null);
  const runUntil = o.now() + o.runMs;
  while (!o.fs.exists(p('exit.txt'))) {
    if (o.now() >= runUntil) {
      await child.killTree().catch(() => undefined);
      return finish({ ok: false, text: 'Команда от администратора ещё работает, а время ожидания вышло. Обычный Магнус не может завершить процесс с правами администратора: он доработает сам, его вывод потерян. Для долгих задач перезапусти Магнус от администратора (admin_restart).' });
    }
    await o.sleep(POLL_MS);
  }
  const out = p('out.txt');
  const output = o.fs.isPlainFile(out) ? o.fs.readText(out) : '[вывод не прочитан: файл подменён]';
  const code = Number(o.fs.isPlainFile(p('exit.txt')) ? o.fs.readText(p('exit.txt')).trim() : NaN);
  return finish({ ok: true, code: Number.isFinite(code) ? code : null, output: capOutput(output) });
}
