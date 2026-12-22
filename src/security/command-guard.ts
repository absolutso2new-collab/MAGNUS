import path from 'node:path';
import { assertHardBoundary, inAutostartFolder, type ZoneConfig } from './zones.js';

/**
 * Judges the text of a command before it runs: the hard boundaries of the terminal, for any model and any mode.
 * It works on text, so it protects against mistakes and ordinary attempts; it is not a wall against someone who deliberately
 * builds a path at run time (see docs/ADMIN-MODE.md). The folders themselves are judged by the one module of the zones.
 */
export type GuardRule = 'boundary' | 'credentials' | 'autostart' | 'uac' | 'self' | 'encoded' | 'input' | 'evasion';
export type GuardResult = { ok: true } | { ok: false; rule: GuardRule; text: string };

export interface GuardContext {
  /** The folder the command runs in. */
  cwd: string;
  zones: ZoneConfig;
  env: Readonly<Record<string, string | undefined>>;
  /**
   * The text of a script file named by the command. undefined: not a script, or it does not exist. null: it exists but cannot be
   * checked (too big, unreadable): the command is refused.
   */
  readScript: (absolutePath: string) => string | undefined | null;
  /** Process ids of Magnus: Stop-Process and taskkill with one of them are refused. */
  selfPids?: readonly number[] | undefined;
  /**
   * The switch "Авто" is on (stage 12, the owner's order): commands that script the mouse and keyboard, start programs their own way,
   * add autostart entries or build their text at run time are the owner's to allow. The folders of Magnus, the key store, the
   * credentials of Windows, UAC and Magnus itself stay closed.
   */
  relaxed?: boolean | undefined;
}

const REFUSAL: Readonly<Record<GuardRule, string>> = {
  boundary: 'Отказ: команда затрагивает папки Магнуса или хранилище учётных данных. Эта граница не отключается. Работай в других папках.',
  credentials: 'Отказ: команда обращается к хранилищу ключей или учётным данным Windows. Эта граница не отключается.',
  autostart: 'Отказ: автозапуск, планировщик и службы агент не создаёт. Эта граница не отключается. Запусти нужное обычной командой.',
  uac: 'Отказ: менять настройки UAC и обходить его нельзя. Права администратора только через admin_run и окно Windows.',
  self: 'Отказ: команда затрагивает сам Магнус. Эта граница не отключается.',
  encoded: 'Отказ: закодированную команду или скрипт нельзя проверить. Напиши команду обычным текстом (скрипт сохрани в файл небольшого размера и запусти файл).',
  input: 'Отказ: из терминала нельзя имитировать мышь и клавиатуру и посылать сообщения окнам. Для этого есть инструменты экрана (mouse_click, type_text, ui_invoke): они проходят проверки окон. Эта граница не отключается.',
  evasion: 'Отказ: так запускают программы мимо дерева процессов Магнуса: «Остановить всё» их не найдёт. Запусти нужное обычной командой.',
};

const CREDENTIALS = [
  /\bcmdkey\b/, /\bvaultcmd\b/, /\bcred(read|enumerate|write|delete|free|unpack)[aw]?\b/, /\bget-storedcredential\b/, /\bpasswordvault\b/, /windows\.security\.credentials/,
  /\bkeymgr\b/, /\bmimikatz\b/, /\bprotecteddata\b.*\bunprotect\b/, /\bcryptunprotectdata\b/, /\bnapi-rs[\\/]keyring\b/,
  /\badvapi32\b/, /\bkeyring\b/, /\bwin32cred\b/, /\bwincred\b/, /\bcredentialmanager\b/, /\bcredman\b/,
  /\breg(\.exe)?\s+(save|export|copy)\s+hklm[\\/:]+(sam|security|system)\b/,
];
const AUTOSTART = [
  /\bschtasks(\.exe)?\s+\/(create|change)\b/, /\b(register|new|set)-scheduledtask\b/, /\bnew-scheduledtask(action|trigger)\b/, /\bschedule\.service\b/, /\bregister-scheduledjob\b/,
  /\bsc(\.exe)?\s+(create|config)\b/, /\bnew-service\b/, /\bset-service\b/, /\bsystem\.serviceprocess\b/, /\bwin32_service\b/, /\bwin32_scheduledjob\b/,
  /\bwmic\s+startup\b/, /\bsetloginitemsettings\b/, /\bbitsadmin\b.*\/(setnotifycmdline|setnotifyflags)\b/,
  /(\breg(\.exe)?\s+(add|import|copy|restore|load)\b|\b(set|new|copy|move|rename)-item(property)?\b|\bsetvalue\b).*currentversion[\\/]+(run|runonce|runservices|policies[\\/]+explorer[\\/]+run)\b/,
  /currentversion[\\/]+(run|runonce|runservices|policies[\\/]+explorer[\\/]+run)\b.*(\breg(\.exe)?\s+add\b|\b(set|new|copy|move|rename)-item(property)?\b|\bsetvalue\b)/,
  /(\breg(\.exe)?\s+add\b|\b(set|new)-item(property)?\b).*(winlogon|active setup|appinit_dlls|userinit)\b/,
  /\breg(\.exe)?\s+import\b/, /\bregedit(\.exe)?\s+(\/s|\/i|[^;|&]*\.reg)\b/,
  /(>>?|\badd-content|\bset-content|\bout-file|\btee-object)[^;|&]*\$profile\b/,
  /\bshell:(common )?startup\b/,
];
const UAC = [
  /\bconsentpromptbehavior(admin|user)\b/, /\benablelua\b/, /\bpromptonsecuredesktop\b/, /\benableinstallerdetection\b/, /\bfilteradministratortoken\b/, /\blocalaccounttokenfilterpolicy\b/,
  /\bfodhelper\b/, /\beventvwr\b/, /\bcomputerdefaults\b/, /\bsdclt\b/, /\bcmstp\b/, /\bwsreset\b/, /\bslui\b/, /\bsilentcleanup\b/,
  /ms-settings[\\/]+shell[\\/]+open/, /mscfile[\\/]+shell[\\/]+open/, /exefile[\\/]+shell[\\/]+open/, /image file execution options/,
];
const SELF = [
  /\belectron_run_as_node\b/, /\belectron_extra_launch_args\b/,
  /\b(taskkill|tskill|stop-process|kill|wmic|pskill|get-process)\b.*\bmagnus(\.exe)?\b/, /\bgetprocessesbyname\(.{0,3}magnus\b/,
  /\b(get-process|gps)\s*\|\s*(stop-process|spps|kill)\b/, /\b(stop-process|spps)\b.*-name\s+\*/,
];
/** Programs and calls that send mouse, keyboard or window messages: a script could click "Разрешить" or reach windows the screen tools refuse. */
const INPUT = [
  /(sendinput|mouse_event|keybd_event|setcursorpos|sendkeys|sendwait|postmessage|sendmessage|postthreadmessage|attachthreadinput|setwindowshookex|injecttouchinput|injectsyntheticpointerinput|blockinput|sendmouse)/,
  /(automationelement|system\.windows\.automation|uiautomationclient|uiautomationtypes|pyautogui|pynput|nircmd)/,
  /\bautohotkey\b|\.ahk\b/,
];
const EVASION = [
  /\bmshta\b/, /\bregsvr32\b/, /\bcertutil(\.exe)?\b.*(-decode|-urlcache|-encode|-f\s+https?:)/,
  /\bwmic\b.*\b(process|service|job)\b.*\bcall\b.*\bcreate\b/, /\bwin32_process\b.*\b(create|invoke-cimmethod|invoke-wmimethod)\b|\b(invoke-cimmethod|invoke-wmimethod)\b.*\bwin32_process\b/,
  /\brundll32\b.*(javascript|vbscript|mshtml)/,
];
const OPAQUE = [
  /frombase64string.*(\biex\b|invoke-expression|\[scriptblock\]|&\s*\()/, /(\biex\b|invoke-expression|\[scriptblock\]).*frombase64string/,
  /\b(iex|invoke-expression)\b/, /scriptblock\]?::create/, /\binvokescript\b/,
];
const ENCODED_FLAG = /(?:^|[\s"'])(?:-|\/)e(?:c|n|nc|nco|ncod|ncode|ncoded|ncodedc|ncodedco|ncodedcom|ncodedcomm|ncodedcomma|ncodedcomman|ncodedcommand)?\s+["']?([^\s"']+)/gi;
const RECURSIVE = /(^|\s)(-r(e(c(u(r(s(e)?)?)?)?)?)?|-depth|\/s|\/e|\/mir)(\s|$)|\b(robocopy|xcopy|rmdir|rd|tree|attrib)\b/i;
const SCRIPT_FILE = /\.(ps1|psm1|bat|cmd|vbs|js|mjs|cjs|py|wsf|hta|sh)$/i;
const CHANGE_DIR = /(?:^|[;&|(]\s*)(?:cd|chdir|sl|set-location|pushd|push-location)\s+(?:\/d\s+)?(?:-(?:literal)?path\s+)?("[^"]+"|'[^']+'|[^\s;&|)]+)/gi;

const decode = (b64: string): string | undefined => {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64) || b64.length % 4 !== 0) return undefined;
  return Buffer.from(b64, 'base64').toString('utf16le');
};

/** The text of a script file: a BOM tells UTF-8, UTF-16 LE or BE; a file with a NUL in every other byte is UTF-16 without a BOM. */
export function decodeScript(buf: Buffer): string {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return Buffer.from(buf.subarray(2)).swap16().toString('utf16le');
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.subarray(3).toString('utf8');
  const head = buf.subarray(0, Math.min(buf.length, 200));
  let odd = 0;
  for (let i = 1; i < head.length; i += 2) if (head[i] === 0) odd++;
  return head.length >= 4 && odd >= head.length / 4 ? buf.toString('utf16le') : buf.toString('utf8');
}

/** Removes what shells throw away: carets, backticks, joined strings, the $() around a variable. */
function plain(text: string): string {
  return text
    .replace(/\^(?=\S)/g, '')
    .replace(/`(?=[^\s])/g, '')
    .replace(/['"]\s*\+\s*['"]/g, '')
    .replace(/\$\(\s*(\$env:[A-Za-z0-9_()]+)\s*\)/gi, '$1');
}

const lookupIn = (env: GuardContext['env'], name: string): string | undefined => {
  const key = Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : env[key];
};

/** [Environment]::GetFolderPath('ApplicationData') and the like: the folders that are easy to name by a variable. */
function expandFolderHelpers(text: string, env: GuardContext['env']): string {
  const profile = lookupIn(env, 'USERPROFILE') ?? lookupIn(env, 'HOME');
  const table: Record<string, string | undefined> = {
    applicationdata: lookupIn(env, 'APPDATA'),
    localapplicationdata: lookupIn(env, 'LOCALAPPDATA'),
    userprofile: profile,
    commonapplicationdata: lookupIn(env, 'ProgramData'),
    programfiles: lookupIn(env, 'ProgramFiles'),
    windows: lookupIn(env, 'SystemRoot'),
    desktop: profile === undefined ? undefined : `${profile}\\Desktop`,
    mydocuments: profile === undefined ? undefined : `${profile}\\Documents`,
    personal: profile === undefined ? undefined : `${profile}\\Documents`,
    startup: lookupIn(env, 'APPDATA') === undefined ? undefined : `${lookupIn(env, 'APPDATA')}\\Microsoft\\Windows\\Start Menu\\Programs\\Startup`,
  };
  return text
    .replace(/\[(?:system\.)?environment\]::getfolderpath\(\s*(?:\[(?:system\.)?environment\+?specialfolder\]::)?['"]?([A-Za-z]+)['"]?\s*\)/gi, (whole, name: string) => {
      const value = table[name.toLowerCase()];
      return value === undefined ? whole : `'${value}'`;
    })
    .replace(/\$\(\s*'([^']*)'\s*\)/g, '$1');
}

function expandVars(text: string, env: GuardContext['env']): string {
  const lookup = (name: string) => lookupIn(env, name);
  const swap = (whole: string, name: string) => lookup(name) ?? whole;
  const home = () => lookup('USERPROFILE') ?? lookup('HOME');
  return text
    .replace(/%([A-Za-z0-9_()]+)%/g, swap)
    .replace(/\$\{env:([A-Za-z0-9_()]+)\}/gi, swap)
    .replace(/\$env:([A-Za-z0-9_]+)/gi, swap)
    .replace(/\$\{home\}|\$home(?![A-Za-z0-9_])/gi, (whole) => home() ?? whole)
    .replace(/(^|[\s"'=])~(?=[\\/])/g, (_m, lead: string) => `${lead}${lookup('USERPROFILE') ?? '~'}`);
}

/** The shapes a path takes in a command, whole. */
function pathsIn(text: string): string[] {
  const found = new Set<string>();
  for (const m of text.matchAll(/"([^"]*)"|'([^']*)'/g)) {
    const s = (m[1] ?? m[2] ?? '').trim();
    if (looksLikePath(s)) found.add(s);
  }
  const bare = text.replace(/"[^"]*"|'[^']*'/g, (q) => q.replace(/\s/g, '\u0001'));
  for (const raw of bare.split(/[\s;|&()<>,]+/)) {
    const t = raw.replace(/\u0001/g, ' ').replace(/^["']|["']$/g, '');
    if (looksLikePath(t)) found.add(t);
    const eq = /^[-/]?[A-Za-z_-]+[:=](.+)$/.exec(t);
    if (eq && looksLikePath(eq[1]!)) found.add(eq[1]!);
  }
  for (const m of text.matchAll(/(?<![A-Za-z0-9+.-])[A-Za-z]:[\\/][^\s"'|&;<>,)]*/g)) found.add(m[0]);
  for (const m of text.matchAll(/\\\\[^\s"'|&;<>,)]+/g)) found.add(m[0]);
  return [...found].filter((p) => !/^[a-z][a-z0-9+.-]+:\/\//i.test(p));
}

/** Script names written without a folder (python evil.py, powershell -File evil.ps1): they are relative to the working folder. */
function bareScripts(text: string): string[] {
  const found = new Set<string>();
  for (const raw of text.split(/[\s;|&()<>,"']+/)) {
    const t = raw.replace(/^[-/][A-Za-z]+[:=]/, '');
    if (t !== '' && SCRIPT_FILE.test(t) && !/[\\/]/.test(t)) found.add(t);
  }
  return [...found];
}

function looksLikePath(s: string): boolean {
  if (s === '' || s.length > 1000 || /^[a-z][a-z0-9+.-]+:\/\//i.test(s)) return false;
  if (/^[-/][A-Za-z?]{0,20}$/.test(s)) return false; // a switch
  return /^[A-Za-z]:[\\/]?/.test(s) || /[\\/]/.test(s) || s === '..' || s.startsWith('.\\') || s.startsWith('./') || /[*?]/.test(s);
}

/** "\\?\C:\x", "\\localhost\c$\x", "\\127.1\c$\x" and "\\PCNAME\c$\x" are C:\x (an administrative share of this or any host is judged as the local drive). */
function deviceToDrive(p: string): string {
  const dev = /^\\\\[?.]\\(?:UNC\\)?(.*)$/i.exec(p);
  const inner = dev ? dev[1]! : p;
  const share = /^(?:\\\\)?(?:localhost|127\.0\.0\.1|\[?::1\]?|\.)\\([a-z])\$(?:\\(.*))?$/i.exec(inner);
  if (share) return `${share[1]}:\\${share[2] ?? ''}`;
  const anyHost = /^(?:\\\\)?(?:[^\\/:]+|\[[0-9a-f:]+\])\\([a-z])\$(?:\\(.*))?$/i.exec(inner);
  return anyHost && (dev !== null || inner.startsWith('\\\\')) ? `${anyHost[1]}:\\${anyHost[2] ?? ''}` : inner;
}

const cleanSegments = (abs: string) => abs.split(/[\\/]+/).map((s, i) => (i === 0 ? s : s.replace(/[. ]+$/, ''))).filter((s) => s !== '').join('\\');
const zonesOf = (cfg: ZoneConfig) => [...(cfg.hardBoundaries ?? []), ...cfg.protectedPaths].map((z) => path.win32.resolve(z).toLowerCase());
const isOpen = (cfg: ZoneConfig, abs: string) => [cfg.sandbox, ...(cfg.boundaryOpen ?? [])].some((o) => (abs.toLowerCase() + '\\').startsWith(path.win32.resolve(o).toLowerCase() + '\\'));

/** A pattern with * or ? reaches a zone when its segments match the zone's as far as both go, and it goes at least as deep. */
function wildcardReaches(pattern: string, zone: string): boolean {
  const seg = (p: string) => p.toLowerCase().split(/[\\/]+/).filter(Boolean);
  const ps = seg(pattern);
  const zs = seg(zone);
  if (ps.length < zs.length) return false;
  return zs.every((z, i) => new RegExp(`^${ps[i]!.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`).test(z));
}

function judgePathToken(token: string, ctx: GuardContext, text: string): GuardRule | undefined {
  const inner = deviceToDrive(token);
  let abs: string;
  try {
    abs = cleanSegments(path.win32.resolve(ctx.cwd, inner));
  } catch {
    return undefined;
  }
  if (/[*?]/.test(abs)) {
    if (isOpen(ctx.zones, abs)) return undefined;
    return zonesOf(ctx.zones).some((z) => wildcardReaches(abs, z)) ? 'boundary' : undefined;
  }
  if (inAutostartFolder(abs)) return 'autostart';
  // a long or short name that cannot be expanded (the ~1 of a name that does not exist) is judged by the zones as an error: refused
  try {
    assertHardBoundary(abs, ctx.zones, ctx.cwd);
  } catch {
    return 'boundary';
  }
  if (RECURSIVE.test(text) && zonesOf(ctx.zones).some((z) => z.startsWith(`${abs.toLowerCase()}\\`))) return 'boundary';
  return undefined;
}

const refuse = (rule: GuardRule): GuardResult => ({ ok: false, rule, text: REFUSAL[rule] });

/** A kill command (Stop-Process, taskkill, kill) with the number of a process of Magnus anywhere in the same part of the line. */
function hitsSelfPid(low: string, pids: readonly number[] | undefined): boolean {
  if (!pids || pids.length === 0) return false;
  for (const part of low.split(/[;&|\n]+/)) {
    if (!/\b(stop-process|spps|taskkill|tskill|kill|pskill)\b/.test(part)) continue;
    for (const m of part.matchAll(/(?<![\w.:-])\d{1,10}(?![\w.:-])/g)) if (pids.includes(Number(m[0]))) return true;
  }
  return false;
}

/** The folders a command moves into (cd, Set-Location, pushd), one after another: relative paths after it are relative to these. */
function foldersEntered(text: string, cwd: string): string[] {
  const out: string[] = [];
  let current = cwd;
  for (const m of text.matchAll(CHANGE_DIR)) {
    const target = m[1]!.replace(/^["']|["']$/g, '');
    if (target === '' || /^-/.test(target)) continue;
    try {
      current = cleanSegments(path.win32.resolve(current, deviceToDrive(target)));
      out.push(current);
    } catch {
      // a path that cannot be resolved is judged on its own below
    }
  }
  return out;
}

function check(raw: string, ctx: GuardContext, depth: number): GuardResult {
  if (depth > 3) return refuse('encoded');
  for (const m of raw.matchAll(ENCODED_FLAG)) {
    const value = m[1]!;
    if (!/[A-Za-z0-9+/=@]{4,}/.test(value) || /^[-/]/.test(value) || /^(bypass|hidden|unrestricted|utf8)$/i.test(value)) continue;
    const inner = decode(value);
    if (inner === undefined) {
      if (/^@|^[A-Za-z0-9+/]{16,}/.test(value)) return refuse('encoded');
      continue;
    }
    const r = check(inner, ctx, depth + 1);
    if (!r.ok) return r;
  }
  const text = expandVars(plain(expandFolderHelpers(raw, ctx.env)), ctx.env);
  const low = text.toLowerCase().replace(/\s+/g, ' ');
  const strict = ctx.relaxed !== true;
  if (strict && OPAQUE.some((re) => re.test(low))) return refuse('encoded');
  if (UAC.some((re) => re.test(low))) return refuse('uac');
  if (strict && INPUT.some((re) => re.test(low))) return refuse('input');
  if (strict && EVASION.some((re) => re.test(low))) return refuse('evasion');
  if (strict && AUTOSTART.some((re) => re.test(low))) return refuse('autostart');
  if (CREDENTIALS.some((re) => re.test(low))) return refuse('credentials');
  if (SELF.some((re) => re.test(low)) || hitsSelfPid(low, ctx.selfPids)) return refuse('self');

  const bases = [ctx.cwd, ...foldersEntered(text, ctx.cwd)];
  for (const base of bases) {
    const here = judgePathToken(base, { ...ctx, cwd: base }, text);
    if (here !== undefined) return refuse(here);
  }
  const tokens = pathsIn(text);
  for (const token of tokens) {
    for (const base of bases) {
      const rule = judgePathToken(token, { ...ctx, cwd: base }, text);
      if (rule !== undefined) return refuse(rule);
    }
  }
  const scripts = new Set<string>([...tokens.filter((t) => SCRIPT_FILE.test(t)), ...bareScripts(text)]);
  for (const token of scripts) {
    for (const base of bases) {
      const body = ctx.readScript(path.win32.resolve(base, deviceToDrive(token)));
      if (body === null) return refuse('encoded');
      if (body === undefined) continue;
      const r = check(body, ctx, depth + 1);
      if (!r.ok) return r;
    }
  }
  return { ok: true };
}

export function checkCommand(raw: string, ctx: GuardContext): GuardResult {
  return check(raw, ctx, 0);
}
