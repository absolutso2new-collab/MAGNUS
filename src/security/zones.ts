import { lstatSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { checkRawInput, isInside, PathGuardError } from './path-guard.js';

/**
 * Zones: which places the agent may never touch, and what may not be written outside `sandbox`.
 * Pure checks (they create nothing). Levels (who may go where) are decided by a later layer;
 * this layer only answers "is this path forbidden" and gives the real path to judge.
 */

export interface ZoneConfig {
  /** Absolute path of the sandbox folder. */
  sandbox: string;
  /** Folders and files that are forbidden at every level (app code and state). */
  protectedPaths: readonly string[];
  /** Windows system folders, forbidden at every level. */
  systemDirs: readonly string[];
  /** The user's profile folder. Everything with a dot in its root (.bashrc, .claude, .ssh, ...) is forbidden, outside the sandbox. */
  profileDir?: string;
  /** The project folder. Nothing in it is written outside the sandbox (docs, .gitignore, tool configs). */
  projectRoot?: string;
  /**
   * Whole folders that no level opens, for reading or writing: the install folder and the data folder of the app
   * (state, settings, journal, the browser profile). The sandbox inside them is carved out.
   */
  hardBoundaries?: readonly string[];
  /** Parts of a hard boundary that stay open (the public `docs`); the sandbox is always open. */
  boundaryOpen?: readonly string[];
}

export interface JudgeOptions {
  /** Level 3: the system folders (Windows, Program Files, ProgramData) may be read. */
  systemRead?: boolean;
  /** Level 3 with the owner's tick: the system folders may also be written. */
  systemWrite?: boolean;
  /** A session of the "Автомат" mode: any file may be written, except the hard boundaries and the autostart folder. */
  anyWrite?: boolean;
}

export interface JudgedPath {
  /** The path as the caller wrote it, made absolute. */
  lexical: string;
  /** The path after links, 8.3 short names and letter case are resolved. Judge and show this one. */
  real: string;
  insideSandbox: boolean;
}

/** Project files and folders that hold the code, the state and the logs of the app. */
const PROTECTED_IN_PROJECT = [
  'data', 'logs', 'src', 'scripts', 'tests', 'out', 'node_modules', 'assets',
  'package.json', 'package-lock.json', 'tsconfig.json', 'vitest.config.ts', 'electron.vite.config.ts',
  'CLAUDE.md', '.mastra', '.claude', '.vscode', '.github', '.husky', '.idea', // what the developer tools run or obey
];

export function defaultZoneConfig(projectRoot: string, env: Readonly<Record<string, string | undefined>> = process.env): ZoneConfig {
  const root = path.resolve(projectRoot);
  const drive = env['SystemDrive'] ?? 'C:';
  const system = [
    env['SystemRoot'] ?? env['windir'] ?? `${drive}\\Windows`,
    env['ProgramFiles'] ?? `${drive}\\Program Files`,
    env['ProgramFiles(x86)'] ?? `${drive}\\Program Files (x86)`,
    ...(env['ProgramW6432'] ? [env['ProgramW6432']] : []),
    `${drive}\\$Recycle.Bin`,
    `${drive}\\System Volume Information`,
    `${drive}\\Recovery`,
    env['ProgramData'] ?? `${drive}\\ProgramData`,
  ];
  return {
    sandbox: path.join(root, 'sandbox'),
    protectedPaths: PROTECTED_IN_PROJECT.map((rel) => path.join(root, rel)),
    systemDirs: [...new Set(system)],
    profileDir: env['USERPROFILE'] ?? homedir(),
    projectRoot: root,
    hardBoundaries: [root],
    boundaryOpen: [path.join(root, 'docs')],
  };
}

// --- names that are forbidden in any folder (compared in lower case) ---
const FORBIDDEN_DIR_NAMES = new Set(['.git', '.ssh', '.gnupg', '.aws', '.azure', '.kube', 'tdata']); // tdata: Telegram Desktop session
const FORBIDDEN_FILE_NAMES = new Set([
  '.npmrc',
  '.pypirc', // package index passwords
  '.envrc',
  'claude.md', // instructions that an AI helper of the developer obeys
  'agents.md',
  'sitecustomize.py', // run by Python at every start
  'usercustomize.py',
  'consolehost_history.txt', // PowerShell history, often with passwords in commands
  'local state', // Chrome: the key that protects the saved passwords
  '.mcp.json', // MCP servers: commands started with the app, and their tokens
  'claude_desktop_config.json',
  '.cursorrules',
  'gemini.md',
  '.yarnrc.yml', // may name a program (yarnPath) that runs
  '.yarnrc',
  'credentials.json',
  'secrets.json',
  '.terraformrc',
  '.vault-token',
  'known_hosts',
  '.git-credentials',
  '.netrc',
  'login data', // browser profiles
  'login data for account', // Chrome: passwords of the signed-in account
  'cookies',
  'web data',
  'logins.json',
  'key3.db',
  'key4.db',
  'cookies.sqlite',
  'wallet.dat', // wallets
]);
const FORBIDDEN_EXTENSIONS = new Set(['.kdbx', '.pem', '.key', '.pfx', '.p12', '.ppk', '.pth', '.tfstate', '.jks', '.keystore', '.ovpn']);
/** Windows credential store: ...\Microsoft\(Credentials|Protect|Vault). */
const CREDENTIAL_STORE = new Set(['credentials', 'protect', 'vault']);

/** Files that start a program. Not written outside the sandbox. */
const EXECUTABLE_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.py', '.pyw', '.jar', '.psm1', '.psd1', '.ps1xml', '.xll', '.msc', '.wsh', '.ws', '.application', '.appref-ms', '.gadget', '.chm', '.theme', '.sct', '.exe', '.bat', '.cmd', '.ps1', '.vbs', '.lnk', '.dll', '.msi', '.scr', '.com', '.jse', '.vbe', '.wsf', '.hta', '.reg', '.cpl', '.inf', '.scf', '.url', '.pif', '.sh', '.ahk', '.html', '.htm', '.psc1', '.pyd', '.settingcontent-ms', '.library-ms']);

/** Folders whose files tools run or obey: not written outside the sandbox. */
const WRITE_FORBIDDEN_DIR_NAMES = new Set(['.claude', '.vscode', '.github', '.husky', '.idea', '.cursor', '.gemini']);
/** Files (by name) that build tools or version control obey: not written outside the sandbox. */
const WRITE_FORBIDDEN_FILE_NAMES = new Set(['directory.build.props', 'directory.build.targets', '.gitignore', '.gitattributes']);

const SHORT_NAME = /~\d/;
const RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;

const exists = (p: string): boolean => {
  try {
    lstatSync(p); // also true for a dangling link
    return true;
  } catch {
    return false;
  }
};

/** Real path of something that may not exist yet: the existing part is resolved, the new tail is kept. */
function realPathLoose(abs: string): string {
  const tail: string[] = [];
  let current = path.resolve(abs);
  while (!exists(current)) {
    const parent = path.dirname(current);
    if (parent === current) break; // reached a root that does not exist
    tail.unshift(path.basename(current));
    current = parent;
  }
  let real: string;
  try {
    real = realpathSync.native(current);
  } catch {
    throw new PathGuardError('link', 'A link on the path cannot be resolved');
  }
  for (const seg of tail) {
    if (SHORT_NAME.test(seg)) throw new PathGuardError('invalid', `"${seg}" looks like an 8.3 short name that cannot be expanded`);
  }
  return path.join(real, ...tail);
}

export function checkRawSegments(input: string): void {
  const segments = input.replace(/^[A-Za-z]:/, '').split(/[\\/]+/).filter((s) => s !== '' && s !== '.');
  for (const seg of segments) {
    if (seg === '..') throw new PathGuardError('outside_roots', 'Parent traversal is not allowed');
    if (/[. ]$/.test(seg)) throw new PathGuardError('invalid', `Segment "${seg}" ends with a dot or space (Windows strips it)`);
    if (RESERVED.test(seg)) throw new PathGuardError('reserved_name', `"${seg}" is a reserved Windows device name`);
  }
}

const segmentsOf = (abs: string): string[] => abs.replace(/^[A-Za-z]:/, '').split(/[\\/]+/).filter((s) => s !== '').map((s) => s.toLowerCase());

/** What in the names of this path is forbidden (a secret file or folder by its name), or undefined. Looks at names only. */
export function forbiddenNameIn(abs: string): string | undefined {
  const segs = segmentsOf(abs);
  for (const [i, seg] of segs.entries()) {
    if (FORBIDDEN_DIR_NAMES.has(seg) || FORBIDDEN_FILE_NAMES.has(seg)) return `"${seg}"`;
    if (seg === '.env' || seg.startsWith('.env.') || seg.startsWith('.env_')) return 'an .env file';
    if (seg.startsWith('id_rsa') || seg.startsWith('id_ed25519') || seg.startsWith('id_ecdsa') || seg.startsWith('id_dsa')) return 'an SSH key';
    if (seg === '.claude' && (segs[i + 1] ?? '').startsWith('settings')) return 'a Claude settings file';
    if (seg === '.vscode' && segs[i + 1] === 'tasks.json') return 'a VS Code tasks file';
    if (seg === 'gcloud' && (segs[i - 1] === '.config' || segs[i - 1] === 'roaming')) return 'the Google Cloud CLI configuration'; // .config\gcloud and %APPDATA%\gcloud
    if (seg === 'gh' && segs[i + 1] === 'hosts.yml') return 'the GitHub CLI credentials file';
    if (FORBIDDEN_EXTENSIONS.has(path.extname(seg))) return `a "${path.extname(seg)}" file`;
    if (seg === '.docker' && segs[i + 1] === 'config.json') return 'the Docker credentials file';
    if (seg === 'microsoft' && CREDENTIAL_STORE.has(segs[i + 1] ?? '')) return 'the Windows credential store';
    if (seg === 'system32' && segs[i + 1] === 'config') return 'the Windows registry hives (SAM, SYSTEM, SECURITY)';
  }
  return undefined;
}

/** A dot file or folder in the root of the profile (.bashrc, .gitconfig, .config, ...). */
function inProfileDotEntry(abs: string, cfg: ZoneConfig): boolean {
  if (!cfg.profileDir) return false;
  const roots = [path.resolve(cfg.profileDir)];
  try {
    roots.push(realpathSync.native(cfg.profileDir));
  } catch {
    // no such profile folder: only the written form counts
  }
  for (const root of roots) {
    if (!isInside(root, abs) || path.resolve(root).toLowerCase() === path.resolve(abs).toLowerCase()) continue;
    const first = path.relative(root, abs).split(/[\\/]+/)[0] ?? '';
    if (first.startsWith('.')) return true;
  }
  return false;
}

function assertNotForbidden(abs: string, cfg: ZoneConfig, openSystemDirs = false): void {
  if (inProfileDotEntry(abs, cfg) && !isInside(realPathLoose(cfg.sandbox), abs) && !isInside(path.resolve(cfg.sandbox), abs)) {
    throw new PathGuardError('forbidden', 'Access to hidden files and folders in the profile is forbidden');
  }
  const inOpenPart = [cfg.sandbox, ...(cfg.boundaryOpen ?? [])].some((open) => isInside(realPathLoose(open), abs) || isInside(path.resolve(open), abs));
  for (const zone of cfg.hardBoundaries ?? []) {
    if (inOpenPart) break;
    const candidates = [path.resolve(zone), realPathLoose(zone)];
    if (candidates.some((c) => isInside(c, abs))) throw new PathGuardError('forbidden', 'Access to an application folder is forbidden');
  }
  for (const zone of openSystemDirs ? cfg.protectedPaths : [...cfg.protectedPaths, ...cfg.systemDirs]) {
    const candidates = [path.resolve(zone), realPathLoose(zone)];
    if (candidates.some((c) => isInside(c, abs))) throw new PathGuardError('forbidden', 'Access to an application or system folder is forbidden');
  }
  const name = forbiddenNameIn(abs);
  if (name !== undefined) throw new PathGuardError('forbidden', `Access to ${name} is forbidden`);
}

/** True when the path lies in the autostart folder of Windows (any profile). */
export function inAutostartFolder(abs: string): boolean {
  const segs = segmentsOf(abs);
  for (let i = 0; i + 2 < segs.length; i++) {
    if (segs[i] === 'start menu' && segs[i + 1] === 'programs' && segs[i + 2] === 'startup') return true;
  }
  return false;
}

/**
 * The walls that no level, mode or switch opens: the folders of the app (install, data, sources) and the credential stores of Windows.
 * Judged by the written path and by the real one (links, junctions, 8.3 names). Throws PathGuardError. The sandbox and the public docs stay open.
 * The one check behind level 3, the "Автомат" mode, the terminal and the screen tools.
 */
export function assertHardBoundary(input: string, cfg: ZoneConfig, base: string = cfg.sandbox): void {
  checkRawInput(input);
  checkRawSegments(input);
  const lexical = path.resolve(base, input);
  for (const abs of [lexical, realPathLoose(lexical)]) {
    const open = [cfg.sandbox, ...(cfg.boundaryOpen ?? [])].some((o) => isInside(realPathLoose(o), abs) || isInside(path.resolve(o), abs));
    if (open) continue;
    for (const zone of [...(cfg.hardBoundaries ?? []), ...cfg.protectedPaths]) {
      if ([path.resolve(zone), realPathLoose(zone)].some((c) => isInside(c, abs))) throw new PathGuardError('forbidden', 'Access to an application folder is forbidden');
    }
    const segs = segmentsOf(abs);
    for (const [i, seg] of segs.entries()) {
      if (seg === 'microsoft' && CREDENTIAL_STORE.has(segs[i + 1] ?? '')) throw new PathGuardError('forbidden', 'Access to the Windows credential store is forbidden');
      if (seg === 'system32' && segs[i + 1] === 'config') throw new PathGuardError('forbidden', 'Access to the Windows registry hives is forbidden');
    }
  }
}

function assertWritableOutsideSandbox(abs: string, cfg: ZoneConfig, anyWrite: boolean): void {
  const segs = segmentsOf(abs);
  if (cfg.projectRoot) {
    const roots = [path.resolve(cfg.projectRoot), realPathLoose(cfg.projectRoot)];
    if (roots.some((r) => isInside(r, abs))) throw new PathGuardError('forbidden', 'Writing into the application folder is forbidden outside the sandbox');
  }
  if (inAutostartFolder(abs)) throw new PathGuardError('autostart', 'Writing to the autostart folder is forbidden');
  if (anyWrite) return;
  if (WRITE_FORBIDDEN_FILE_NAMES.has(segs[segs.length - 1] ?? '')) throw new PathGuardError('forbidden', 'Writing to a tool configuration file is forbidden outside the sandbox');
  for (let i = 0; i + 2 < segs.length; i++) {
    // VS Code user settings and tasks (tasks.json starts programs)
    if (segs[i] === 'code' && segs[i + 1] === 'user' && ['settings.json', 'tasks.json', 'keybindings.json'].includes(segs[i + 2]!)) {
      throw new PathGuardError('forbidden', 'Writing to a tool configuration file is forbidden outside the sandbox');
    }
  }
  if (segs.some((seg) => WRITE_FORBIDDEN_DIR_NAMES.has(seg))) throw new PathGuardError('forbidden', 'Writing to a tool configuration folder is forbidden outside the sandbox');
  // not path.extname: for ".bat" it returns "", but Windows takes it as the extension .bat (audit N5)
  const fileName = path.basename(abs).toLowerCase();
  const dot = fileName.lastIndexOf('.');
  const ext = dot >= 0 ? fileName.slice(dot) : '';
  if (EXECUTABLE_EXTENSIONS.has(ext)) throw new PathGuardError('executable', `Creating "${ext}" files outside the sandbox is forbidden`);
}

/**
 * Judges a path for reading or writing. Throws PathGuardError when it is malformed or forbidden.
 * Both the written path and the real one (links, 8.3 names and letter case resolved) are checked.
 * Does not look at levels or chosen folders, and does not refuse links: the caller decides that
 * from `real` (in the sandbox any link is refused by `resolveSafePath`).
 */
export function judgePath(input: string, mode: 'read' | 'write', cfg: ZoneConfig, base: string = cfg.sandbox, opts: JudgeOptions = {}): JudgedPath {
  checkRawInput(input);
  checkRawSegments(input);

  const lexical = path.resolve(base, input);
  const real = realPathLoose(lexical);

  const openSystemDirs = mode === 'read' ? opts.systemRead === true : opts.systemRead === true && opts.systemWrite === true;
  assertNotForbidden(lexical, cfg, openSystemDirs);
  assertNotForbidden(real, cfg, openSystemDirs);

  const insideSandbox = isInside(realPathLoose(cfg.sandbox), real);
  if (mode === 'write' && !insideSandbox) {
    assertWritableOutsideSandbox(lexical, cfg, opts.anyWrite === true);
    assertWritableOutsideSandbox(real, cfg, opts.anyWrite === true);
  }
  return { lexical, real, insideSandbox };
}
