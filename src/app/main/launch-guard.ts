type Env = Record<string, string | undefined>;

/**
 * A plain run takes no switches at all: Chromium on Windows accepts "--name", "-name" and "/name", and a list of bad
 * switches is never complete (--ignore-certificate-errors, --proxy-server, --user-data-dir, --load-extension, ...).
 * Anything that looks like a switch is refused; only the name is reported, never the value.
 */
const ALLOWED_SWITCHES = new Set<string>();
const SWITCH_PREFIX = /^(--|-|\/)(?=[A-Za-z])/;

/**
 * Variables refused whenever they are set, in the dev mode too. ELECTRON_EXTRA_LAUNCH_ARGS may add switches
 * (we do not know for sure that Electron reads it, so the fact that it is set is enough).
 */
const ALWAYS_FORBIDDEN_VARIABLES = ['ELECTRON_RUN_AS_NODE', 'ELECTRON_EXTRA_LAUNCH_ARGS'] as const;

/** NODE_OPTIONS entries that open a debugger or load someone else's code into our process. */
const DANGEROUS_NODE_OPTIONS = /(^|\s)(--inspect[\w-]*|--debug[\w-]*|--require|-r|--import|--loader|--experimental-loader|--env-file[\w-]*|--openssl-config|--use-openssl-ca)(=|\s|$)/;

/**
 * The URL of the Vite dev server, only if it is a local one (http, localhost, 127.0.0.1 or [::1], no credentials).
 * Anything else in ELECTRON_RENDERER_URL is not a dev server and does not turn the dev mode on.
 */
export function devServerUrlOf(env: Env, isPackaged = false): string | undefined {
  if (isPackaged) return undefined; // the installed app has no dev server, whatever the environment says
  const raw = env['ELECTRON_RENDERER_URL'];
  if (typeof raw !== 'string' || raw === '') return undefined;
  try {
    const u = new URL(raw);
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
    return u.protocol === 'http:' && local && u.username === '' && u.password === '' ? raw.replace(/\/+$/, '') : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Dev mode exists only in an unpackaged app (F1): an installed app (app.isPackaged) ignores and refuses both variables.
 * Dev mode is an explicit signal only: `electron-vite dev` (a local renderer URL) or the exact value MAGNUS_DEVTOOLS=1.
 * A plain `npm run app:start` has neither.
 */
export function isDevMode(env: Env, isPackaged = false): boolean {
  if (isPackaged) return false; // F1: the packaged flag decides, the environment cannot turn dev mode on
  return devServerUrlOf(env) !== undefined || env['MAGNUS_DEVTOOLS'] === '1';
}

/** Names of forbidden switches and variables (never their values: a value may be a port or a path). */
export function findForbiddenLaunchArgs(argv: readonly string[], env: Env, isPackaged = false): string[] {
  const found: string[] = [];
  for (const arg of argv) {
    const prefix = SWITCH_PREFIX.exec(arg);
    if (!prefix) continue;
    const name = `--${arg.slice(prefix[0].length).split('=')[0]!.toLowerCase()}`;
    if (!ALLOWED_SWITCHES.has(name)) found.push(name);
  }
  // a renderer URL that is not a local dev server is refused (it would load someone else's page as the app)
  if ((env['ELECTRON_RENDERER_URL'] ?? '') !== '' && devServerUrlOf(env, isPackaged) === undefined) found.push('ELECTRON_RENDERER_URL');
  if (isPackaged && (env['MAGNUS_DEVTOOLS'] ?? '') !== '') found.push('MAGNUS_DEVTOOLS');
  for (const name of ALWAYS_FORBIDDEN_VARIABLES) if ((env[name] ?? '') !== '') found.push(name);
  // NODE_OPTIONS is often set for harmless reasons (memory size): only debugging and code-loading options are refused
  if (DANGEROUS_NODE_OPTIONS.test(env['NODE_OPTIONS'] ?? '')) found.push('NODE_OPTIONS');
  return found;
}

/** Fail closed: a normal run with a forbidden switch or variable does not start. Returns true when the launch is safe. */
export function assertSafeLaunch(opts: {
  argv: readonly string[];
  env: Env;
  log: { error(msg: string, fields?: Record<string, unknown>): void };
  exit: (code: number) => void;
  isPackaged?: boolean;
}): boolean {
  const isPackaged = opts.isPackaged === true;
  if (isDevMode(opts.env, isPackaged)) {
    // the dev mode lifts the switch checks, but these variables are never needed and are refused in every mode
    const found = ALWAYS_FORBIDDEN_VARIABLES.filter((name) => (opts.env[name] ?? '') !== '');
    if (found.length === 0) return true;
    opts.log.error('launch refused: forbidden variables even in the development mode', { found });
    opts.exit(1);
    return false;
  }
  const found = findForbiddenLaunchArgs(opts.argv, opts.env, isPackaged);
  if (found.length === 0) return true;
  opts.log.error('launch refused: forbidden switches or variables outside the development mode', { found });
  opts.exit(1);
  return false;
}
