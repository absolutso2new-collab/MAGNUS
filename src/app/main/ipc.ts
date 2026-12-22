import { CH } from '../shared/channels.js';
import { chatHistorySchema, chatSendSchema, emptySchema, externalOpenSchema, limitsSetSchema, permissionSetSchema, privateSetSchema, providerOrderSetSchema } from '../shared/chat.js';
import { autostartSetSchema, consentSetSchema, localModelSetSchema } from '../shared/chat.js';
import { setupRunSchema, type SetupPlan } from '../shared/setup.js';
import { discoverSchema, localModelCheckSchema, type DiscoveryInfo, type FitResult } from '../shared/discovery.js';
import type { LocalModelService } from './local-model-service.js';
import type { BrowserProfileService } from './browser/profile-service.js';
import { voicePresenceSchema, voiceMigrationAckSchema, voiceHintAckSchema, voiceConsentSetSchema, voiceGetSchema, voiceKeyRemoveSchema, voiceKeySetSchema, voiceKeysGetSchema, voiceMuteSetSchema, voicePlaybackSchema, voiceSettingsSetSchema, voiceStopSpeechSchema, voiceTimingGetSchema, voiceTtsCheckSchema, voiceDebugSchema, voiceUtteranceSchema } from '../shared/voice.js';
import { usageLimitSetSchema } from '../shared/usage.js';
import { connectionProbeSchema, connectionProbeToolSchema, connectionRemoveSchema, connectionSetSchema, modelSetSchema } from '../shared/connections.js';
import { accessSettingsSchema } from '../shared/access.js';
import { logsReadSchema } from '../shared/logs.js';
import { autoApproveSetSchema, memoryAddSchema, memoryClearSchema, memoryDeleteSchema, memoryFromMessageSchema, memoryUpdateSchema, proposalDecideSchema } from '../shared/memory.js';
import { browserGetSchema, browserLoginSchema, browserProfileSetSchema, browserSettingsSchema, browserShotSchema, browserStopSchema, type BrowserPanel, type BrowserShot } from '../shared/browser.js';
import { mcpAddPresetSchema, mcpCheckSchema, mcpConfirmCommandSchema, mcpServerSetSchema, mcpStudioSetSchema, mcpToolSetSchema, type McpState, mcpState } from '../shared/mcp.js';
import { listTools } from '../shared/tools.js';
import { playbookDecideSchema, type PlaybookDecideInput } from '../shared/playbooks.js';
import { automatAppsSchema, automatAutoSchema, automatDecideCheckpointSchema, automatNoAskSchema, automatRollbackSchema, automatSettingsPatchSchema, automatSnapshotSchema, automatStopProcessSchema, type AppEntry, type AutomatPanel, type DangerCategory } from '../shared/computer.js';
import type { AccessService } from './access-service.js';
import type { ChatService } from './chat-service.js';
import { ConnectionError, type ConnectionsService } from './connections-service.js';
import type { KillService } from './kill-service.js';
import { LogError } from './log-reader.js';
import type { LogService } from './log-service.js';
import { LimitsInvalidError, type LimitsService } from './limits-service.js';
import type { AutostartService } from './autostart-service.js';
import { modelSetSetSchema, type ModelSet } from '../shared/model-set.js';
import type { ModelSetService } from './model-set-service.js';
import type { VoiceService } from './voice-service.js';
import type { VoiceKeysService } from './voice-keys.js';
import type { ConsentService } from './consent-service.js';
import type { ModelChoiceService } from './model-choice-service.js';
import type { UsageService } from './usage-service.js';
import type { MemoryService } from './memory-service.js';
import { PermissionLockedError, type PermissionService } from './permission-service.js';
import { createIpcHandler, UserFacingError, type TrustOptions } from './ipc-guard.js';
import { isSafeExternalUrl } from './navigation.js';
import type { SettingsStore } from './settings-store.js';

export interface IpcMainLike {
  handle(channel: string, listener: (event: any, payload: unknown) => Promise<unknown>): void;
}

/**
 * Registers every invoke channel. Each handler goes through the same guard (sender check, strict schema,
 * generic errors). The channel list is closed: INVOKE_CHANNELS in shared/channels.ts is checked by a test.
 */
export function registerIpc(deps: {
  /** F2: confirms a change that widens what the agent may do (a click in the main window is not enough while an agent program may be running). */
  ownerGate?: (what: string) => Promise<boolean>;
  ipcMain: IpcMainLike;
  trust: TrustOptions;
  log: { error(msg: string, fields?: Record<string, unknown>): void };
  chat: ChatService;
  settings: Pick<SettingsStore, 'getPrivate' | 'setPrivate'>;
  /** Asks the owner and opens the link in the external browser. */
  openExternal: (url: string) => Promise<void>;
  /** The chat window may only ask to bring the approval window to the front. */
  approvalWindow: { show(): void };
  permissions: Pick<PermissionService, 'state' | 'set'>;
  limits: Pick<LimitsService, 'panel' | 'set' | 'setProviderOrder'>;
  kill: Pick<KillService, 'state' | 'kill' | 'resume' | 'retryHotkey' | 'continueWithoutHotkey'>;
  connections: Pick<ConnectionsService, 'panel' | 'set' | 'remove' | 'probe' | 'probeTool'>;
  /** The model of DeepSeek and OpenRouter, chosen by the owner. */
  models: Pick<ModelChoiceService, 'state' | 'set' | 'hide'>;
  /** The counter and the daily caps. */
  usage: Pick<UsageService, 'panel' | 'setLimit'>;
  /** Start with Windows (the installed app only). */
  autostart: Pick<AutostartService, 'state' | 'set'>;
  modelSet?: Pick<ModelSetService, 'get' | 'set'>;
  localModel?: Pick<LocalModelService, 'state' | 'set'>;
  localVisionModel?: Pick<LocalModelService, 'state' | 'set'>;
  /** R3: the search for local models and the test request. Connects nothing. */
  setup?: { plan(): Promise<SetupPlan>; run(action: 'install_ollama' | 'pull_chat' | 'pull_vision' | 'pull_describe' | 'cancel'): Promise<{ ok: boolean; text: string }> };
  discovery?: { scan(force: boolean): Promise<DiscoveryInfo>; startOllama(): Promise<{ ok: boolean; text: string }>; check(model: string): Promise<FitResult> };
  /** The sign-ins of the owner in the browser of Magnus. Only the owner's buttons call it; the agent has no way here. */
  browserProfile?: Pick<BrowserProfileService, 'state' | 'setEnabled' | 'openLogin' | 'clear'>;
  /** The consent of the owner for the providers that need it. */
  consent: Pick<ConsentService, 'state' | 'set'>;
  /** The memory of the owner: the chat window reads, adds, changes and deletes notes; the agent has no access to it. */
  memory: Pick<MemoryService, 'panel' | 'add' | 'addFromMessage' | 'update' | 'remove' | 'clear'>;
  /** The log tab: read-only. */
  logs: Pick<LogService, 'list' | 'read'>;
  /** The chat window may read the access level and open the access window; nothing else. */
  access: Pick<AccessService, 'state' | 'stop' | 'setDuration' | 'setSystemWrite'> & Partial<Pick<AccessService, 'setCloudFiles'>>;
  accessWindow: { show(): void };
  /** The keys of the voice services with their own key. */
  /** The MCP servers (main only). The page can only flip switches, check a connection and add the built-in preset. */
  mcp?: { state(): Promise<McpState>; setServer(id: string, enabled: boolean): Promise<void>; setTool(id: string, tool: string, enabled: boolean): Promise<void>; check(id: string): Promise<{ ok: boolean; text: string }>; addPreset(): Promise<void>; confirmCommand(id: string, hash: string): Promise<boolean>; setStudio(id: string, studioId: string): Promise<void>; listStudios(id: string): Promise<{ ok: boolean; text: string }> };
  voiceKeys?: Pick<VoiceKeysService, 'status' | 'set' | 'remove'>;
  /** The browser of Magnus: the page of the window only reads its state, stops it and flips the private-mode switch. */
  browser?: { state(): Promise<BrowserPanel>; shot(): Promise<BrowserShot>; stop(reason: string): Promise<void>; setAllowInPrivate(value: boolean): Promise<void> };
  /** The queue of suggested notes: the owner's decisions. */
  proposals?: { decide(input: { id: number; action: 'approve' | 'reject'; title?: string; text?: string; cloudOk?: boolean }): Promise<void>; setAutoApprove(value: boolean): Promise<void> };
  /** The routines: only the owner's window decides. */
  playbooks?: { decide(input: PlaybookDecideInput): Promise<void> };
  /** The tab "Автомат": the owner's buttons. Nothing here turns a level on or goes around a window. */
  automat?: {
    panel(): AutomatPanel;
    start(): Promise<{ ok: boolean; text?: string }>;
    stop(): void;
    extend(): Promise<{ ok: boolean; text?: string }>;
    setSettings(patch: Record<string, unknown>): Promise<void>;
    setNoAsk(category: DangerCategory, noAsk: boolean): Promise<void>;
    rollback(folder: string, id: string): Promise<{ ok: boolean; text: string }>;
    makeSnapshot(label: string): Promise<{ ok: boolean; text: string }>;
    stopProcess(id: string): Promise<void>;
    setApps(apps: AppEntry[]): Promise<void>;
    discover(): Promise<void>;
    restartByOwner(): Promise<{ ok: boolean; text?: string }>;
    decideCheckpoint(go: boolean): Promise<void>;
    shot(): { shot: number; jpeg: string | null };
    /** The one switch "Авто" (stage 12, the owner's order): the click in the main window is the consent, no other window opens. */
    setAuto?(on: boolean): Promise<{ ok: boolean; text?: string }>;
  };
  voice?: Pick<VoiceService, 'getState' | 'setConsent' | 'setSettings' | 'setMuted' | 'setPresence' | 'ackMigration' | 'ackSpeakHint' | 'setPlayback' | 'stopSpeech' | 'handleUtterance' | 'getTiming' | 'checkTts' | 'ttsDebugReport' | 'ttsDebugSave'>;
}): void {
  const { ipcMain, trust, log, chat } = deps;
  // without a manager (old tests, `mastra dev`) the MCP screen shows an empty list and every switch does nothing
  const noMcp = { state: async () => mcpState(), setServer: async () => undefined, setTool: async () => undefined, check: async () => ({ ok: false, text: 'MCP недоступен.' }), addPreset: async () => undefined, confirmCommand: async () => false, setStudio: async () => undefined, listStudios: async () => ({ ok: false, text: 'MCP недоступен.' }) };
  const mcp = deps.mcp ?? noMcp;
  const automat = () => {
    if (!deps.automat) throw new UserFacingError('Режим «Автомат» недоступен в этой сборке.');
    return deps.automat;
  };
  ipcMain.handle(CH.automatGet, createIpcHandler({ schema: emptySchema, trust, log, run: async () => automat().panel() }));
  ipcMain.handle(CH.automatStart, createIpcHandler({ schema: emptySchema, trust, log, run: () => automat().start() }));
  ipcMain.handle(CH.automatStop, createIpcHandler({ schema: emptySchema, trust, log, run: async () => (automat().stop(), automat().panel()) }));
  ipcMain.handle(CH.automatExtend, createIpcHandler({ schema: emptySchema, trust, log, run: () => automat().extend() }));
  ipcMain.handle(CH.automatSettings, createIpcHandler({ schema: automatSettingsPatchSchema, trust, log, run: async (input) => (await gate('Изменить лимиты и настройки режима «Автомат»'), await automat().setSettings(input), automat().panel()) }));
  ipcMain.handle(CH.automatNoAsk, createIpcHandler({ schema: automatNoAskSchema, trust, log, run: async (input) => (await automat().setNoAsk(input.category, input.noAsk), automat().panel()) }));
  ipcMain.handle(CH.automatRollback, createIpcHandler({ schema: automatRollbackSchema, trust, log, run: (input) => automat().rollback(input.folder, input.id) }));
  ipcMain.handle(CH.automatSnapshot, createIpcHandler({ schema: automatSnapshotSchema, trust, log, run: (input) => automat().makeSnapshot(input.label ?? 'вручную') }));
  ipcMain.handle(CH.automatStopProcess, createIpcHandler({ schema: automatStopProcessSchema, trust, log, run: async (input) => (await automat().stopProcess(input.id), automat().panel()) }));
  ipcMain.handle(CH.automatAppsSet, createIpcHandler({ schema: automatAppsSchema, trust, log, run: async (input) => (await automat().setApps(input.apps as AppEntry[]), automat().panel()) }));
  ipcMain.handle(CH.automatAppsFind, createIpcHandler({ schema: emptySchema, trust, log, run: async () => (await automat().discover(), automat().panel()) }));
  ipcMain.handle(CH.automatRestart, createIpcHandler({ schema: emptySchema, trust, log, run: () => automat().restartByOwner() }));
  ipcMain.handle(CH.automatCheckpoint, createIpcHandler({ schema: automatDecideCheckpointSchema, trust, log, run: async (input) => (await automat().decideCheckpoint(input.continue), automat().panel()) }));
  ipcMain.handle(CH.automatShot, createIpcHandler({ schema: emptySchema, trust, log, run: async () => automat().shot() }));
  ipcMain.handle(CH.automatAuto, createIpcHandler({ schema: automatAutoSchema, trust, log, run: async (input) => (await automat().setAuto?.(input.on)) ?? { ok: false, text: 'Режим «Авто» недоступен в этой сборке.' } }));

  ipcMain.handle(
    CH.chatSend,
    createIpcHandler({ schema: chatSendSchema, trust, log, run: (input) => chat.send(input) }),
  );
  ipcMain.handle(
    CH.chatStop,
    createIpcHandler({
      schema: emptySchema,
      trust,
      log,
      run: async () => {
        await chat.stop();
        return {};
      },
    }),
  );
  ipcMain.handle(
    CH.chatHistory,
    createIpcHandler({ schema: chatHistorySchema, trust, log, run: async (input) => ({ messages: await chat.history(input) }) }),
  );
  ipcMain.handle(
    CH.chatNewDialog,
    createIpcHandler({
      schema: emptySchema,
      trust,
      log,
      run: async () => {
        await chat.newDialog();
        return {};
      },
    }),
  );
  ipcMain.handle(CH.appState, createIpcHandler({ schema: emptySchema, trust, log, run: async () => chat.state() }));
  ipcMain.handle(CH.toolsGet, createIpcHandler({ schema: emptySchema, trust, log, run: async () => ({ tools: listTools() }) }));
  const gate = async (what: string): Promise<void> => {
    if (deps.ownerGate && !(await deps.ownerGate(what))) throw new UserFacingError('Не подтверждено в окне одобрения. Ничего не изменено.');
  };
  ipcMain.handle(CH.mcpGet, createIpcHandler({ schema: emptySchema, trust, log, run: () => mcp.state() }));
  ipcMain.handle(CH.mcpServerSet, createIpcHandler({ schema: mcpServerSetSchema, trust, log, run: async (i) => (i.enabled && (await gate('Включить MCP-сервер')), await mcp.setServer(i.id, i.enabled), mcp.state()) }));
  ipcMain.handle(CH.mcpToolSet, createIpcHandler({ schema: mcpToolSetSchema, trust, log, run: async (i) => (i.enabled && (await gate('Включить инструмент MCP-сервера')), await mcp.setTool(i.id, i.tool, i.enabled), mcp.state()) }));
  ipcMain.handle(CH.mcpCheck, createIpcHandler({ schema: mcpCheckSchema, trust, log, run: (i) => mcp.check(i.id) }));
  ipcMain.handle(CH.mcpPresetAdd, createIpcHandler({ schema: mcpAddPresetSchema, trust, log, run: async () => (await mcp.addPreset(), mcp.state()) }));
  ipcMain.handle(CH.mcpCommandConfirm, createIpcHandler({ schema: mcpConfirmCommandSchema, trust, log, run: async (i) => (await gate('Подтвердить команду запуска MCP-сервера'), await mcp.confirmCommand(i.id, i.commandHash), mcp.state()) }));
  ipcMain.handle(CH.mcpStudioSet, createIpcHandler({ schema: mcpStudioSetSchema, trust, log, run: async (i) => (await mcp.setStudio(i.id, i.studioId), mcp.state()) }));
  ipcMain.handle(CH.mcpStudiosList, createIpcHandler({ schema: mcpCheckSchema, trust, log, run: (i) => mcp.listStudios(i.id) }));
  ipcMain.handle(CH.modelsGet, createIpcHandler({ schema: emptySchema, trust, log, run: async () => deps.models.state() }));
  ipcMain.handle(CH.modelsSet, createIpcHandler({ schema: modelSetSchema, trust, log, run: async (input) => deps.models.set(input.provider, input.model) }));
  ipcMain.handle(CH.modelsHide, createIpcHandler({ schema: modelSetSchema, trust, log, run: async (input) => deps.models.hide(input.provider, input.model) }));
  ipcMain.handle(CH.usageGet, createIpcHandler({ schema: emptySchema, trust, log, run: async () => deps.usage.panel() }));
  ipcMain.handle(CH.usageLimitSet, createIpcHandler({ schema: usageLimitSetSchema, trust, log, run: async (input) => deps.usage.setLimit(input.provider, input.tokens) }));
  ipcMain.handle(CH.modelSetGet, createIpcHandler({ schema: emptySchema, trust, log, run: async () => (deps.modelSet ? deps.modelSet.get() : noBrowser()) }));
  ipcMain.handle(CH.modelSetSet, createIpcHandler({ schema: modelSetSetSchema, trust, log, run: async (input) => (deps.modelSet ? deps.modelSet.set(input.scope, input.set as ModelSet) : noBrowser()) }));
  ipcMain.handle(CH.localModelGet, createIpcHandler({ schema: emptySchema, trust, log, run: async () => (deps.localModel ? deps.localModel.state() : noBrowser()) }));
  ipcMain.handle(CH.discoverGet, createIpcHandler({ schema: discoverSchema, trust, log, run: async (input) => (deps.discovery ? deps.discovery.scan(input.force) : noBrowser()) }));
  ipcMain.handle(CH.discoverStartOllama, createIpcHandler({ schema: emptySchema, trust, log, run: async () => (deps.discovery ? deps.discovery.startOllama() : noBrowser()) }));
  ipcMain.handle(CH.setupGet, createIpcHandler({ schema: emptySchema, trust, log, run: async () => (deps.setup ? deps.setup.plan() : noBrowser()) }));
  ipcMain.handle(CH.setupRun, createIpcHandler({ schema: setupRunSchema, trust, log, run: async (input) => (deps.setup ? deps.setup.run(input.action) : noBrowser()) }));
  ipcMain.handle(CH.localModelCheck, createIpcHandler({ schema: localModelCheckSchema, trust, log, run: async (input) => (deps.discovery ? deps.discovery.check(input.model) : noBrowser()) }));
  ipcMain.handle(CH.localModelSet, createIpcHandler({ schema: localModelSetSchema, trust, log, run: async (input) => (deps.localModel ? deps.localModel.set(input.model) : noBrowser()) }));
  ipcMain.handle(CH.localVisionModelGet, createIpcHandler({ schema: emptySchema, trust, log, run: async () => (deps.localVisionModel ? deps.localVisionModel.state() : noBrowser()) }));
  ipcMain.handle(CH.localVisionModelSet, createIpcHandler({ schema: localModelSetSchema, trust, log, run: async (input) => (deps.localVisionModel ? deps.localVisionModel.set(input.model) : noBrowser()) }));
  ipcMain.handle(CH.browserProfileGet, createIpcHandler({ schema: emptySchema, trust, log, run: async () => (deps.browserProfile ? deps.browserProfile.state() : noBrowser()) }));
  ipcMain.handle(CH.browserProfileSet, createIpcHandler({ schema: browserProfileSetSchema, trust, log, run: async (input) => (input.enabled && (await gate('Включить постоянный профиль браузера Магнуса')), deps.browserProfile ? deps.browserProfile.setEnabled(input.enabled, input.accepted) : noBrowser()) }));
  ipcMain.handle(
    CH.browserLoginOpen,
    createIpcHandler({
      schema: browserLoginSchema,
      trust,
      log,
      run: async (input) => {
        if (!deps.browserProfile) return noBrowser();
        await deps.browserProfile.openLogin(input.url);
        return deps.browserProfile.state();
      },
    }),
  );
  ipcMain.handle(CH.browserProfileClear, createIpcHandler({ schema: emptySchema, trust, log, run: async () => (deps.browserProfile ? deps.browserProfile.clear() : noBrowser()) }));
  ipcMain.handle(CH.autostartGet, createIpcHandler({ schema: emptySchema, trust, log, run: async () => deps.autostart.state() }));
  ipcMain.handle(CH.autostartSet, createIpcHandler({ schema: autostartSetSchema, trust, log, run: async (input) => deps.autostart.set(input.value) }));
  ipcMain.handle(CH.consentGet, createIpcHandler({ schema: emptySchema, trust, log, run: async () => deps.consent.state() }));
  ipcMain.handle(CH.consentSet, createIpcHandler({ schema: consentSetSchema, trust, log, run: async (input) => deps.consent.set(input.provider, input.value) }));
  ipcMain.handle(CH.memoryGet, createIpcHandler({ schema: emptySchema, trust, log, run: async () => deps.memory.panel() }));
  ipcMain.handle(
    CH.memoryAdd,
    createIpcHandler({
      schema: memoryAddSchema,
      trust,
      log,
      run: async (input) => {
        await deps.memory.add(input);
        return deps.memory.panel();
      },
    }),
  );
  ipcMain.handle(
    CH.memoryUpdate,
    createIpcHandler({
      schema: memoryUpdateSchema,
      trust,
      log,
      run: async (input) => {
        await deps.memory.update(input);
        return deps.memory.panel();
      },
    }),
  );
  ipcMain.handle(
    CH.memoryFromMessage,
    createIpcHandler({
      schema: memoryFromMessageSchema,
      trust,
      log,
      run: async (input) => {
        await deps.memory.addFromMessage(input);
        return deps.memory.panel();
      },
    }),
  );
  ipcMain.handle(
    CH.memoryProposalDecide,
    createIpcHandler({
      schema: proposalDecideSchema,
      trust,
      log,
      run: async (input) => {
        if (!deps.proposals) throw new UserFacingError('Очередь заметок недоступна');
        if (input.action === 'approve') await gate('Запомнить предложенную заметку: она попадёт в инструкции всех следующих запусков');
        await deps.proposals.decide(input);
        return deps.memory.panel();
      },
    }),
  );
  ipcMain.handle(
    CH.playbookDecide,
    createIpcHandler({
      schema: playbookDecideSchema,
      trust,
      log,
      run: async (input) => {
        if (!deps.playbooks) throw new UserFacingError('Приёмы недоступны');
        if (input.action === 'approve') await gate('Одобрить приём: его шаги Магнус будет повторять в следующих запусках');
        try {
          await deps.playbooks.decide(input);
        } catch (e) {
          throw new UserFacingError(e instanceof Error ? e.message : 'Не удалось');
        }
        return deps.memory.panel();
      },
    }),
  );
  ipcMain.handle(
    CH.memoryAutoApprove,
    createIpcHandler({
      schema: autoApproveSetSchema,
      trust,
      log,
      run: async (input) => {
        if (!deps.proposals) throw new UserFacingError('Очередь заметок недоступна');
        if (input.value) await gate('Включить автоодобрение предложенных заметок');
        await deps.proposals.setAutoApprove(input.value);
        return deps.memory.panel();
      },
    }),
  );
  const noBrowser = async (): Promise<never> => {
    throw new UserFacingError('Браузер недоступен');
  };
  ipcMain.handle(CH.browserGet, createIpcHandler({ schema: browserGetSchema, trust, log, run: async () => (deps.browser ? deps.browser.state() : noBrowser()) }));
  ipcMain.handle(CH.browserShot, createIpcHandler({ schema: browserShotSchema, trust, log, run: async () => (deps.browser ? deps.browser.shot() : noBrowser()) }));
  ipcMain.handle(
    CH.browserStop,
    createIpcHandler({
      schema: browserStopSchema,
      trust,
      log,
      run: async () => {
        if (!deps.browser) return noBrowser();
        await deps.browser.stop('button');
        return deps.browser.state();
      },
    }),
  );
  ipcMain.handle(
    CH.browserSettings,
    createIpcHandler({
      schema: browserSettingsSchema,
      trust,
      log,
      run: async (input) => {
        if (!deps.browser) return noBrowser();
        await deps.browser.setAllowInPrivate(input.allowInPrivate);
        return deps.browser.state();
      },
    }),
  );
  ipcMain.handle(CH.memoryDelete, createIpcHandler({ schema: memoryDeleteSchema, trust, log, run: async (input) => deps.memory.remove(input.id) }));
  ipcMain.handle(CH.memoryClear, createIpcHandler({ schema: memoryClearSchema, trust, log, run: async () => deps.memory.clear() }));
  ipcMain.handle(CH.privateGet, createIpcHandler({ schema: emptySchema, trust, log, run: async () => ({ value: await deps.settings.getPrivate() }) }));
  ipcMain.handle(
    CH.privateSet,
    createIpcHandler({
      schema: privateSetSchema,
      trust,
      log,
      run: async ({ value }) => {
        await deps.settings.setPrivate(value);
        return {};
      },
    }),
  );
  ipcMain.handle(CH.permissionsGet, createIpcHandler({ schema: emptySchema, trust, log, run: async () => deps.permissions.state() }));
  ipcMain.handle(
    CH.permissionsSet,
    createIpcHandler({
      schema: permissionSetSchema,
      trust,
      log,
      run: async ({ key, value }) => {
        // "Остановлено": Write stays off until the owner presses "Продолжить" (the same rule the access levels have)
        if (key === 'write' && value && deps.kill.state().stopped) throw new UserFacingError('Приложение остановлено. «Запись» нельзя включить, пока вы не нажмёте «Продолжить».');
        if (value) await gate(`Включить право «${key === 'write' ? 'Запись' : 'Чтение'}»`);
        try {
          await deps.permissions.set(key, value, 'user'); // the source is fixed here: the window cannot claim to be the kill switch
        } catch (e) {
          if (e instanceof PermissionLockedError) throw new UserFacingError(e.message);
          throw e;
        }
        return {};
      },
    }),
  );
  // the kill switch: no payload at all, so a page cannot name a source (the source is fixed here)
  ipcMain.handle(CH.killGet, createIpcHandler({ schema: emptySchema, trust, log, run: async () => deps.kill.state() }));
  ipcMain.handle(
    CH.killTrigger,
    createIpcHandler({
      schema: emptySchema,
      trust,
      log,
      run: async () => {
        await deps.kill.kill('button');
        return {};
      },
    }),
  );
  ipcMain.handle(
    CH.killResume,
    createIpcHandler({
      schema: emptySchema,
      trust,
      log,
      run: async () => {
        await deps.kill.resume('button');
        return {};
      },
    }),
  );
  ipcMain.handle(
    CH.killRetryHotkey,
    createIpcHandler({
      schema: emptySchema,
      trust,
      log,
      run: async () => {
        await deps.kill.retryHotkey();
        return {};
      },
    }),
  );
  ipcMain.handle(
    CH.killWaiveHotkey,
    createIpcHandler({
      schema: emptySchema,
      trust,
      log,
      run: async () => {
        await deps.kill.continueWithoutHotkey();
        return {};
      },
    }),
  );
  ipcMain.handle(CH.limitsGet, createIpcHandler({ schema: emptySchema, trust, log, run: async () => deps.limits.panel() }));
  ipcMain.handle(
    CH.limitsSet,
    createIpcHandler({
      schema: limitsSetSchema,
      trust,
      log,
      run: async (input) => {
        try {
          await deps.limits.set(input, 'user'); // ranges are checked against the ceiling in the service
        } catch (e) {
          if (e instanceof LimitsInvalidError) throw new UserFacingError(e.message);
          throw e;
        }
        return {};
      },
    }),
  );
  ipcMain.handle(
    CH.limitsOrderSet,
    createIpcHandler({
      schema: providerOrderSetSchema,
      trust,
      log,
      run: async (input) => {
        try {
          await deps.limits.setProviderOrder(input, 'user'); // known providers, Ollama last, only usable ones: checked in the service
        } catch (e) {
          if (e instanceof LimitsInvalidError) throw new UserFacingError(e.message);
          throw e;
        }
        return {};
      },
    }),
  );
  // API keys and the proxy: a value goes in and never comes back (the answers hold the panel without values)
  const connectionHandler = <I, O>(schema: Parameters<typeof createIpcHandler<I, O>>[0]['schema'], run: (input: I) => Promise<O>) =>
    createIpcHandler({
      schema,
      trust,
      log,
      run: async (input: I) => {
        try {
          return await run(input);
        } catch (e) {
          if (e instanceof ConnectionError) throw new UserFacingError(e.message);
          throw e;
        }
      },
    });
  ipcMain.handle(CH.connectionsGet, connectionHandler(emptySchema, async () => deps.connections.panel()));
  ipcMain.handle(CH.connectionsSet, connectionHandler(connectionSetSchema, ({ id, value }) => deps.connections.set(id, value)));
  ipcMain.handle(CH.connectionsRemove, connectionHandler(connectionRemoveSchema, ({ id }) => deps.connections.remove(id)));
  ipcMain.handle(CH.connectionsProbe, connectionHandler(connectionProbeSchema, ({ target }) => deps.connections.probe(target)));
  ipcMain.handle(CH.connectionsProbeTool, connectionHandler(connectionProbeToolSchema, ({ target }) => deps.connections.probeTool(target)));
  // logs: read only; a file name outside the allowed list is refused in the reader
  const logHandler = <I, O>(schema: Parameters<typeof createIpcHandler<I, O>>[0]['schema'], run: (input: I) => Promise<O>) =>
    createIpcHandler({
      schema,
      trust,
      log,
      run: async (input: I) => {
        try {
          return await run(input);
        } catch (e) {
          if (e instanceof LogError) throw new UserFacingError(e.message);
          throw e;
        }
      },
    });
  ipcMain.handle(CH.logsList, logHandler(emptySchema, async () => ({ files: await deps.logs.list() })));
  ipcMain.handle(CH.logsRead, logHandler(logsReadSchema, (input) => deps.logs.read(input)));
  ipcMain.handle(CH.accessGet, createIpcHandler({ schema: emptySchema, trust, log, run: async () => deps.access.state() }));
  // Settings: the duration of the next level 3 and the tick for system folders; neither turns a level on
  ipcMain.handle(
    CH.accessSettings,
    createIpcHandler({
      schema: accessSettingsSchema,
      trust,
      log,
      run: async (input) => {
        if (input.systemWrite === true || input.cloudFiles === true || input.durationMinutes !== undefined) await gate('Изменить настройки уровня 3 (срок, запись в системные папки, передача файлов облачным моделям)');
        if (input.durationMinutes !== undefined) await deps.access.setDuration(input.durationMinutes, 'user');
        if (input.systemWrite !== undefined) await deps.access.setSystemWrite(input.systemWrite, 'user');
        if (input.cloudFiles !== undefined) await deps.access.setCloudFiles?.(input.cloudFiles, 'user');
        return deps.access.state();
      },
    }),
  );
  // the Stop button: the one change the chat window can make, and it only LOWERS the level; the source is fixed here
  ipcMain.handle(CH.accessStop, createIpcHandler({ schema: emptySchema, trust, log, run: async () => deps.access.stop('button') }));
  ipcMain.handle(
    CH.accessShow,
    createIpcHandler({
      schema: emptySchema,
      trust,
      log,
      run: async () => {
        deps.accessWindow.show();
        return {};
      },
    }),
  );
  ipcMain.handle(
    CH.approvalShow,
    createIpcHandler({
      schema: emptySchema,
      trust,
      log,
      run: async () => {
        deps.approvalWindow.show();
        return {};
      },
    }),
  );
  const voiceHandler = <I>(channel: string, schema: import('zod').ZodType<I>, run: (voice: Pick<VoiceService, 'getState' | 'setConsent' | 'setSettings' | 'setMuted' | 'setPresence' | 'ackMigration' | 'ackSpeakHint' | 'setPlayback' | 'stopSpeech' | 'handleUtterance' | 'getTiming' | 'checkTts' | 'ttsDebugReport' | 'ttsDebugSave'>, input: I) => Promise<unknown>) =>
    ipcMain.handle(
      channel,
      createIpcHandler({
        schema,
        trust,
        log,
        run: async (input: I) => {
          if (!deps.voice) throw new UserFacingError('Голос недоступен');
          return (await run(deps.voice, input)) ?? {};
        },
      }),
    );
  voiceHandler(CH.voiceGet, voiceGetSchema, (v) => v.getState());
  voiceHandler(CH.voiceConsentSet, voiceConsentSetSchema, (v, { value }) => v.setConsent(value));
  voiceHandler(CH.voiceSettingsSet, voiceSettingsSetSchema, (v, patch) => v.setSettings(patch));
  voiceHandler(CH.voiceMuteSet, voiceMuteSetSchema, (v, { value }) => v.setMuted(value));
  voiceHandler(CH.voicePresence, voicePresenceSchema, (v, { chatVisible }) => v.setPresence(chatVisible));
  voiceHandler(CH.voiceMigrationAck, voiceMigrationAckSchema, (v) => v.ackMigration());
  voiceHandler(CH.voiceHintAck, voiceHintAckSchema, (v) => v.ackSpeakHint());
  voiceHandler(CH.voicePlayback, voicePlaybackSchema, async (v, { playing }) => void (await v.setPlayback(playing)));
  voiceHandler(CH.voiceTtsCheck, voiceTtsCheckSchema, (v) => v.checkTts());
  voiceHandler(CH.voiceDebugGet, voiceDebugSchema, (v) => v.ttsDebugReport());
  voiceHandler(CH.voiceDebugSave, voiceDebugSchema, (v) => v.ttsDebugSave());
  voiceHandler(CH.voiceTimingGet, voiceTimingGetSchema, async (v) => v.getTiming());
  voiceHandler(CH.voiceStopSpeech, voiceStopSpeechSchema, async (v) => void v.stopSpeech());
  const keysHandler = <I>(channel: string, schema: import('zod').ZodType<I>, run: (keys: Pick<VoiceKeysService, 'status' | 'set' | 'remove'>, input: I) => unknown) =>
    ipcMain.handle(
      channel,
      createIpcHandler({
        schema,
        trust,
        log,
        run: async (input: I) => {
          if (!deps.voiceKeys) throw new UserFacingError('Голос недоступен');
          return run(deps.voiceKeys, input);
        },
      }),
    );
  keysHandler(CH.voiceKeysGet, voiceKeysGetSchema, (k) => k.status());
  keysHandler(CH.voiceKeySet, voiceKeySetSchema, (k, { provider, value }) => k.set(provider, value));
  keysHandler(CH.voiceKeyRemove, voiceKeyRemoveSchema, (k, { provider }) => k.remove(provider));
  // one recorded utterance: main ignores it unless the microphone is on, nothing is stopped and the audio is valid
  voiceHandler(CH.voiceUtterance, voiceUtteranceSchema, async (v, { pcm, probe }) => void (await v.handleUtterance(pcm, probe === true)));
  ipcMain.handle(
    CH.externalOpen,
    createIpcHandler({
      schema: externalOpenSchema,
      trust,
      log,
      run: async ({ url }) => {
        if (!isSafeExternalUrl(url)) throw new UserFacingError('Эта ссылка не поддерживается: открываются только обычные https-адреса');
        await deps.openExternal(url);
        return {};
      },
    }),
  );
}
