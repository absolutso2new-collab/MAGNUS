/**
 * Electron main process: windows, tray, IPC. The agent runs in a separate utility process (src/app/agent).
 */
import { randomUUID } from 'node:crypto';
import { createLoopbackGuardFetch } from '../../core/host-guard.js';
import { homedir, tmpdir, totalmem } from 'node:os';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, nativeImage, net, Notification, protocol, safeStorage, session, shell, Tray, utilityProcess } from 'electron';
import { loadConfig } from '../../config/providers.js';
import { createAppLogger } from '../../core/app-log.js';
import { PROXY_KEY_NAME } from '../../core/proxy.js';
import { makeProxyFetch } from '../../core/proxy-fetch.js';
import { createActionLog } from '../../security/action-log.js';
import { defaultZoneConfig } from '../../security/zones.js';
import { createChainKeyStore, createEnvKeyStore, createKeyringStore } from '../../security/key-store.js';
import { CH } from '../shared/channels.js';
import { level3DurationFromEnv, type AccessState } from '../shared/access.js';
import type { ApprovalSnapshot } from '../shared/approval.js';
import type { AppState, ChatEvent } from '../shared/chat.js';
import { createAgentClient, createSpawner, type AgentProcessLike } from './agent-client.js';
import { createKeyBroker } from './key-broker.js';
import { checkLocalModel } from './local-model-check.js';
import { ollamaStartEnv } from './child-env.js';
import { createModelDiscovery } from './model-discovery.js';
import { brokerInitSecrets } from '../shared/key-broker.js';
import { hashSecret } from '../../security/secret-filter.js';
import { createComputerStack, type ComputerStack } from './computer/stack.js';
import { createAutoMode, type AutoMode } from './computer/auto-mode.js';
import { downloadFile } from './computer/download.js';
import type { WinInfo } from './screen/window-guard.js';
import { realProcessHost } from './computer/process-host.js';
import { buildShellEnv } from './computer/shell-env.js';
import { createHelper, HELPER_SCRIPT, HELPER_SHA256 } from './screen/helper.js';
import { createScreenService } from './screen/screen-service.js';
import { captureRegion, readMonitors } from './screen/electron-capture.js';
import { createOverlay } from './screen/overlay.js';
import { monitorAt } from './screen/coords.js';
import { modelSeesImages } from '../shared/vision.js';
import { DEFAULT_AUTOMAT_SETTINGS } from '../shared/computer.js';
import { buildComputerPreview, isComputerRequest } from './computer/preview.js';
import { automatRunLimits } from '../../security/limits.js';
import { registerAccessIpc } from './access-ipc.js';
import { createTaintService } from './taint-service.js';
import { registerTaintIpc } from './taint-ipc.js';
import { createAutostartService } from './autostart-service.js';
import { createModelSetService } from './model-set-service.js';
import { createBrowserProfileService, type ProfileSession } from './browser/profile-service.js';
import { createProfileStore } from './browser/profile-store.js';
import { createLoginWindow } from './browser/login-window.js';
import { createLocalModelService } from './local-model-service.js';
import { createLocalVision } from './vision-local.js';
import { createAttachments } from './attachments.js';
import { renderPdfPages } from './pdf-render.js';
import { shrinkPicture } from './shrink-picture.js';
import { parseMessengerRequest } from '../shared/messenger-request.js';
import { resolveAttachment } from './attachment-asset.js';
import { autoConnectLocal } from './local-auto.js';
import { detectHardware } from './hardware.js';
import { createSetupService, type SetupService } from './setup-service.js';
import { contextWindowOf } from '../shared/context-gauge.js';
import { createVoiceService } from './voice-service.js';
import { createVoiceKeysService } from './voice-keys.js';
import { OWN_KEY_PROVIDER_IDS } from '../shared/voice-providers.js';
import { createVoiceGuard } from './voice-guard.js';
import { createSttService } from './voice-stt.js';
import { createTtsService } from './voice-tts.js';
import { createVoiceDebug } from './voice-debug.js';
import { createTimingLog } from './voice-timing.js';
import { createWhisperAdapterFor } from './voice-adapter.js';
import { installVoicePermissions } from './voice-permission.js';
import { resolveRuntimeRoots, protectCodeRoot } from './runtime-paths.js';
import { createAccessService } from './access-service.js';
import { registerApprovalIpc } from './approval-ipc.js';
import { buildApprovalPreview } from './approval-preview.js';
import { createApprovalService } from './approval-service.js';
import { openApprovalStore } from './approval-store.js';
import { APP_ORIGIN, APP_SCHEME, installAppProtocol } from './app-protocol.js';
import { createChatService } from './chat-service.js';
import { createConsentService } from './consent-service.js';
import { probeRefusal } from './probe-gate.js';
import { createKeyWithholder } from './key-withhold.js';
import { createModelChoiceService } from './model-choice-service.js';
import { probeProvider, probeToolCall } from './provider-probe.js';
import { createUsageService } from './usage-service.js';
import { createDialogBoundary } from './dialog-boundary.js';
import { unusableProviders } from './provider-availability.js';
import { presetById } from '../../config/provider-presets.js';
import { runConnectionProbe } from './connection-probe.js';
import { createConnectionsService, type ConnectionsService } from './connections-service.js';
import { pickConfigEnv } from './child-env.js';
import { applyCsp, buildCsp } from './csp.js';
import { openHistoryStore } from './history-store.js';
import { createMemoryService } from './memory-service.js';
import { createPlaybookService } from './playbooks.js';
import { createDelegate } from './computer/delegate.js';
import { createProposalService, openProposalStore, type ProposalService } from './memory-proposals.js';
import { createBrowserService } from './browser/browser-service.js';
import { createElectronDriver } from './browser/electron-driver.js';
import { cachingResolver, systemResolver } from './browser/resolver.js';
import { browserArgsSchemas, isBrowserInputTool, type BrowserCallMessage } from '../shared/browser.js';
import { openMemoryStore } from './memory-store.js';
import { createKillService, type KillService } from './kill-service.js';
import { createLogService } from './log-service.js';
import { createLimitsService, type LimitsService } from './limits-service.js';
import { createPermissionService, type PermissionService } from './permission-service.js';
import { registerIpc } from './ipc.js';
import { createMcpManager, type McpManager } from './mcp/manager.js';
import { launch as launchMcpProcess } from './mcp/process.js';
import { buildMcpApprovalPreview } from './mcp/approval-preview.js';
import { createLifecycle } from './lifecycle.js';
import { shutdownOllama } from './ollama-shutdown.js';
import { assertSafeLaunch, devServerUrlOf, isDevMode } from './launch-guard.js';
import { hardenSession, hardenWebContents } from './navigation.js';
import { readAgentSecrets, secretsToScrub } from './secrets.js';
import { openSettingsStore, type SettingsStore } from './settings-store.js';
import { ensureSingleInstance } from './single-instance.js';
import { buildTrayTemplate } from './tray-menu.js';
import { nextZoomLevel, parseZoomLevel, zoomAction } from './zoom-keys.js';
import { createAccessWindowOptions, createApprovalWindowOptions, createMainWindowOptions } from './web-preferences.js';

// The dev server URL is set by `electron-vite dev` only; a normal run never has it.
const devServerUrl = devServerUrlOf(process.env, app.isPackaged); // only a local dev server counts
const isDev = devServerUrl !== undefined;
const devToolsAllowed = isDevMode(process.env, app.isPackaged);

// Development: the code and the data are the project folder. Installed: the code is resources\app.asar (read only), the data is userData.
const roots = resolveRuntimeRoots({ isPackaged: app.isPackaged, appPath: app.getAppPath(), userData: app.getPath('userData') });
const codeRoot = roots.codeRoot;
const appRoot = roots.dataRoot; // the project root of the zones, the sandbox, the logs and the data
const zonesNow = () => protectCodeRoot(defaultZoneConfig(appRoot), roots);
const paths = {
  preload: path.join(codeRoot, 'out', 'preload', 'index.cjs'),
  approvalPreload: path.join(codeRoot, 'out', 'preload', 'approval.cjs'),
  accessPreload: path.join(codeRoot, 'out', 'preload', 'access.cjs'),
  sandbox: path.join(appRoot, 'sandbox'),
  backups: path.join(appRoot, 'logs', 'backups'),
  renderer: path.join(codeRoot, 'out', 'renderer'),
  agent: path.join(codeRoot, 'out', 'main', 'agent.js'),
  windowIcon: path.join(codeRoot, 'assets', 'icon.ico'),
  trayIcon: path.join(codeRoot, 'assets', 'icon-tray.png'),
  logs: path.join(appRoot, 'logs'),
  history: path.join(appRoot, 'data', 'state.db'),
};

// one array, changed in place: the loggers keep a reference to it. Declared before the first logger on purpose.
const scrubList: string[] = [];
const mainLog = createAppLogger({ dir: paths.logs, secrets: scrubList });

// First thing: a normal run refuses debugging switches (only an explicit dev mode may use them).
const launchIsSafe = assertSafeLaunch({ argv: process.argv, env: process.env, log: mainLog, exit: (code) => app.exit(code), isPackaged: app.isPackaged });

// Must be called before the app is ready.
protocol.registerSchemesAsPrivileged([{ scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

let mainWindow: BrowserWindow | null = null;
const ZOOM_KEY = 'ui_zoom_level';
let zoomLevel = 0;
let zoomSettings: Pick<SettingsStore, 'getRaw' | 'setRaw'> | undefined;
let approvalWindow: BrowserWindow | null = null;
let accessWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
let handingOver = false;
let shutdownStarted = false;
let shutdownDone = false;
let shutdownHandler: ((opts: { stopOllama: boolean }) => Promise<void>) | undefined;
let approvalSnapshot: ApprovalSnapshot = { views: [], now: 0 };

/** Secrets of this session: read from the environment / keyring; only ever sent to the agent process in memory. */
const envKeys = createEnvKeyStore();
const keyringKeys = createKeyringStore();
const keys = createChainKeyStore([envKeys, keyringKeys]);
/** Set in start(). Until it is there no key of a provider that needs the owner's consent is given to anyone. */
/** The cloud providers that are in use now (key, consent, model), in the config order: the base of the order when the owner saved none. */
let usableCloudIds: string[] = [];
let usableCloudModels: { id: string; model: string }[] = [];
/** The lists of model names from the last good checks (memory only): the choice of a model is made from them. */
const probeLists: Record<string, string[]> = {};
let modelChoiceRef: ReturnType<typeof createModelChoiceService> | undefined;
/** The non-secret settings of the agent: the model the owner chose, and the environment on top (the environment is stronger). */
const configEnv = (): Record<string, string> => ({ ...(modelChoiceRef?.env() ?? {}), ...(localModelRef?.env() ?? {}), ...pickConfigEnv(process.env) });
let localModelRef: ReturnType<typeof createLocalModelService> | undefined;
let consentRef: ReturnType<typeof createConsentService> | undefined;
const withholdKey = createKeyWithholder(() => consentRef);
/** What the agent (and the live check) may hold: a key without the owner's consent stays in main. */
const readSecrets = () => readAgentSecrets(keys, mainLog, { withhold: withholdKey });
/** Every secret the app knows, consent or not: for the log scrubbers and for telling "no key" from "no consent". */
const readAllSecrets = () => readAgentSecrets(keys, mainLog);
/** Strings cut out of logs and error text. It only grows during a session: a replaced key may still be held by the running agent. */
const retainedSecrets = new Set<string>();
const refreshScrubList = (extra: readonly string[] = []) => {
  for (const s of [...secretsToScrub(readAllSecrets()), ...extra]) if (s) retainedSecrets.add(s);
  scrubList.splice(0, scrubList.length, ...retainedSecrets);
};
const actionLog = createActionLog({ file: path.join(paths.logs, 'actions.jsonl'), secrets: scrubList });

/** What every run and every change of access tells the agent: the level from the access service, and the session of "Автомат" on top of it. */
const accessForAgent = () => {
  const a = accessRef?.runAccess() ?? { level: 1 as const, folders: [] as string[] };
  return a.level === 3 && computerRef?.automat.active() === true ? { ...a, automat: true } : a;
};

const scrubbedLog = {
  info: (msg: string, f?: Record<string, unknown>) => mainLog.info(msg, f),
  warn: (msg: string, f?: Record<string, unknown>) => mainLog.warn(msg, f),
  error: (msg: string, f?: Record<string, unknown>) => mainLog.error(msg, f),
};

const sendToWindow = (channel: string, payload: unknown) => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
};

/** Set in start(). Until then (and if it is missing) the agent gets nothing: everything off. */
let permissionService: PermissionService | undefined;
/** Set in start(). The kill switch: hotkey, tray item, buttons. */
let killService: KillService | undefined;
/** Set in start(). The agent reports provider cooldowns to it. */
let limitsService: LimitsService | undefined;
/** Set in start(). Told about every change of the chat state, to apply new keys when it is safe. */
let connectionsService: ConnectionsService | undefined;

let brokerProxy: { url: string; fetch: typeof fetch } | undefined;
const brokerGeminiFetch: typeof fetch = (input, init) => {
  const url = readSecrets()[PROXY_KEY_NAME];
  if (!url) return fetch(input, init);
  if (brokerProxy?.url !== url) brokerProxy = { url, fetch: makeProxyFetch(url) };
  return brokerProxy.fetch(input, init);
};

// The agent process. The flags come from the Read / Write / Cloud switches; every write also goes through the approval window.
const keyBroker = createKeyBroker({
  readSecrets,
  // Gemini may need the proxy; the guard of the broker limits every provider to its own host
  fetchFor: (provider) => (provider === 'gemini' ? brokerGeminiFetch : (input, init) => fetch(input, init)),
  known: () => scrubList,
  log: scrubbedLog,
});
const agentClient = createAgentClient({
  spawn: createSpawner({
    fork: (entry, args, options) => utilityProcess.fork(entry, args, options) as unknown as AgentProcessLike,
    entryPath: paths.agent,
    parentEnv: process.env,
  }),
  buildInit: () => ({
    type: 'init',
    projectRoot: appRoot,
    ...(roots.packaged ? { codeRoot } : {}),
    env: configEnv(),
    // the keys stay here: the agent gets placeholders and sends every model request back through the broker
    secrets: brokerInitSecrets(readSecrets()),
    broker: true,
    secretHashes: [...retainedSecrets].filter((s) => s.length >= 8).slice(0, 100).map(hashSecret),
    permissions: { readFiles: permissionService?.agentFlags().readFiles ?? false, writeFiles: permissionService?.agentFlags().writeFiles ?? false },
    cloud: permissionService?.agentFlags().cloud ?? false,
  }),
  log: scrubbedLog,
  secrets: () => scrubList,
  onProviders: (list) => limitsService?.reportProviders(list),
  onLateEvent: (runId, event) => chat?.lateEvent(runId, event), // a mark that comes after the run ended is still kept (audit N4)
  // the agent process asks for an MCP tool: main decides everything (list, class, permissions, level, local-only, approval, schema)
  onMcpCall: (msg) => (mcpRef ? mcpRef.call(msg) : Promise.resolve({ ok: false, text: 'MCP недоступен.' })),
  // the agent process asks for a tool of the browser or for a suggested note: main decides everything
  onBrowserCall: (msg) => (browserCallRef ? browserCallRef(msg) : Promise.resolve({ ok: false, text: 'Браузер недоступен.' })),
  onComputerCall: (msg) => (computerRef ? computerRef.call(msg) : Promise.resolve({ ok: false, text: 'Инструмент недоступен.' })),
  broker: keyBroker,
});
/** Set in start(). */
let browserProfileRef: ReturnType<typeof createBrowserProfileService> | undefined;
let loginWindowRef: ReturnType<typeof createLoginWindow> | undefined;
let modelSetRef: ReturnType<typeof createModelSetService> | undefined;
let browserCallRef: ((msg: BrowserCallMessage) => Promise<{ ok: boolean; text: string; image?: string }>) | undefined;
/** Set in start(). */
let mcpRef: McpManager | undefined;
/** Set in start(). The terminal, programs, administrator rights, the session of "Автомат". */
let computerRef: ComputerStack | undefined;
/** Set in start(). The one switch "Авто" (stage 12). */
let autoRef: AutoMode | undefined;

let setupRef: SetupService | undefined;
let chat: ReturnType<typeof createChatService>;
/** Set in start(). The access level and chosen folders; the chat reads it at every send. */
let accessRef: ReturnType<typeof createAccessService> | undefined;
/** The once-a-second tick that ends level 3 after its hour (the timer lives here, in main). */
let accessTimer: ReturnType<typeof setInterval> | undefined;
const doQuit = () => app.quit();
const lifecycle = createLifecycle({
  isAgentBusy: () => chat !== undefined && chat.state().phase !== 'idle',
  confirmQuit: async () => {
    const { response } = await dialog.showMessageBox({
      type: 'warning',
      title: 'M.A.G.N.U.S',
      message: 'Агент сейчас выполняет задачу. Выйти и прервать её?',
      buttons: ['Не выходить', 'Выйти'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    return response === 1;
  },
  quit: () => {
    if (!shutdownDone && shutdownHandler) {
      if (!shutdownStarted) {
        shutdownStarted = true;
        void shutdownHandler({ stopOllama: !handingOver })
          .catch(() => undefined)
          .finally(() => {
            shutdownDone = true;
            doQuit();
          });
      }
      return;
    }
    doQuit();
  },
  onQuit: () => {
    tray?.destroy();
    tray = null;
  },
});

const mainVisible = () => mainWindow !== null && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized();

/** The approval window: created once, hidden (not closed) while nothing waits; the same security values as the main window. */
function ensureApprovalWindow(): BrowserWindow {
  if (approvalWindow && !approvalWindow.isDestroyed()) return approvalWindow;
  const win = new BrowserWindow(createApprovalWindowOptions({ preloadPath: paths.approvalPreload, iconPath: paths.windowIcon, devTools: devToolsAllowed }));
  approvalWindow = win;
  win.setContentProtection(true); // F2: the code in this window cannot be captured by a program (black in screenshots and recordings)
  hardenWebContents(win.webContents, { onExternalLink: () => undefined }); // no links out of the approval window
  // closing the window is not a decision: the requests stay and time out by themselves
  win.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      win.hide();
    }
  });
  win.on('closed', () => {
    approvalWindow = null;
  });
  win.webContents.on('did-finish-load', () => win.webContents.send(CH.approvalEvent, approvalSnapshot));
  void win.loadURL(isDev ? `${devServerUrl}/approval.html` : `${APP_ORIGIN}/approval.html`);
  return win;
}

function showApprovalWindow(): void {
  const win = ensureApprovalWindow();
  win.webContents.send(CH.approvalEvent, approvalSnapshot);
  win.show();
  win.moveTop();
}

/** The access window: created once, hidden (not closed) when the owner closes it; the same security values as the other windows. */
function ensureAccessWindow(): BrowserWindow {
  if (accessWindow && !accessWindow.isDestroyed()) return accessWindow;
  const win = new BrowserWindow(createAccessWindowOptions({ preloadPath: paths.accessPreload, iconPath: paths.windowIcon, devTools: devToolsAllowed }));
  accessWindow = win;
  win.setContentProtection(true); // F2: same as the approval window
  hardenWebContents(win.webContents, { onExternalLink: () => undefined }); // no links out of the access window
  win.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      win.hide();
    }
  });
  win.on('closed', () => {
    accessWindow = null;
  });
  void win.loadURL(isDev ? `${devServerUrl}/access.html` : `${APP_ORIGIN}/access.html`);
  return win;
}

function showAccessWindow(): void {
  const win = ensureAccessWindow();
  win.show();
  win.moveTop();
}

/** The system folder dialog. Opened here, by main, on the access window: the path comes from the owner's choice, never from a page. */
async function pickAccessFolder(): Promise<string | undefined> {
  const win = ensureAccessWindow();
  const { canceled, filePaths } = await dialog.showOpenDialog(win, { title: 'Выберите папку для доступа агента', properties: ['openDirectory'] });
  return canceled ? undefined : filePaths[0];
}

function rebuildTrayMenu(): void {
  tray?.setContextMenu(
    Menu.buildFromTemplate(
      buildTrayTemplate({
        waiting: approvalSnapshot.views.length,
        stopped: killService?.state().stopped ?? false,
        handlers: {
          open: showWindow,
          showApproval: showApprovalWindow,
          kill: (source) => void killService?.kill(source).catch((e) => mainLog.error('kill switch failed', { error: e instanceof Error ? e.message : String(e) })),
          resume: () => void killService?.resume('button').catch((e) => mainLog.error('resume failed', { error: e instanceof Error ? e.message : String(e) })),
          quit: () => void lifecycle.requestQuit(),
        },
      }),
    ),
  );
}

/** The kill switch closes the approval window itself: it is hidden, not destroyed, so the next request can show it again. */
function closeApprovalWindow(): void {
  if (approvalWindow && !approvalWindow.isDestroyed()) approvalWindow.hide();
}

/** What the approval service uses to reach the owner. */
const approvalUi = {
  update(snapshot: ApprovalSnapshot): void {
    approvalSnapshot = snapshot;
    if (approvalWindow && !approvalWindow.isDestroyed()) {
      approvalWindow.webContents.send(CH.approvalEvent, snapshot);
      if (snapshot.views.length === 0) approvalWindow.hide();
    }
    rebuildTrayMenu();
  },
  // the window pops up only if the app is on screen; otherwise a Windows notification is shown (see notifyUser)
  show(): void {
    if (mainVisible()) showApprovalWindow();
  },
  notifyUser(title: string, body: string): void {
    if (mainVisible() || !Notification.isSupported()) return;
    const n = new Notification({ title, body });
    n.on('click', showApprovalWindow);
    n.show();
  },
};

function showWindow(): void {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

async function confirmExternalLink(url: string): Promise<void> {
  if (!mainWindow) return;
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'question',
    title: 'Внешняя ссылка',
    message: 'Открыть ссылку во внешнем браузере?',
    detail: url,
    buttons: ['Отмена', 'Открыть'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  if (response === 1) await shell.openExternal(url);
}

function createWindow(): void {
  const win = new BrowserWindow(createMainWindowOptions({ preloadPath: paths.preload, iconPath: paths.windowIcon, devTools: devToolsAllowed }));
  mainWindow = win;
  hardenWebContents(win.webContents, { onExternalLink: (url) => void confirmExternalLink(url) });
  win.webContents.on('did-finish-load', () => win.webContents.setZoomLevel(zoomLevel));
  win.webContents.on('before-input-event', (event, input) => {
    const action = zoomAction(input);
    if (action === undefined) return;
    event.preventDefault();
    zoomLevel = nextZoomLevel(win.webContents.getZoomLevel(), action);
    win.webContents.setZoomLevel(zoomLevel);
    void zoomSettings?.setRaw(ZOOM_KEY, String(zoomLevel)).catch(() => undefined);
  });
  win.on('close', (event) => lifecycle.onWindowClose(event));
  win.on('closed', () => {
    mainWindow = null;
  });
  win.once('ready-to-show', () => win.show());
  void win.loadURL(isDev ? devServerUrl : `${APP_ORIGIN}/index.html`);
}

function createTray(): void {
  // the source PNG is large; Windows picks the size it needs from the 32 px image
  const image = nativeImage.createFromPath(paths.trayIcon).resize({ width: 32, height: 32, quality: 'best' });
  tray = new Tray(image);
  tray.setToolTip('M.A.G.N.U.S');
  rebuildTrayMenu();
  tray.on('click', showWindow);
}

async function start(): Promise<void> {
  refreshScrubList();
  const stateUrl = `file:${paths.history.replace(/\\/g, '/')}`;
  const store = await openHistoryStore({ url: stateUrl, secrets: () => scrubList });
  const settings = await openSettingsStore({ url: stateUrl, actionLog });
  // the consent for DeepSeek / OpenRouter: loaded before any key is read for the agent
  const consent = createConsentService({ settings, actionLog, onChange: () => { rebuildProviderList(); connections.secretsChanged(); } });
  await consent.load();
  consentRef = consent;
  // the model of DeepSeek / OpenRouter chosen by the owner (from the list of the last check)
  const modelChoice = createModelChoiceService({ settings, actionLog, lists: () => probeLists, onChange: () => { rebuildProviderList(); connections.secretsChanged(); } });
  await modelChoice.load();
  modelChoiceRef = modelChoice;
  // calls and tokens per provider and day, and the daily caps (numbers only)
  const usage = await createUsageService({ url: stateUrl, settings, actionLog });
  // the owner notes: written only by the owner's clicks (the agent has no tool for it), checked by the filter, never sent to the cloud unless marked
  const memoryStore = await openMemoryStore({ url: stateUrl, secrets: () => scrubList });
  // notes suggested from the internet wait in a queue for the owner; the switch for approving without asking is off until the owner turns it on
  const proposalStore = await openProposalStore({ url: stateUrl });
  let proposalSvc: ProposalService | undefined;
  let autoApproveOn = (await settings.getRaw('memory_auto_approve')) === 'true';
  const playbookSvc = createPlaybookService({ store: settings, now: () => Date.now(), known: () => scrubList, actionLog, onChange: () => void memory.panel().then((p) => sendToWindow(CH.memoryEvent, p)).catch(() => undefined) });
  const memory = createMemoryService({ playbooks: { panel: () => playbookSvc.panel() }, proposals: { list: async () => (proposalSvc ? proposalSvc.list() : []), autoApprove: () => autoApproveOn }, store: memoryStore, isStopped: () => chat?.state().phase === 'stopped', isRunning: () => chat?.state().phase === 'thinking' || chat?.state().phase === 'awaiting_approval', actionLog, log: mainLog, messages: store });
  proposalSvc = createProposalService({
    store: proposalStore,
    memory,
    isStopped: () => chat?.state().phase === 'stopped',
    autoApprove: () => autoApproveOn,
    secrets: () => scrubList,
    actionLog,
    onChange: () => void memory.panel().then((p) => sendToWindow(CH.memoryEvent, p)).catch(() => undefined),
  });
  // files made from personal data: a cloud run does not read them; only the owner (access window) clears a mark
  const taint = createTaintService({ store: settings, actionLog, log: mainLog });
  await taint.load();
  const limits = createLimitsService({
    store: settings,
    env: process.env,
    actionLog,
    onChange: (panel) => sendToWindow(CH.limitsEvent, panel),
    now: () => Date.now(),
    log: scrubbedLog,
  });
  limitsService = limits;
  await limits.load();
  // the provider list of the limits panel: built at start and again after a key or proxy change
  const rebuildProviderList = () => {
    try {
      // the configured order and models (a provider without a key is not in the list); cooldowns come from the agent later
      const secrets = readSecrets();
      const cfg = loadConfig({ ...configEnv(), ...secrets }, appRoot);
      // grey rows: no key (loadConfig skipped it) or not in MAGNUS_PROVIDER_ORDER (the environment does not allow it)
      const unusable = unusableProviders({ cfg, rawSecrets: readAllSecrets(), consent: (id) => consentRef?.allowed(id) === true });
      // a missing proxy is only a warning: Gemini works without it in some networks
      const warnings: Record<string, string> = cfg.providers.some((p) => p.id === 'gemini') && !secrets[PROXY_KEY_NAME] ? { gemini: 'Прокси не задан: Gemini может отвечать ошибкой локации' } : {};
      usableCloudIds = cfg.providers.filter((p) => p.kind === 'cloud').map((p) => p.id);
      usableCloudModels = cfg.providers.filter((p) => p.kind === 'cloud').map((p) => ({ id: p.id, model: p.model }));
      limits.setProviderList(cfg.providers.map((p) => ({ id: p.id, kind: p.kind, model: p.model })), { unusable, warnings });
    } catch (e) {
      mainLog.warn('limits: the provider list could not be built', { error: e instanceof Error ? e.message : String(e) });
    }
  };
  rebuildProviderList();
  const ollamaConfig = loadConfig({ ...pickConfigEnv(process.env) }, appRoot).ollama;
  const localModel = createLocalModelService({
    settings,
    actionLog,
    host: ollamaConfig.host,
    defaultModel: pickConfigEnv(process.env)['OLLAMA_MODEL'] ?? '', // no model unless the owner's environment names one (R1)
    tools: ollamaConfig.tools,
    fetch: createLoopbackGuardFetch(),
    isStopped: () => killService?.state().stopped ?? false,
    onChange: () => { rebuildProviderList(); connections.secretsChanged(); },
  });
  await localModel.load();
  localModelRef = localModel;
  const localVisionModel = createLocalModelService({
    settings,
    actionLog,
    host: ollamaConfig.host,
    defaultModel: '',
    key: 'ollama_vision_model',
    envKey: 'OLLAMA_VISION_MODEL',
    fetch: createLoopbackGuardFetch(),
    isStopped: () => killService?.state().stopped ?? false,
  });
  await localVisionModel.load();
  const localDescribeModel = createLocalModelService({
    settings,
    actionLog,
    host: ollamaConfig.host,
    defaultModel: '',
    key: 'ollama_describe_model',
    envKey: 'OLLAMA_DESCRIBE_MODEL',
    fetch: createLoopbackGuardFetch(),
    isStopped: () => killService?.state().stopped ?? false,
  });
  await localDescribeModel.load();
  const describeVision = createLocalVision({ host: ollamaConfig.host, model: () => localDescribeModel.chosenModel(), fetch: createLoopbackGuardFetch(), timeoutMs: 120_000 });
  // R3: the search for local models. Only 127.0.0.1 (the guard fetch refuses everything else); it connects nothing
  const discovery = createModelDiscovery({
    fetch: createLoopbackGuardFetch(),
    exists: (p) => existsSync(p),
    env: process.env,
    now: () => Date.now(),
    startProcess: (exe, args) => void realProcessHost.spawn({ command: exe, args, env: ollamaStartEnv(process.env), visible: true }),
    totalMemBytes: () => totalmem(),
    vramMb: async () => {
      const r = await realProcessHost.runFixed('nvidia-smi', ['--query-gpu=memory.total', '--format=csv,noheader,nounits'], { timeoutMs: 4000 }).catch(() => undefined);
      const n = r === undefined || r.code !== 0 ? Number.NaN : Number(r.stdout.trim().split(/\s+/)[0]);
      return Number.isFinite(n) && n > 0 ? n : undefined;
    },
  });
  const discoveryApi = {
    scan: async (force: boolean) => {
      const found = { ...(await discovery.scan(force)), advice: await discovery.advice() };
      if (force) void autoLocal();
      return found;
    },
    startOllama: () => discovery.startOllama(),
    check: (model: string) => checkLocalModel({ host: ollamaConfig.host, fetch: createLoopbackGuardFetch() }, model),
  };
  void discovery.scan().catch(() => undefined); // in the background at the start: no error, no waiting
  const modelSetService = createModelSetService({ settings, actionLog, isStopped: () => killService?.state().stopped ?? false });
  modelSetRef = modelSetService;
  chat = createChatService({
    contextWindow: (provider) => contextWindowOf(provider, ollamaConfig.numCtx),
    remember: (text) => memory.add({ text, cloudOk: false }),
    fastPath: async ({ text, private: isPrivate, runId }) => {
      if (autoRef?.isOn() !== true || !computerRef) return undefined;
      const req = parseMessengerRequest(text);
      if (!req) return undefined;
      const r = await computerRef.call({ type: 'computer_call', callId: randomUUID(), runId, tool: 'telegram_send', args: { chat: req.chat, text: req.text }, localOnly: isPrivate });
      return { ok: r.ok, text: r.text, tool: 'telegram_send' };
    },
    attachments: createAttachments({ dir: () => path.join(paths.sandbox, 'inbox'), vision: createLocalVision({ host: ollamaConfig.host, model: () => localVisionModel.chosenModel(), fetch: createLoopbackGuardFetch(), timeoutMs: 120_000 }), now: () => Date.now(), pdfPages: renderPdfPages, describe: { available: () => localDescribeModel.chosenModel() !== null, read: (b64, question) => describeVision.read(b64, question) }, shrink: shrinkPicture }),
    modelSet: async () => (await modelSetService.get()).effective,
    onNewDialog: () => modelSetService.resetDialog(),
    limits: () => (computerRef?.automat.active() ? automatRunLimits(computerRef.automat.settings(), limits.current()) : limits.current()),
    providerOrder: () => limits.runOrder(),
    access: () => accessForAgent(), // read at every send: a level change or a kill applies to the next request
    taint,
    dialog: createDialogBoundary({ settings, actionLog }),
    mcp: () => mcpRef?.promptTools() ?? { tools: [], notes: [] },
    memory,
    usage,
    cloudIds: () => usableCloudIds,
    store,
    agent: agentClient,
    voiceBrief: () => voiceRef?.wantsShortAnswers() ?? false,
    emit: (e: ChatEvent) => {
      sendToWindow(CH.chatEvent, e);
      if (e.type === 'user-message') computerRef?.ownerRequest(); // a new request of the owner: the rule of the minute starts again
      if (e.type === 'delta') voiceRef?.onDelta(e.text);
      // the answer to a voice command is spoken (voice-service decides: only voice turns, never a private one in the cloud)
      if (e.type === 'done' && e.message.role === 'assistant') void voiceRef?.onAnswer({ text: e.message.text, private: e.message.private, ok: e.message.status === 'ok' });
    },
    setState: (s: AppState) => {
      sendToWindow(CH.stateEvent, s);
      connectionsService?.onChatPhase(s.phase);
    },
    newRunId: () => randomUUID().slice(0, 8),
    log: scrubbedLog,
  });
  const autoLocal = () =>
    autoConnectLocal({
      scan: async () => ({ servers: (await discovery.scan(true)).servers, maxBillions: (await discovery.advice()).maxBillions }),
      touched: async () => (await settings.getRaw('ollama_model')) !== undefined,
      hasCloud: () => usableCloudIds.length > 0,
      chosenChat: () => localModel.chosenModel() ?? (pickConfigEnv(process.env)['OLLAMA_MODEL'] || null),
      chosenVision: () => localVisionModel.chosenModel(),
      setChat: (model) => localModel.set(model),
      setVision: (model) => localVisionModel.set(model),
      chosenDescribe: () => localDescribeModel.chosenModel(),
      setDescribe: (model) => localDescribeModel.set(model),
      notice: (text) => chat.addNotice('', text, false),
    });
  const setupService = createSetupService({
    host: ollamaConfig.host,
    fetch: createLoopbackGuardFetch(),
    scan: async (fresh) => ({ servers: (await discovery.scan(fresh)).servers }),
    hardware: () =>
      detectHardware({
        run: async (command, args) => {
          const r = await realProcessHost.runFixed(command, args, { timeoutMs: 8000 });
          return { code: r.code, stdout: r.stdout };
        },
        totalMemBytes: () => totalmem(),
      }),
    wingetOk: async () => (await realProcessHost.runFixed('winget', ['--version'], { timeoutMs: 8000, env: ollamaStartEnv(process.env) }).catch(() => undefined))?.code === 0,
    runWinget: async (args) => {
      const r = await realProcessHost.runFixed('winget', args, { timeoutMs: 15 * 60_000, env: ollamaStartEnv(process.env) });
      return { code: r.code, output: `${r.stdout}
${r.stderr}` };
    },
    startOllama: () => discovery.startOllama(),
    chosenChat: () => localModel.chosenModel() ?? (pickConfigEnv(process.env)['OLLAMA_MODEL'] || null),
    chosenVision: () => localVisionModel.chosenModel(),
    chosenDescribe: () => localDescribeModel.chosenModel(),
    setDescribe: (model) => localDescribeModel.set(model),
    setChat: (model) => localModel.set(model),
    setVision: (model) => localVisionModel.set(model),
    notice: (text) => chat.addNotice('', text, false),
    journal: (what) => actionLog.append({ tool: 'setup:install', args: { what }, decision: 'auto', result: 'ok' }),
    isStopped: () => killService?.state().stopped ?? false,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  });
  setupRef = setupService;
  for (const delay of [3000, 12_000, 30_000]) setTimeout(() => void autoLocal(), delay).unref();
  const connections = createConnectionsService({
    env: envKeys,
    keyring: keyringKeys,
    actionLog,
    scrub: refreshScrubList,
    chatPhase: () => chat.state().phase,
    agent: agentClient,
    onChange: (panel) => sendToWindow(CH.connectionsEvent, panel),
    onKeysChanged: rebuildProviderList,
    probe: {
      // "off" is off, whoever switched it: the owner's switch or the environment (audit finding 1)
      allowed: () => probeRefusal({ stopped: killService?.state().stopped === true, cloud: permissionService?.state().cloud }),
      // DeepSeek and OpenRouter have their own checks (the host guard is inside); Gemini and Groq as before
      run: (target, secrets) => {
        if (target === 'deepseek' || target === 'openrouter') {
          const preset = presetById(target)!;
          const model = modelChoice.chosen(target) ?? (preset.defaultModel === '' ? undefined : preset.defaultModel);
          return probeProvider(target, secrets[preset.keyName] ?? '', model ? { model } : {});
        }
        return runConnectionProbe(target, secrets, {}, modelChoice.chosen(target));
      },
      tool: (target, secrets, model) => probeToolCall(target, secrets[presetById(target)!.keyName] ?? '', model),
    },
    consent: (id) => consentRef?.allowed(id) === true,
    onModels: (target, models) => void (probeLists[target] = models),
    chosenModel: (target) => modelChoice.chosen(target),
    readSecrets,
    log: scrubbedLog,
  });
  connectionsService = connections;
  // only our own origin; the dev server is trusted only in a development run
  const origins = isDev ? [`${new URL(devServerUrl).protocol}//${new URL(devServerUrl).host}`] : [APP_ORIGIN];

  // The list of approval requests is ours (Mastra restores none after a restart). Whatever was waiting when the app
  // last stopped is closed first, in our list and the journal only: nothing is executed, no model is started.
  const approvalStore = await openApprovalStore({ url: stateUrl });
  // the permission service and the approval service need each other: the approval service is created right below
  let approvalsRef: ReturnType<typeof createApprovalService> | undefined;
  const permissions = createPermissionService({
    store: settings,
    env: process.env,
    actionLog,
    agent: agentClient,
    revokeWrite: async () => ((await approvalsRef?.revokeTool('write_file')) ?? 0) + ((await approvalsRef?.revokeTool('mcp_act')) ?? 0) + ((await approvalsRef?.revokeTool('browser_click')) ?? 0) + ((await approvalsRef?.revokeTool('browser_type')) ?? 0),
    onChange: (state) => sendToWindow(CH.permissionsEvent, state),
    log: scrubbedLog,
  });
  permissionService = permissions;
  await permissions.load();
  // F2: while a program of the agent may be running (level 3 now or before, a session of "Автомат", an MCP server), the click in the
  // approval and access windows is not enough: the owner types the code he sees in the picture (see security/owner-challenge.ts)
  const challengeRequired = (): boolean => autoRef?.isOn() !== true && (access.agentMayRun() || (computerRef?.automat.active() ?? false) || mcp.runningCount() > 0);
  const access = createAccessService({
    challenge: { required: () => challengeRequired() },
    store: settings,
    actionLog,
    zones: zonesNow,
    profileDir: homedir(),
    isStopped: () => killService?.state().stopped ?? false,
    now: () => Date.now(),
    monoNow: () => performance.now(), // the end of level 3 is kept on both clocks; the earlier one counts
    ...(process.env['MAGNUS_ACCESS_L3_MINUTES'] === undefined ? {} : { level3Ms: level3DurationFromEnv(process.env) }), // MAGNUS_ACCESS_L3_MINUTES (1..60) shortens the level for a live check
    onExpiring: () => {
      // shown even when the window is on screen: the owner must know the hour is nearly over. Fixed text, nothing from a model or a page.
      if (!Notification.isSupported()) return;
      const n = new Notification({ title: 'M.A.G.N.U.S', body: 'Уровень 3 закончится через 5 минут. Продлить можно только в окне доступа к файлам.' });
      n.on('click', showAccessWindow);
      n.show();
    },
    onLevelChange: (from, to) => {
      // a running agent sees the new level at once; waiting writes outside the sandbox are declined
      if (to !== 3) computerRef?.automat.levelDropped();
      agentClient.setAccess(accessForAgent());
      // below level 3 the sign-ins of the browser leave the memory and the window to sign in closes
      if (to !== 3) {
        loginWindowRef?.close();
        void browserProfileRef?.levelDropped().catch(() => undefined);
      }
      void approvalsRef?.closeOutsideSandbox('level_changed').catch((e) => mainLog.error('access: closing the writes outside the sandbox failed', { error: e instanceof Error ? e.message : String(e), from, to }));
    },
    onChange: (state: AccessState) => {
      agentClient.setAccess(accessForAgent()); // also after a renewal of level 3, which is no level change: the agent needs the new deadline
      sendToWindow(CH.accessEvent, state);
      if (accessWindow && !accessWindow.isDestroyed()) accessWindow.webContents.send(CH.accessEvent, state);
    },
    log: scrubbedLog,
  });
  accessRef = access;
  await access.load(); // the level always starts at 1; only the chosen folders are read
  accessTimer = setInterval(() => {
    access.tick();
    computerRef?.automat.tick();
    updateOverlay();
  }, 1000);
  // MCP: the owner's click is remembered here (run, call, hash of the real arguments) and used up once by the manager
  const approvedMcp = new Set<string>();
  const mcp = createMcpManager({
    store: settings,
    launcher: launchMcpProcess,
    parentEnv: process.env,
    dataDir: path.join(appRoot, 'data'),
    fileExists: (p) => existsSync(p),
    actionLog,
    log: scrubbedLog,
    isStopped: () => killService?.state().stopped === true,
    permissions: () => ({ read: permissions.state().read.value, write: permissions.state().write.value }),
    accessLevel: () => access.runAccess().level,
    consumeApproval: (runId, callId, hash) => computerRef?.automat.active() === true || approvedMcp.delete(`${runId}|${callId}|${hash}`),
    cloudSeesResults: () => access.runAccess().cloudFiles === true,
    secrets: () => scrubList,
  });
  mcpRef = mcp;
  await mcp.load();
  /** Why the agent cannot use MCP right now, in plain words (the screen shows it). */
  const mcpBlockedNow = async (): Promise<string> => {
    if (killService?.state().stopped === true) return 'Включена аварийная остановка: инструменты MCP не работают, пока вы не нажмёте «Продолжить».';
    if (!(await settings.getPrivate()) && permissions.state().cloud.value) return 'Облако включено, а «Приватно» выключено: запросы могут уйти облачной модели, поэтому MCP в них не работает. Включите «Приватно» или выключите «Облако».';
    return '';
  };
  // the browser of Magnus: its own window and session, public sites only; every click or typed text is the owner's decision
  let browserPrivateOk = (await settings.getRaw('browser_private_ok')) === 'true';
  // the sign-ins of the owner (level 3, off by default): encrypted cookies in the data folder; the window to sign in is the owner's alone
  const browserResolver = cachingResolver(systemResolver, 30_000);
  const profileStore = createProfileStore({
    dir: path.join(appRoot, 'data'),
    crypto: { isAvailable: () => safeStorage.isEncryptionAvailable(), encrypt: (t) => safeStorage.encryptString(t), decrypt: (b) => safeStorage.decryptString(b) },
  });
  const loginWindow = createLoginWindow({ resolver: browserResolver, onClosed: () => void browserProfile.endUse().catch(() => undefined) });
  const browserProfile = createBrowserProfileService({
    settings,
    actionLog,
    store: profileStore,
    session: () => session.fromPartition('magnus-profile') as unknown as ProfileSession,
    level: () => access.runAccess().level,
    isStopped: () => killService?.state().stopped === true,
    openLoginWindow: (url) => loginWindow.open(url),
    resolve: browserResolver,
    onChange: () => undefined,
  });
  await browserProfile.load();
  browserProfileRef = browserProfile;
  loginWindowRef = loginWindow;
  const browser = createBrowserService({
    driverFactory: createElectronDriver,
    profile: { use: () => browserProfile.useProfile(), begin: () => browserProfile.beginUse(), end: () => browserProfile.endUse() },
    resolver: browserResolver,
    actionLog,
    isStopped: () => killService?.state().stopped === true,
    isPrivate: () => settings.getPrivate(),
    allowInPrivate: () => browserPrivateOk,
    elevatedBlock: () => (computerRef?.isElevated() && !computerRef.automat.settings().browserWhenAdmin ? 'Магнус работает от администратора: браузер Магнуса выключен. Разрешить его можно на вкладке «Автомат».' : ''),
    accessLevel: () => access.runAccess().level,
    permissions: () => ({ read: permissions.state().read.value, write: permissions.state().write.value }),
    limits: () => ({ pages: limits.current().pages, pageChars: limits.current().pageChars }),
    consumeApproval: (runId, callId, hash) => computerRef?.automat.active() === true || approvedMcp.delete(`${runId}|${callId}|${hash}`),
    secrets: () => scrubList,
    onChange: (panel) => sendToWindow(CH.browserEvent, panel),
  });
  browserCallRef = async (msg) => {
    if (msg.tool === 'memory_propose') {
      const parsed = browserArgsSchemas.memory_propose.safeParse(msg.args);
      if (!parsed.success) return { ok: false, text: 'Аргументы заметки неверны.' };
      return proposalSvc!.propose(parsed.data);
    }
    return browser.call(msg);
  };
  const approvalAgent = {
    decideApproval(m: Parameters<typeof agentClient.decideApproval>[0]): void {
      if (computerRef?.ask.onDecision(m)) return; // asked by main for a tool of the computer: the agent process has no part in it
      if (m.decision === 'allow') {
        approvedMcp.add(`${m.runId}|${m.toolCallId}|${m.argsHash}`);
        if (approvedMcp.size > 200) approvedMcp.delete(approvedMcp.values().next().value as string);
      }
      agentClient.decideApproval(m);
    },
  };
  const approvals = createApprovalService({
    challenge: { required: () => challengeRequired() },
    toolAllowed: (tool) => (isComputerRequest(tool) ? true : tool === 'mcp_act' || isBrowserInputTool(tool) ? permissions.state().write.value : permissions.toolAllowed(tool)),
    store: approvalStore,
    actionLog,
    agent: approvalAgent,
    buildPreview: (tool, args) => {
      if (isComputerRequest(tool)) return buildComputerPreview(tool, args);
      if (tool === 'mcp_act') return buildMcpApprovalPreview(args, (q) => mcp.describe(q));
      if (isBrowserInputTool(tool)) return browser.preview(tool, args);
      const zones = zonesNow();
      return buildApprovalPreview(tool, args, { writeRoot: paths.sandbox, backupDir: paths.backups, zones, docsRoots: [path.join(codeRoot, 'docs')], access: () => access.runAccess() });
    },
    ui: approvalUi,
    notice: (runId, text, isPrivate) => chat.addNotice(runId, text, isPrivate),
    now: () => Date.now(),
    newId: () => randomUUID().slice(0, 12),
    log: scrubbedLog,
  });
  approvalsRef = approvals;
  chat.setApprovals(approvals);
  await approvals.abandonOnStart();
  approvals.start();

  let voiceRef: ReturnType<typeof createVoiceService> | undefined;
  const continueText = (task: string) => `Магнус перезапущен от администратора. Продолжи задачу: ${task}`;
  let automatWasOn = false;
  let lastShot: { at: number; jpeg: string | null } = { at: 0, jpeg: null };
  let lastCursor: { x: number; y: number } | undefined;
  const overlay = createOverlay();
  const overlayMonitor = () => {
    const monitors = readMonitors();
    return (lastCursor && monitorAt(monitors, lastCursor)) ?? monitors[0];
  };
  const updateOverlay = (): void => {
    const automat = computerRef?.automat;
    if (!automat || !automat.active()) {
      overlay.hide();
      return;
    }
    const monitor = overlayMonitor();
    if (!monitor) return;
    overlay.show(monitor, automat.panelPart().endsAt, Date.now());
  };
  const screenHelper = createHelper({ host: realProcessHost, env: () => buildShellEnv(process.env, { secretValues: scrubList }), script: HELPER_SCRIPT, expectedSha256: HELPER_SHA256, timeoutMs: 30_000 });
  const screenService = createScreenService({
    helper: screenHelper,
    capture: captureRegion,
    rules: () => ({ selfPids: [process.pid, process.ppid, ...app.getAppMetrics().map((m) => m.pid)], selfImages: [path.basename(process.execPath).toLowerCase(), 'magnus.exe'], folderTitles: [path.basename(appRoot), 'Credentials', 'Protect', 'Vault'], extraTitles: [], open: autoRef?.isOn() === true }),
    monitors: readMonitors,
    settings: () => computerRef?.automat.settings() ?? DEFAULT_AUTOMAT_SETTINGS,
    automatActive: () => computerRef?.automat.active() === true,
    spendCapture: () => computerRef?.automat.spend('capture') === true,
    spendStep: () => computerRef?.automat.spend('step') === true,
    approvalOnScreen: () => (approvalsRef?.pendingCount() ?? 0) > 0,
    killed: () => killService?.state().stopped === true,
    actionLog,
    isElevated: () => computerRef?.isElevated() === true,
    runSeesImages: () => {
      const first = limits.runOrder()?.[0];
      return first !== undefined && modelSeesImages(first, '');
    },
    onFrame: (jpeg, at) => {
      lastShot = { at, jpeg };
      computerRef?.refresh();
    },
    visionLocal: createLocalVision({ host: ollamaConfig.host, model: () => localVisionModel.chosenModel(), fetch: createLoopbackGuardFetch() }),
    onCursor: (p) => {
      lastCursor = p;
    },
    waitQuiet: true,
    stepAside: async () => {
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isMinimized() && (approvalsRef?.pendingCount() ?? 0) === 0) {
        mainWindow.minimize();
      }
    },
    now: () => Date.now(),
  });
  const delegateService = createDelegate({
    providers: () => {
      const order = limits.runOrder() ?? [];
      const rank = (id: string) => (order.includes(id) ? order.indexOf(id) : order.length);
      return [...usableCloudModels].sort((a, b) => rank(a.id) - rank(b.id));
    },
    broker: keyBroker,
    known: () => scrubList,
    actionLog,
  });
  const stack = createComputerStack({
    dataDir: path.join(appRoot, 'data'),
    buildHardened: () => {
      try {
        return roots.packaged && (JSON.parse(readFileSync(path.join(app.getAppPath(), 'package.json'), 'utf8')) as { magnusFuses?: unknown }).magnusFuses === true;
      } catch {
        return false;
      }
    },
    extras: () => ({ screen: screenService, delegate: delegateService, playbooks: { call: (tool, args, msg) => playbookSvc.agentCall(tool, args, msg) } }),
    screenPanel: () => ({ controlling: computerRef?.automat.active() === true, ...screenService.panel() }),
    installDir: roots.packaged ? path.dirname(process.execPath) : codeRoot,
    packaged: roots.packaged,
    exePath: process.execPath,
    zones: zonesNow,
    parentEnv: process.env,
    store: settings,
    actionLog,
    isStopped: () => killService?.state().stopped === true,
    access: () => access.runAccess(),
    readOn: () => permissions.state().read.value,
    writeOn: () => permissions.state().write.value,
    secrets: () => scrubList,
    secretNames: () => [],
    selfImages: () => [path.basename(process.execPath).toLowerCase(), 'magnus.exe'],
    selfPids: () => [process.pid, process.ppid, ...app.getAppMetrics().map((m) => m.pid)],
    approvals: () => approvals,
    onWaitingOwner: (runId) => chat.noteAwaitingOwner(runId),
    onUacWait: (until) => {
      if (until === null) return;
      if (Notification.isSupported()) new Notification({ title: 'M.A.G.N.U.S', body: 'Нужно подтвердить окно Windows (UAC). Его нажимаете вы.' }).show();
      void voiceRef?.sayNotice('Нужно подтвердить окно Windows.');
    },
    activeTask: () => chat.activeTask(),
    quick: {
      openExternal: (target) => shell.openExternal(target),
      openPath: (target) => shell.openPath(target),
      windows: async () => ((await screenHelper.request({ op: 'list_windows' })) as { windows?: WinInfo[] }).windows ?? [],
      foreground: async () => ((await screenHelper.request({ op: 'foreground' })) as { window?: WinInfo }).window,
      download: (url, name) => downloadFile({ url, name, dir: app.getPath('downloads'), fetch: (input, init) => fetch(input, init) }),
    },
    relaxed: () => autoRef?.isOn() === true,
    onSessionEnded: (why, text) => {
      autoRef?.sessionEnded();
      if (why !== 'restart') void chat.stop().catch(() => undefined);
      void chat.addNotice('automat', text, false).catch(() => undefined);
    },
    onChange: (panel) => {
      sendToWindow(CH.automatEvent, panel);
      if (panel.active !== automatWasOn) {
        automatWasOn = panel.active;
        agentClient.setAccess(accessForAgent());
      }
      updateOverlay();
    },
    releaseLock: () => app.releaseSingleInstanceLock(),
    takeLock: () => void app.requestSingleInstanceLock(),
    quit: () => {
      handingOver = true;
      lifecycle.handOver();
    },
  });
  computerRef = stack;
  await stack.load();
  const autoMode = createAutoMode({
    store: settings,
    actionLog,
    isStopped: () => killService?.state().stopped === true,
    setPermission: (key, value) => permissions.set(key, value, 'user'),
    access: { enableDirect: () => access.enableDirect(), disable: () => access.disable('user') },
    automat: {
      startDirect: () => {
        const r = stack.automat.startDirect();
        if (r.ok) stack.startedDirect();
        return r;
      },
      stop: () => stack.automat.stop('owner'),
      isFree: () => stack.automat.isFree(),
    },
    onChange: () => stack.refresh(),
  });
  autoRef = autoMode;
  const accepted = stack.takeCheckpointForRestore();
  if (accepted) {
    if (accepted.level3) access.restoreLevel3(accepted.level3);
    if (accepted.session && access.runAccess().level === 3) stack.automat.restore(accepted.session);
  }
  let voiceListening = false; // mirrors the microphone switch for the permission handler
  // The kill switch. The hotkey is registered here, by the main process: it works with the window minimised or frozen.
  const kill = createKillService({
    chat,
    approvals,
    permissions,
    access,
    agent: agentClient,
    closeApprovalWindow,
    shortcuts: { register: (accelerator, callback) => globalShortcut.register(accelerator, callback), unregister: (accelerator) => globalShortcut.unregister(accelerator) },
    actionLog,
    onChange: (state) => {
      sendToWindow(CH.killEvent, state);
      rebuildTrayMenu();
      if (state.stopped) void voiceRef?.onKillStopped();
      if (state.stopped) void setupRef?.run('cancel');
    },
    log: scrubbedLog,
    now: () => Date.now(),
  });
  killService = kill;

  const autostart = createAutostartService({ app, packaged: roots.packaged, actionLog, isStopped: () => killService?.state().stopped ?? false, exePath: process.execPath });
  const voiceAdapter = createWhisperAdapterFor(appRoot);
  void voiceAdapter.sweep(); // audio of an interrupted local recognition does not stay on the disk
  // the keys of the two voice services are read from the keyring at the moment of use and never kept; the audio and the text go out only through main
  const voiceKey = (name: string): string | undefined => readSecrets()[name] || undefined;
  let proxyFetch: { url: string; fetch: typeof fetch } | undefined;
  const geminiBaseFetch: typeof fetch = (input, init) => {
    const proxyUrl = readSecrets()[PROXY_KEY_NAME];
    if (!proxyUrl) return fetch(input, init);
    if (proxyFetch?.url !== proxyUrl) proxyFetch = { url: proxyUrl, fetch: makeProxyFetch(proxyUrl) };
    return proxyFetch.fetch(input, init);
  };
  const voiceStt = createSttService({ groqKey: () => voiceKey('GROQ_API_KEY'), local: voiceAdapter, now: () => Date.now() });
  const voiceTiming = createTimingLog({
    now: () => performance.now(),
    record: (row) => actionLog.append({ tool: 'voice:timing', args: { ...row }, decision: 'auto', result: 'measured' }), // numbers only
  });
  // the keys of OpenAI / ElevenLabs / Yandex voices: the same keyring, their own names, never given to the agent process
  const voiceKeys = createVoiceKeysService({ env: envKeys, keyring: keyringKeys, actionLog, scrub: (extra) => refreshScrubList(extra), onChange: () => void voiceRef?.refresh() });
  refreshScrubList(OWN_KEY_PROVIDER_IDS.map((p) => voiceKeys.get(p) ?? ''));
  const voiceTts = createTtsService({
    debug: createVoiceDebug({ dir: tmpdir() }),
    geminiKey: () => voiceKey('GEMINI_API_KEY'),
    providerKey: (p) => voiceKeys.get(p),
    providerFetch: (input, init) => fetch(input, init),
    baseFetch: geminiBaseFetch,
    viaProxy: () => Boolean(readSecrets()[PROXY_KEY_NAME]),
    emitAudio: (chunk) => sendToWindow(CH.voiceAudioEvent, chunk),
    emitSay: (cmd) => sendToWindow(CH.voiceSayEvent, cmd),
    now: () => Date.now(),
  });
  const voice = createVoiceService({
    settings,
    actionLog,
    isStopped: () => killService?.state().stopped ?? false,
    stt: voiceStt,
    local: voiceAdapter,
    tts: voiceTts,
    timing: voiceTiming,
    guard: createVoiceGuard({ now: () => Date.now() }),
    hasGroqKey: () => voiceKey('GROQ_API_KEY') !== undefined,
    hasGeminiKey: () => voiceKey('GEMINI_API_KEY') !== undefined,
    hasTtsKey: (p) => voiceKeys.get(p) !== undefined,
    onCommand: async (cmd) => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      await chat.send({ text: cmd.text, private: cmd.private, source: 'voice' });
    },
    onListening: (v) => {
      voiceListening = v;
    },
    onStateChange: (vState) => {
      sendToWindow(CH.voiceEvent, vState);
    },
    onAccepted: (level) => sendToWindow(CH.voiceAcceptedEvent, { level }),
    onStopSpeech: () => sendToWindow(CH.voiceStopEvent, {}),
  });
  voiceRef = voice;
  // hotkeys of the voice (main registers them: they work with the window in the background); a busy key only means no hotkey
  for (const [accelerator, action] of [
    ['Control+Alt+M', () => void voice.toggleMute().catch(() => undefined)],
    ['Control+Alt+Q', () => voice.stopSpeech()],
  ] as const) {
    try {
      globalShortcut.register(accelerator, action);
    } catch {
      mainLog.warn('voice: a hotkey could not be registered', { accelerator });
    }
  }
  registerIpc({
    // F2: while an agent program may be running, a change that widens the rights is confirmed in the approval window (with the code), not by a click in this window
    ownerGate: async (what) => !challengeRequired() || (await stack.ask.ask({ runId: 'automat', private: false, tool: 'setting_change', args: { what } })) === 'allow',
    ipcMain,
    trust: { getWebContents: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null), origins },
    log: scrubbedLog,
    chat,
    openExternal: confirmExternalLink,
    settings: { getPrivate: () => settings.getPrivate(), setPrivate: async (v: boolean) => { await settings.setPrivate(v); if (v) { void mcp.stopAll('private mode'); if (!browserPrivateOk) void browser.stop('private mode'); } browser.refresh(); } }, // entering "Приватно" stops every MCP server
    approvalWindow: { show: showApprovalWindow },
    permissions,
    limits,
    kill,
    mcp: { state: async () => mcp.state(await mcpBlockedNow()), setServer: (id, v) => mcp.setServerEnabled(id, v), setTool: (id, t, v) => mcp.setToolEnabled(id, t, v), check: (id) => mcp.check(id), addPreset: () => mcp.addRobloxPreset(), confirmCommand: (id, h) => mcp.confirmCommand(id, h), setStudio: (id, s) => mcp.setStudio(id, s), listStudios: (id) => mcp.listStudios(id) },
    connections,
    logs: createLogService({ dir: paths.logs, secrets: () => scrubList }),
    access,
    accessWindow: { show: showAccessWindow },
    automat: {
      panel: () => stack.panel(),
      start: () => stack.start(),
      stop: () => stack.automat.stop('owner'),
      extend: () => stack.automat.extend(),
      setSettings: (p) => stack.setSettings(p),
      setNoAsk: (c, v) => stack.setNoAsk(c, v),
      rollback: (f, id) => stack.rollback(f, id),
      makeSnapshot: (l) => stack.makeSnapshot(l),
      stopProcess: (id) => stack.stopProcess(id),
      setApps: (a) => stack.setApps(a),
      discover: () => stack.discover(),
      restartByOwner: () => stack.restartByOwner(),
      decideCheckpoint: async (go) => {
        const c = stack.takeCheckpoint();
        if (go && c && c.task !== '') await chat.send({ text: continueText(c.task), private: false });
      },
      shot: () => ({ shot: lastShot.at, jpeg: lastShot.jpeg }),
      setAuto: async (on) => {
        if (on) return autoMode.enable();
        await autoMode.disable();
        return { ok: true };
      },
    },
    memory,
    consent,
    usage,
    models: modelChoice,
    autostart,
    modelSet: modelSetService,
    localModel,
    localVisionModel,
    discovery: discoveryApi,
    setup: { plan: () => setupService.plan(), run: (action) => setupService.run(action) },
    browserProfile,
    voice,
    voiceKeys,
    browser: {
      state: () => browser.state(),
      shot: async () => {
        const png = browser.shot();
        const panel = browser.panel();
        return { shot: panel.shot, png: png ? Buffer.from(png).toString('base64') : null };
      },
      stop: (reason) => browser.stop(reason),
      setAllowInPrivate: async (value) => {
        browserPrivateOk = value;
        await settings.setRaw('browser_private_ok', String(value));
        actionLog.append({ tool: 'setting:browser_private_ok', args: { value }, decision: 'auto', result: 'changed' });
        if (!value && (await settings.getPrivate())) await browser.stop('private mode');
        browser.refresh();
      },
    },
    playbooks: { decide: (input) => playbookSvc.decide(input) },
    proposals: {
      decide: async (input) => {
        if (input.action === 'reject') await proposalSvc!.reject(input.id);
        else await proposalSvc!.approve({ id: input.id, ...(input.title !== undefined ? { title: input.title } : {}), ...(input.text !== undefined ? { text: input.text } : {}), ...(input.cloudOk !== undefined ? { cloudOk: input.cloudOk } : {}) });
      },
      setAutoApprove: async (value) => {
        autoApproveOn = value;
        await settings.setRaw('memory_auto_approve', String(value));
        actionLog.append({ tool: 'setting:memory_auto_approve', args: { value }, decision: 'auto', result: 'changed' });
      },
    },
  });
  // the approval channels trust the approval window ONLY: the chat window cannot read or decide requests
  registerApprovalIpc({
    ipcMain,
    trust: { getWebContents: () => (approvalWindow && !approvalWindow.isDestroyed() ? approvalWindow.webContents : null), origins },
    log: scrubbedLog,
    service: approvals,
    kill,
  });
  // the access channels trust the access window ONLY: the chat window cannot choose folders or turn a level on
  registerAccessIpc({
    ipcMain,
    trust: { getWebContents: () => (accessWindow && !accessWindow.isDestroyed() ? accessWindow.webContents : null), origins },
    log: scrubbedLog,
    service: access,
    pickFolder: pickAccessFolder,
  });
  registerTaintIpc({
    ipcMain,
    trust: { getWebContents: () => (accessWindow && !accessWindow.isDestroyed() ? accessWindow.webContents : null), origins },
    log: scrubbedLog,
    taint,
  });
  kill.registerStoppable('mcp', () => mcp.stopAll('kill switch'));
  kill.registerStoppable('browser', () => browser.stop('kill switch'));
  kill.registerStoppable('computer', () => stack.stopAll());
  kill.registerStoppable('screen', async () => {
    lastShot = { at: 0, jpeg: null };
    overlay.hide();
    await screenService.stopAll();
  });
  kill.start(); // after the channels exist; if the key is taken, Write is locked and the window shows a banner
  await autoMode.restore().catch((e) => mainLog.warn('auto mode: could not be restored', { error: e instanceof Error ? e.message : String(e) }));
  if (stack.isElevated()) {
    // the instance that started this one still holds the key for a moment
    let tries = 0;
    const retry = setInterval(() => {
      tries += 1;
      if (kill.state().hotkey === 'registered' || tries > 20) clearInterval(retry);
      else void kill.retryHotkey().catch(() => undefined);
    }, 1000);
    retry.unref?.();
  }
  shutdownHandler = async ({ stopOllama }) => {
    if (accessTimer !== undefined) {
      clearInterval(accessTimer);
      accessTimer = undefined;
    }
    kill.stop();
    globalShortcut.unregister('Control+Alt+M');
    globalShortcut.unregister('Control+Alt+Q');
    approvals.stop();
    overlay.hide();
    tray?.destroy();
    tray = null;
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.destroy();
    }
    agentClient.kill();
    void voiceRef?.onKillStopped();
    const stopTasks = Promise.allSettled([
      stack.stopAll(),
      screenService.stopAll(),
      mcp.stopAll('quit'),
      browser.stop('quit'),
      ...(stopOllama
        ? [
            shutdownOllama({
              host: ollamaConfig.host,
              fetch: createLoopbackGuardFetch(),
              killImage: (img) => realProcessHost.runFixed('taskkill', ['/F', '/T', '/IM', img], { timeoutMs: 2500 }).then(() => undefined, () => undefined),
            }),
          ]
        : []),
    ]);
    await Promise.race([stopTasks, new Promise<void>((resolve) => setTimeout(resolve, 3500))]);
    await Promise.allSettled([
      proposalStore.close(),
      approvalStore.close(),
      store.close(),
      settings.close(),
      memoryStore.close(),
      usage.close(),
    ]);
  };
  app.on('will-quit', () => {
    if (shutdownStarted) return;
    if (accessTimer !== undefined) clearInterval(accessTimer);
    kill.stop();
    globalShortcut.unregister('Control+Alt+M');
    globalShortcut.unregister('Control+Alt+Q');
    approvals.stop();
    void mcp.stopAll('quit');
    void browser.stop('quit');
    void proposalStore.close();
    void approvalStore.close();
    agentClient.kill();
    void store.close();
    void settings.close();
    void memoryStore.close();
    void usage.close();
  });

  applyCsp(session.defaultSession, buildCsp({ dev: isDev }));
  hardenSession(session.defaultSession);
  // the one narrow exception to "every permission is refused": audio capture for the chat window while the microphone is on
  installVoicePermissions(session.defaultSession, {
    origin: APP_ORIGIN,
    mainContents: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null),
    isListening: () => voiceListening,
    isStopped: () => killService?.state().stopped ?? false,
  });
  if (!isDev) {
    installAppProtocol({ protocol, net }, paths.renderer, buildCsp({ dev: false }), (pathname) => {
      if (pathname.startsWith('/attachment/')) {
        const file = resolveAttachment(pathname, path.join(paths.sandbox, 'inbox'));
        return file ? new Response(file.body as unknown as BodyInit, { status: 200, headers: { 'Content-Type': file.type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } }) : new Response('Not found', { status: 404 });
      }
      if (pathname !== '/__browser/shot.png') return undefined;
      const png = browser.shot();
      return png ? new Response(png as unknown as BodyInit, { status: 200, headers: { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' } }) : new Response('No picture', { status: 404 });
    });
  }
  createTray();
  zoomSettings = settings;
  zoomLevel = parseZoomLevel(await settings.getRaw(ZOOM_KEY).catch(() => undefined));
  createWindow();
  // a session of "Автомат" that went through the restart as administrator goes on by itself; otherwise the tab asks
  if (accepted?.automat === true && accepted.task !== '' && stack.automat.active()) {
    mainWindow?.webContents.once('did-finish-load', () => void chat.send({ text: continueText(accepted.task), private: false }).catch(() => undefined));
  }
}

if (launchIsSafe && ensureSingleInstance(app, showWindow)) {
  app.setAppUserModelId('com.magnus.assistant');
  app.on('before-quit', () => {
    quitting = true;
    lifecycle.markQuitting();
    if (!shutdownStarted && shutdownHandler) {
      shutdownStarted = true;
      void shutdownHandler({ stopOllama: !handingOver });
    }
  });
  app.on('window-all-closed', () => undefined);
  void app.whenReady().then(start).catch((e) => {
    mainLog.error('startup failed', { error: e instanceof Error ? e : String(e) });
    app.exit(1);
  });
}

export { tray };
