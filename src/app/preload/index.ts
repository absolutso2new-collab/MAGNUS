import { contextBridge, ipcRenderer } from 'electron';
import { CH } from '../shared/channels.js';
import type { PermissionsState } from '../../security/permission-settings.js';
import type { KillState, LimitsPanel } from '../shared/chat.js';
import type { AccessState } from '../shared/access.js';
import type { ConnectionsPanel } from '../shared/connections.js';
import type { AppState, ChatEvent, MagnusBridge } from '../shared/chat.js';
import type { VoiceAudioChunk, VoiceSayCommand, VoiceState } from '../shared/voice.js';
import type { BrowserPanel } from '../shared/browser.js';
import type { MemoryPanel } from '../shared/memory.js';
import type { AutomatPanel } from '../shared/computer.js';

/**
 * The only door between the page and the main process: named functions, no generic invoke(channel, ...).
 * Listener callbacks get the payload only, never the raw IPC event.
 */
const bridge: MagnusBridge = {
  apiVersion: 18,
  getAutomat: () => ipcRenderer.invoke(CH.automatGet, {}),
  startAutomat: () => ipcRenderer.invoke(CH.automatStart, {}),
  stopAutomat: () => ipcRenderer.invoke(CH.automatStop, {}),
  extendAutomat: () => ipcRenderer.invoke(CH.automatExtend, {}),
  setAutomatSettings: (input) => ipcRenderer.invoke(CH.automatSettings, input),
  setAutomatNoAsk: (input) => ipcRenderer.invoke(CH.automatNoAsk, input),
  rollbackAutomat: (input) => ipcRenderer.invoke(CH.automatRollback, input),
  snapshotAutomat: (input) => ipcRenderer.invoke(CH.automatSnapshot, input),
  stopAutomatProcess: (input) => ipcRenderer.invoke(CH.automatStopProcess, input),
  setAutomatApps: (input) => ipcRenderer.invoke(CH.automatAppsSet, input),
  findAutomatApps: () => ipcRenderer.invoke(CH.automatAppsFind, {}),
  restartAsAdmin: () => ipcRenderer.invoke(CH.automatRestart, {}),
  decideCheckpoint: (input) => ipcRenderer.invoke(CH.automatCheckpoint, input),
  getAutomatShot: () => ipcRenderer.invoke(CH.automatShot, {}),
  setAutoMode: (input) => ipcRenderer.invoke(CH.automatAuto, input),
  onAutomat(listener) {
    const wrapped = (_event: unknown, payload: AutomatPanel) => listener(payload);
    ipcRenderer.on(CH.automatEvent, wrapped);
    return () => void ipcRenderer.removeListener(CH.automatEvent, wrapped);
  },
  sendMessage: (input) => ipcRenderer.invoke(CH.chatSend, input),
  stop: () => ipcRenderer.invoke(CH.chatStop, {}),
  loadHistory: (input) => ipcRenderer.invoke(CH.chatHistory, input),
  newDialog: () => ipcRenderer.invoke(CH.chatNewDialog, {}),
  getState: () => ipcRenderer.invoke(CH.appState, {}),
  openExternal: (url) => ipcRenderer.invoke(CH.externalOpen, { url }),
  showApprovals: () => ipcRenderer.invoke(CH.approvalShow, {}),
  getPrivateMode: () => ipcRenderer.invoke(CH.privateGet, {}),
  setPrivateMode: (value) => ipcRenderer.invoke(CH.privateSet, { value }),
  getPermissions: () => ipcRenderer.invoke(CH.permissionsGet, {}),
  setPermission: (input) => ipcRenderer.invoke(CH.permissionsSet, input),
  onPermissions(listener) {
    const wrapped = (_event: unknown, payload: PermissionsState) => listener(payload);
    ipcRenderer.on(CH.permissionsEvent, wrapped);
    return () => void ipcRenderer.removeListener(CH.permissionsEvent, wrapped);
  },
  getKillState: () => ipcRenderer.invoke(CH.killGet, {}),
  killSwitch: () => ipcRenderer.invoke(CH.killTrigger, {}),
  resumeAfterKill: () => ipcRenderer.invoke(CH.killResume, {}),
  retryKillHotkey: () => ipcRenderer.invoke(CH.killRetryHotkey, {}),
  continueWithoutKillHotkey: () => ipcRenderer.invoke(CH.killWaiveHotkey, {}),
  onKillState(listener) {
    const wrapped = (_event: unknown, payload: KillState) => listener(payload);
    ipcRenderer.on(CH.killEvent, wrapped);
    return () => void ipcRenderer.removeListener(CH.killEvent, wrapped);
  },
  getLimits: () => ipcRenderer.invoke(CH.limitsGet, {}),
  setLimits: (limits) => ipcRenderer.invoke(CH.limitsSet, limits),
  setProviderOrder: (input) => ipcRenderer.invoke(CH.limitsOrderSet, input),
  onLimits(listener) {
    const wrapped = (_event: unknown, payload: LimitsPanel) => listener(payload);
    ipcRenderer.on(CH.limitsEvent, wrapped);
    return () => void ipcRenderer.removeListener(CH.limitsEvent, wrapped);
  },
  getConnections: () => ipcRenderer.invoke(CH.connectionsGet, {}),
  setConnection: (input) => ipcRenderer.invoke(CH.connectionsSet, input),
  removeConnection: (input) => ipcRenderer.invoke(CH.connectionsRemove, input),
  probeConnection: (input) => ipcRenderer.invoke(CH.connectionsProbe, input),
  onConnections(listener) {
    const wrapped = (_event: unknown, payload: ConnectionsPanel) => listener(payload);
    ipcRenderer.on(CH.connectionsEvent, wrapped);
    return () => void ipcRenderer.removeListener(CH.connectionsEvent, wrapped);
  },
  getAccess: () => ipcRenderer.invoke(CH.accessGet, {}),
  showAccess: () => ipcRenderer.invoke(CH.accessShow, {}),
  stopAccess: () => ipcRenderer.invoke(CH.accessStop, {}),
  setAccessSettings: (input) => ipcRenderer.invoke(CH.accessSettings, input),
  onAccess(listener) {
    const wrapped = (_event: unknown, payload: AccessState) => listener(payload);
    ipcRenderer.on(CH.accessEvent, wrapped);
    return () => void ipcRenderer.removeListener(CH.accessEvent, wrapped);
  },
  getTools: () => ipcRenderer.invoke(CH.toolsGet, {}),
  getMcp: () => ipcRenderer.invoke(CH.mcpGet, {}),
  setMcpServer: (input) => ipcRenderer.invoke(CH.mcpServerSet, input),
  setMcpTool: (input) => ipcRenderer.invoke(CH.mcpToolSet, input),
  checkMcp: (input) => ipcRenderer.invoke(CH.mcpCheck, input),
  addMcpPreset: (input) => ipcRenderer.invoke(CH.mcpPresetAdd, input),
  confirmMcpCommand: (input) => ipcRenderer.invoke(CH.mcpCommandConfirm, input),
  setMcpStudio: (input) => ipcRenderer.invoke(CH.mcpStudioSet, input),
  listMcpStudios: (input) => ipcRenderer.invoke(CH.mcpStudiosList, input),
  getUsage: () => ipcRenderer.invoke(CH.usageGet, {}),
  setUsageLimit: (input) => ipcRenderer.invoke(CH.usageLimitSet, input),
  getModels: () => ipcRenderer.invoke(CH.modelsGet, {}),
  setModel: (input) => ipcRenderer.invoke(CH.modelsSet, input),
  hideModel: (input) => ipcRenderer.invoke(CH.modelsHide, input),
  probeTool: (input) => ipcRenderer.invoke(CH.connectionsProbeTool, input),
  getAutostart: () => ipcRenderer.invoke(CH.autostartGet, {}),
  getModelSet: () => ipcRenderer.invoke(CH.modelSetGet, {}),
  getBrowserProfile: () => ipcRenderer.invoke(CH.browserProfileGet, {}),
  setBrowserProfile: (input) => ipcRenderer.invoke(CH.browserProfileSet, input),
  openBrowserLogin: (input) => ipcRenderer.invoke(CH.browserLoginOpen, input),
  clearBrowserProfile: () => ipcRenderer.invoke(CH.browserProfileClear, {}),
  getLocalModel: () => ipcRenderer.invoke(CH.localModelGet, {}),
  setLocalModel: (input) => ipcRenderer.invoke(CH.localModelSet, input),
  getLocalVisionModel: () => ipcRenderer.invoke(CH.localVisionModelGet, {}),
  setLocalVisionModel: (input) => ipcRenderer.invoke(CH.localVisionModelSet, input),
  discoverModels: (input) => ipcRenderer.invoke(CH.discoverGet, input),
  startOllama: () => ipcRenderer.invoke(CH.discoverStartOllama, {}),
  getSetup: () => ipcRenderer.invoke(CH.setupGet, {}),
  runSetup: (input) => ipcRenderer.invoke(CH.setupRun, input),
  checkLocalModel: (input) => ipcRenderer.invoke(CH.localModelCheck, input),
  setModelSet: (input) => ipcRenderer.invoke(CH.modelSetSet, input),
  setAutostart: (input) => ipcRenderer.invoke(CH.autostartSet, input),
  getConsent: () => ipcRenderer.invoke(CH.consentGet, {}),
  setConsent: (input) => ipcRenderer.invoke(CH.consentSet, input),
  getMemory: () => ipcRenderer.invoke(CH.memoryGet, {}),
  addMemory: (input) => ipcRenderer.invoke(CH.memoryAdd, input),
  updateMemory: (input) => ipcRenderer.invoke(CH.memoryUpdate, input),
  rememberMessage: (input) => ipcRenderer.invoke(CH.memoryFromMessage, input),
  decideProposal: (input) => ipcRenderer.invoke(CH.memoryProposalDecide, input),
  setAutoApprove: (input) => ipcRenderer.invoke(CH.memoryAutoApprove, input),
  decidePlaybook: (input) => ipcRenderer.invoke(CH.playbookDecide, input),
  onMemory(listener) {
    const wrapped = (_event: unknown, payload: MemoryPanel) => listener(payload);
    ipcRenderer.on(CH.memoryEvent, wrapped);
    return () => void ipcRenderer.removeListener(CH.memoryEvent, wrapped);
  },
  getBrowser: () => ipcRenderer.invoke(CH.browserGet, {}),
  stopBrowser: () => ipcRenderer.invoke(CH.browserStop, {}),
  getBrowserShot: () => ipcRenderer.invoke(CH.browserShot, {}),
  setBrowserSettings: (input) => ipcRenderer.invoke(CH.browserSettings, input),
  onBrowser(listener) {
    const wrapped = (_event: unknown, payload: BrowserPanel) => listener(payload);
    ipcRenderer.on(CH.browserEvent, wrapped);
    return () => void ipcRenderer.removeListener(CH.browserEvent, wrapped);
  },
  deleteMemory: (id) => ipcRenderer.invoke(CH.memoryDelete, { id }),
  clearMemory: () => ipcRenderer.invoke(CH.memoryClear, { confirm: true }),
  listLogs: () => ipcRenderer.invoke(CH.logsList, {}),
  readLogs: (input) => ipcRenderer.invoke(CH.logsRead, input),
  getVoiceState: () => ipcRenderer.invoke(CH.voiceGet, {}),
  setVoiceConsent: (input) => ipcRenderer.invoke(CH.voiceConsentSet, input),
  setVoiceSettings: (input) => ipcRenderer.invoke(CH.voiceSettingsSet, input),
  setVoiceMuted: (input) => ipcRenderer.invoke(CH.voiceMuteSet, input),
  setVoicePresence: (input) => ipcRenderer.invoke(CH.voicePresence, input),
  ackVoiceMigration: () => ipcRenderer.invoke(CH.voiceMigrationAck, {}),
  ackVoiceHint: () => ipcRenderer.invoke(CH.voiceHintAck, {}),
  setVoicePlayback: (input) => ipcRenderer.invoke(CH.voicePlayback, input),
  stopVoiceSpeech: () => ipcRenderer.invoke(CH.voiceStopSpeech, {}),
  getVoiceTiming: () => ipcRenderer.invoke(CH.voiceTimingGet, {}),
  checkVoiceTts: () => ipcRenderer.invoke(CH.voiceTtsCheck, {}),
  getVoiceDebug: () => ipcRenderer.invoke(CH.voiceDebugGet, {}),
  saveVoiceDebug: () => ipcRenderer.invoke(CH.voiceDebugSave, {}),
  getVoiceKeys: () => ipcRenderer.invoke(CH.voiceKeysGet, {}),
  setVoiceKey: (input) => ipcRenderer.invoke(CH.voiceKeySet, input),
  removeVoiceKey: (input) => ipcRenderer.invoke(CH.voiceKeyRemove, input),
  sendVoiceUtterance: (pcm, probe) => ipcRenderer.invoke(CH.voiceUtterance, probe ? { pcm, probe: true } : { pcm }),
  onVoiceAudio(listener) {
    const wrapped = (_event: unknown, payload: VoiceAudioChunk) => listener(payload);
    ipcRenderer.on(CH.voiceAudioEvent, wrapped);
    return () => void ipcRenderer.removeListener(CH.voiceAudioEvent, wrapped);
  },
  onVoiceSay(listener) {
    const wrapped = (_event: unknown, payload: VoiceSayCommand) => listener(payload);
    ipcRenderer.on(CH.voiceSayEvent, wrapped);
    return () => void ipcRenderer.removeListener(CH.voiceSayEvent, wrapped);
  },
  onVoiceAccepted(listener) {
    const wrapped = (_event: unknown, payload: { level?: unknown }) => listener(payload?.level === 'quiet' ? 'quiet' : 'normal');
    ipcRenderer.on(CH.voiceAcceptedEvent, wrapped);
    return () => void ipcRenderer.removeListener(CH.voiceAcceptedEvent, wrapped);
  },
  onVoiceStop(listener) {
    const wrapped = () => listener();
    ipcRenderer.on(CH.voiceStopEvent, wrapped);
    return () => void ipcRenderer.removeListener(CH.voiceStopEvent, wrapped);
  },
  onVoiceState(listener) {
    const wrapped = (_event: unknown, payload: VoiceState) => listener(payload);
    ipcRenderer.on(CH.voiceEvent, wrapped);
    return () => void ipcRenderer.removeListener(CH.voiceEvent, wrapped);
  },
  onChatEvent(listener) {
    const wrapped = (_event: unknown, payload: ChatEvent) => listener(payload);
    ipcRenderer.on(CH.chatEvent, wrapped);
    return () => void ipcRenderer.removeListener(CH.chatEvent, wrapped);
  },
  onState(listener) {
    const wrapped = (_event: unknown, payload: AppState) => listener(payload);
    ipcRenderer.on(CH.stateEvent, wrapped);
    return () => void ipcRenderer.removeListener(CH.stateEvent, wrapped);
  },
};

contextBridge.exposeInMainWorld('magnus', Object.freeze(bridge));
