import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import path from 'node:path';
import type { ActionEntry } from '../../../security/action-log.js';
import { decodeScript } from '../../../security/command-guard.js';
import type { ZoneConfig } from '../../../security/zones.js';
import { automatSettingsSchema, type AppEntry, type AutomatPanel, type AutomatSettings, type AutomatStep, type DangerCategory, type SnapshotRow } from '../../shared/computer.js';
import { createAdminLimiter } from './admin-limiter.js';
import { runElevated, type AdminFs } from './admin-run.js';
import { discoverApps } from './apps.js';
import { createAutomatService, END_TEXT, type SessionEnd } from './automat-service.js';
import { dropCheckpoint, readCheckpoint, writeCheckpoint, type CheckpointData } from './checkpoint.js';
import { createClaudeCode } from './claude-code.js';
import { createComputerService, type ComputerDeps, type ComputerOutcome } from './computer-service.js';
import { createElevatedRestart, type HandshakeFiles } from './elevated-restart.js';
import { checkInstallWritable } from './install-check.js';
import { createOwnerAsk } from './owner-ask.js';
import { createQuickActions, type QuickDeps } from './quick-actions.js';
import { realProcessHost, type ProcessHost } from './process-host.js';
import { buildShellEnv } from './shell-env.js';
import { createShell } from './shell-session.js';
import { createSnapshots } from './snapshots.js';

const APPS_KEY = 'automat_apps';
const SNAPSHOTS_KEY = 'automat_snapshots';
const UNSAFE_KEY = 'automat_unsafe_install_ok';
const MAX_STEPS = 100;
const MAX_NOTES = 50;
const MAX_SCRIPT = 256 * 1024;
const PENDING_FRESH_MS = 5 * 60_000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const adminFs = (host: ProcessHost): AdminFs => ({
  async mkdirSecure(dir) {
    mkdirSync(dir, { recursive: true });
    // only this user, SYSTEM and the administrators; inherited rights are removed, or the folder stays open
    const r = await host.runFixed('icacls', [dir, '/inheritance:r', '/grant:r', `${userInfo().username}:(OI)(CI)F`, '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F'], { timeoutMs: 15_000 });
    if (r.code !== 0) throw new Error('the rights of the folder could not be set');
  },
  exists: (p) => existsSync(p),
  markCancelled: (dir) => writeFileSync(path.join(dir, 'cancel.txt'), '1'),
  isPlainFile(p) {
    try {
      return lstatSync(p).isFile();
    } catch {
      return false;
    }
  },
  readText: (p) => readFileSync(p, 'utf8').slice(0, 2_000_000),
  removeDir: (d) => rmSync(d, { recursive: true, force: true }),
});

/** Everything of the computer tools built together; `index.ts` gives it what only Electron has. */
export function createComputerStack(o: {
  dataDir: string;
  installDir: string;
  /** Path B starts the installed program; in development there is none to start without arguments. */
  packaged: boolean;
  exePath: string;
  zones: () => ZoneConfig;
  parentEnv: Record<string, string | undefined>;
  store: { getRaw(k: string): Promise<string | undefined>; setRaw(k: string, v: string): Promise<void> };
  actionLog: { append(e: ActionEntry): void };
  isStopped: () => boolean;
  access: () => { level: number; cloudFiles?: boolean; until?: number; unlimited?: boolean };
  readOn: () => boolean;
  writeOn: () => boolean;
  secrets: () => readonly (string | undefined)[];
  secretNames: () => readonly string[];
  selfImages: () => readonly string[];
  selfPids: () => readonly number[];
  approvals: () => { request(r: { runId: string; private: boolean; toolCallId: string; tool: string; args: Record<string, unknown> }): Promise<{ id: string }>; decide(id: string, d: 'allow' | 'decline', via: string): Promise<unknown> };
  onWaitingOwner: (runId: string) => void;
  /** The waiting for the window of Windows starts (a time) or ends (null): the owner is told. */
  onUacWait: (until: number | null) => void;
  /** The agent of Magnus is about to stop for the restart; returns the task of the run. */
  activeTask: () => { task: string; steps: string[] } | undefined;
  /** Sessions end: the run stops and the chat is told. */
  onSessionEnded: (why: SessionEnd, text: string) => void;
  onChange: (panel: AutomatPanel) => void;
  releaseLock: () => void;
  takeLock: () => void;
  quit: () => void;
  host?: ProcessHost;
  now?: () => number;
  /** The tools of the later stages. */
  extras?: () => Pick<ComputerDeps, 'screen' | 'delegate' | 'playbooks'>;
  screenPanel?: () => AutomatPanel['screen'];
  /** The packaged app says it was built with the fuses on (a mark that the build puts into package.json). */
  buildHardened?: () => boolean;
  /** What only Electron and the screen helper have, for the ready-made scripts (stage 12). Without it the quick tools say "not available". */
  quick?: Pick<QuickDeps, 'openExternal' | 'openPath' | 'windows' | 'foreground' | 'download'>;
  /** The switch "Авто" is on. */
  relaxed?: () => boolean;
}) {
  const host = o.host ?? realProcessHost;
  const now = o.now ?? (() => Date.now());
  const shellEnv = () => buildShellEnv(o.parentEnv, { secretNames: o.secretNames(), secretValues: o.secrets() });
  const ask = createOwnerAsk({ approvals: { request: (r) => o.approvals().request(r), decide: (i, d, v) => o.approvals().decide(i, d, v) }, onWaiting: o.onWaitingOwner });
  const askOwner = (r: { tool: string; args: Record<string, unknown>; timeoutMs?: number }) => ask.ask({ runId: 'automat', private: false, ...r });

  let steps: AutomatStep[] = [];
  let notes: string[] = [];
  let apps: AppEntry[] = [];
  let snapshots: SnapshotRow[] = [];
  let elevated = false;
  let uacWaitUntil: number | null = null;
  let checkpointData: CheckpointData | undefined;
  let installWritable: boolean | null = null;
  const changed = () => {
    try {
      o.onChange(panel());
    } catch {
      // the window may be gone
    }
  };
  const setUac = (until: number | null) => {
    uacWaitUntil = until;
    o.onUacWait(until);
    changed();
  };

  const automat = createAutomatService({
    store: o.store,
    actionLog: o.actionLog,
    now,
    isStopped: o.isStopped,
    level3: () => o.access().level === 3,
    writeOn: o.writeOn,
    askOwner,
    onChange: changed,
    onEnded: (why) => o.onSessionEnded(why, END_TEXT[why]),
  });

  const shell = createShell({
    host,
    env: shellEnv,
    isCwdAllowed: (cwd) => computer.folderAllowed(cwd),
  });

  const claude = createClaudeCode({
    host,
    env: shellEnv,
    settingsFile: path.join(o.dataDir, 'claude-code-settings.json'),
    writeSettings: (p, t) => {
      mkdirSync(path.dirname(p), { recursive: true });
      writeFileSync(p, t, 'utf8');
    },
    denyPaths: () => {
      const z = o.zones();
      return [...new Set([...(z.hardBoundaries ?? []), ...z.protectedPaths, ...[o.installDir]])];
    },
    mode: () => automat.settings().claudeMode,
  });

  const workFolders = () => {
    const s = automat.settings();
    return [s.workDir, ...s.snapshotDirs].filter((f) => computer.folderAllowed(f));
  };
  const snaps = createSnapshots({
    host,
    dataDir: o.dataDir,
    folders: workFolders,
    env: shellEnv,
    now,
    load: async () => JSON.parse((await o.store.getRaw(SNAPSHOTS_KEY)) ?? '[]') as SnapshotRow[],
    save: async (l) => {
      snapshots = l;
      await o.store.setRaw(SNAPSHOTS_KEY, JSON.stringify(l));
    },
    exists: (p) => existsSync(p),
    mkdir: (p) => void mkdirSync(p, { recursive: true }),
  });

  const pendingFile = path.join(o.dataDir, 'elevate-pending.json');
  const readyFile = path.join(o.dataDir, 'elevate-ready.json');
  const files: HandshakeFiles = {
    writePending: (nonce) => writeFileSync(pendingFile, JSON.stringify({ nonce, at: now() }), 'utf8'),
    readReady() {
      try {
        return JSON.parse(readFileSync(readyFile, 'utf8')) as { nonce: string };
      } catch {
        return undefined;
      }
    },
    clear() {
      for (const f of [pendingFile, readyFile]) {
        try {
          unlinkSync(f);
        } catch {
          // nothing to remove
        }
      }
    },
  };
  const ckptStore = { getRaw: (k: string) => o.store.getRaw(k).then((v) => (v === '' ? undefined : v)), setRaw: o.store.setRaw, deleteRaw: (k: string) => o.store.setRaw(k, '') };
  const installIo = { write: (p: string) => writeFileSync(p, ''), remove: (p: string) => unlinkSync(p) };

  const restart = createElevatedRestart({
    host,
    exePath: o.exePath,
    files,
    newNonce: () => randomUUID(),
    env: () => o.parentEnv,
    waitMs: () => automat.settings().adminWaitSec * 1000,
    now,
    sleep,
    isElevated: () => elevated,
    installWritable: () => (installWritable = checkInstallWritable(o.installDir, installIo)),
    unsafeAccepted: async () => (await o.store.getRaw(UNSAFE_KEY).catch(() => undefined)) === o.installDir.toLowerCase(),
    acceptUnsafe: () => o.store.setRaw(UNSAFE_KEY, o.installDir.toLowerCase()),
    askOwner,
    writeCheckpoint: async (nonce) => {
      const t = o.activeTask();
      const a = o.access();
      const session = automat.snapshot();
      if (t === undefined && session === undefined) return;
      await writeCheckpoint(ckptStore, { task: t?.task ?? '', steps: t?.steps ?? [], session, automat: session !== undefined, ...(a.level === 3 ? { level3: { ...(a.until !== undefined ? { until: a.until } : {}), ...(a.unlimited ? { unlimited: true } : {}) } } : {}) }, now(), nonce);
    },
    dropCheckpoint: () => dropCheckpoint(ckptStore),
    releaseLock: o.releaseLock,
    takeLock: o.takeLock,
    quit: o.quit,
    onWait: setUac,
    isStopped: o.isStopped,
  });

  const limiter = createAdminLimiter({ now, retryMin: () => automat.settings().adminRetryMin });

  const discoverNow = async (): Promise<void> => {
    const found = await discoverApps(host, shellEnv());
    if (found.length === 0) return; // a failed look keeps the list we have
    const custom = apps.filter((a) => a.custom === true);
    apps = [...custom, ...found.filter((f) => !custom.some((c) => c.name.toLowerCase() === f.name.toLowerCase()))];
    await o.store.setRaw(APPS_KEY, JSON.stringify(apps));
    changed();
  };
  const quickHost = o.quick;
  const quick = quickHost
    ? createQuickActions({
        ...quickHost,
        apps: () => apps,
        rediscover: discoverNow,
        spawn: (command, args, label) => shell.adopt(host.spawn({ command, args, env: shellEnv(), visible: true }), label).pid ?? undefined,
        pathAllowed: (target) => computer.folderAllowed(target),
        input: async (tool, args, msg) => {
          const screen = o.extras?.().screen;
          if (!screen) return { ok: false, text: 'Управление экраном недоступно.' };
          const r = await screen.call({ ...msg, tool, args }, args, !msg.localOnly);
          return { ok: r.ok, text: r.text };
        },
        sleep,
        now,
        winget: async (args) => {
          const r = await host.runFixed('winget', args, { timeoutMs: 15 * 60_000, env: shellEnv() });
          return { code: r.code, output: `${r.stdout}\n${r.stderr}` };
        },
      })
    : undefined;

  const computer = createComputerService({
    host,
    shell,
    zones: o.zones,
    env: shellEnv,
    actionLog: o.actionLog,
    isStopped: o.isStopped,
    access: o.access,
    writeOn: o.writeOn,
    readOn: o.readOn,
    automat: {
      active: () => automat.active(),
      spend: (w) => automat.spend(w),
      settings: () => automat.settings(),
      note(step) {
        steps = [...steps, step].slice(-MAX_STEPS);
      },
    },
    askOwner: ask.ask,
    secrets: o.secrets,
    secretNames: o.secretNames,
    isElevated: () => elevated,
    admin: {
      limiter,
      run: (a) => runElevated({ host, fs: adminFs(host), dir: path.join(o.dataDir, 'admin-run', randomUUID()), command: a.command, ...(a.cwd !== undefined ? { cwd: a.cwd } : {}), waitMs: automat.settings().adminWaitSec * 1000, runMs: (a.timeoutSec ?? 120) * 1000, now, sleep, env: shellEnv(), onWait: setUac, stopped: o.isStopped }),
      restart: () => (o.packaged ? restart.restart() : Promise.resolve({ ok: false as const, denied: 'cancelled' as const })),
    },
    claude,
    apps: { list: () => apps },
    snapshots: snaps,
    mkdir: (d) => void mkdirSync(d, { recursive: true }),
    onChange: changed,
    selfImages: o.selfImages,
    selfPids: o.selfPids,
    readScript(p) {
      let st;
      try {
        st = statSync(p);
      } catch {
        return undefined; // no such file: the command fails by itself
      }
      if (!st.isFile()) return undefined;
      if (st.size > MAX_SCRIPT) return null; // a script that cannot be read through is not run (F10)
      try {
        return decodeScript(readFileSync(p));
      } catch {
        return null;
      }
    },
    note: (text) => {
      notes = [...notes, text].slice(-MAX_NOTES);
      changed();
    },
    now,
    ...(quick ? { quick } : {}),
    relaxed: () => o.relaxed?.() === true,
    get screen() {
      return o.extras?.().screen;
    },
    get delegate() {
      return o.extras?.().delegate;
    },
    get playbooks() {
      return o.extras?.().playbooks;
    },
  } as ComputerDeps);

  function panel(): AutomatPanel {
    return {
      ...automat.panelPart(),
      steps,
      processes: shell.list(),
      apps,
      snapshots,
      notes,
      elevated,
      uacWaitUntil,
      checkpointTask: checkpointData?.task ?? null,
      level3: o.access().level === 3,
      installWritable,
      buildHardened: o.buildHardened?.() === true,
      screen: o.screenPanel?.() ?? { controlling: false, paused: '', lastShot: 0, windows: [], ocr: '' },
    };
  }

  return {
    ask,
    automat,
    shell,
    claude,
    computer,
    panel,
    call: (msg: Parameters<typeof computer.call>[0]): Promise<ComputerOutcome> => computer.call(msg),
    limiter,
    isElevated: () => elevated,
    async load(): Promise<void> {
      await automat.load();
      try {
        apps = JSON.parse((await o.store.getRaw(APPS_KEY)) ?? '[]') as AppEntry[];
      } catch {
        apps = [];
      }
      snapshots = await snaps.list();
      // only `fltmc` run as administrator ends with code 0; a plain process gets "access denied"
      const f = await host.runFixed('fltmc', [], { timeoutMs: 5000 });
      elevated = f.code === 0;
      if (o.installDir !== '') installWritable = checkInstallWritable(o.installDir, installIo);
      let token: string | undefined;
      if (elevated) {
        try {
          const p = JSON.parse(readFileSync(pendingFile, 'utf8')) as { nonce: string; at: number };
          if (now() - p.at <= PENDING_FRESH_MS) {
            token = p.nonce;
            writeFileSync(readyFile, JSON.stringify({ nonce: p.nonce }), 'utf8');
          }
        } catch {
          // an elevated start by hand: nobody waits for an answer
        }
      }
      // F4: the nonce is taken before the answer is written (the old instance clears the pending file after it sees the answer)
      checkpointData = await readCheckpoint(ckptStore, now(), { elevated, token });
      changed();
    },
    /** A checkpoint of a session of "Автомат" goes on by itself: it is taken here at once. Any other stays for the question on the tab. */
    takeCheckpointForRestore(): CheckpointData | undefined {
      return checkpointData?.automat === true ? this.takeCheckpoint() : undefined;
    },
    /** A checkpoint that passed its checks: what the new instance does with it is up to `index.ts`. */
    takeCheckpoint(): CheckpointData | undefined {
      const c = checkpointData;
      checkpointData = undefined;
      changed();
      return c;
    },
    async discover(): Promise<void> {
      const found = await discoverApps(host, shellEnv());
      const custom = apps.filter((a) => a.custom === true);
      apps = [...custom, ...found.filter((f) => !custom.some((c) => c.name.toLowerCase() === f.name.toLowerCase()))];
      await o.store.setRaw(APPS_KEY, JSON.stringify(apps));
      changed();
    },
    /** The switch "Авто" turned the session on: the list of programs is looked up again in the background. */
    startedDirect(): void {
      void discoverNow().catch(() => undefined); // every time: a program installed yesterday and a new shortcut of the desktop are found
      changed();
    },
    async setApps(list: AppEntry[]): Promise<void> {
      apps = list;
      await o.store.setRaw(APPS_KEY, JSON.stringify(apps));
      o.actionLog.append({ tool: 'setting:automat_apps', args: { count: list.length }, decision: 'auto', result: 'changed' });
      changed();
    },
    async setSettings(patch: Partial<Omit<AutomatSettings, 'noAsk'>>): Promise<void> {
      const next = automatSettingsSchema.parse({ ...automat.settings(), ...patch });
      for (const folder of [next.workDir, ...next.snapshotDirs]) if (!path.win32.isAbsolute(folder) || !computer.folderAllowed(folder)) throw new Error('Эту папку нельзя использовать: она внутри папок Магнуса или путь неверный.');
      await automat.setSettings(patch);
    },
    setNoAsk: (c: DangerCategory, v: boolean) => automat.setNoAsk(c, v),
    async start(): Promise<{ ok: boolean; text?: string }> {
      const r = await automat.start();
      if (!r.ok) return r;
      void snaps.make('перед сеансом Автомата').then((s) => void (snapshots = s.ok ? snapshots : snapshots)).then(changed).catch(() => undefined);
      if (apps.length === 0) void this.discover().catch(() => undefined);
      return { ok: true };
    },
    makeSnapshot: (label: string) => snaps.make(label).finally(changed),
    rollback: (folder: string, id: string) => snaps.rollback(folder, id),
    async stopProcess(id: string): Promise<void> {
      await shell.stop(id);
      changed();
    },
    /** The button "Перезапустить от администратора" of the tab. */
    async restartByOwner(): Promise<{ ok: boolean; text?: string }> {
      if (!o.packaged) return { ok: false, text: 'Перезапуск от администратора работает только в установленной версии.' };
      const answer = await askOwner({ tool: 'automat_restart', args: {} });
      if (answer !== 'allow') return { ok: false, text: 'Перезапуск отменён.' };
      limiter.ownerAsked();
      const r = await restart.restart();
      return r.ok ? { ok: true } : { ok: false, text: 'Магнус не перезапущен: окно Windows не подтверждено. Работа продолжается без прав администратора.' };
    },
    /** "Остановить всё". */
    async stopAll(): Promise<void> {
      automat.stop('kill');
      await Promise.all([shell.stopAll(), claude.stopAll()]);
      changed();
    },
    /** The owner sent a new request: the rule of the minute starts again. */
    ownerRequest: () => limiter.ownerAsked(),
    refresh: changed,
  };
}

export type ComputerStack = ReturnType<typeof createComputerStack>;
