import type { PlaybookDecideInput } from './playbooks.js';
import type { AccessReadBridge } from './access.js';
import { z } from 'zod';
import type { Limits } from '../../security/limits.js';
import type { PermissionKey, PermissionsState } from '../../security/permission-settings.js';
import type { LogFileInfo, LogPage, LogsReadInput } from './logs.js';
import type { McpState } from './mcp.js';
import type { MemoryAddInput, MemoryFromMessageInput, MemoryPanel, MemoryUpdateInput } from './memory.js';
import type { BrowserPanel, BrowserProfileInfo, BrowserShot } from './browser.js';
import type { ToolInfo } from './tools.js';
import type { UsagePanel } from './usage.js';
import type { ConnectionId, ConnectionsPanel, ProbeResult, ProbeTarget } from './connections.js';
import type { VoiceAudioChunk, VoiceSayCommand, VoiceSettingsPatch, VoiceState, VoiceKeysState, VoiceTimingSummary, VoiceTtsCheck, VoiceDebugReport } from './voice.js';
import type { OwnKeyProviderId } from './voice-providers.js';
import type { ModelSet, ModelSetSetInput } from './model-set.js';
import type { AppEntry, AutomatPanel, AutomatSettings, DangerCategory } from './computer.js';
import type { DiscoveryInfo, FitResult } from './discovery.js';
import type { SetupPlan, SetupRunInput } from './setup.js';

/** The local model as the window gets it. */
export interface LocalModelInfo {
  current: string;
  chosen: string | null;
  installed: string[];
  reachable: boolean;
  reason?: string;
  tools: 'json' | 'native';
}

/** The choice of models as the window gets it. */
export interface ModelSetState {
  dialog: ModelSet | undefined;
  default: ModelSet;
  effective: ModelSet;
}

export const MAX_MESSAGE_CHARS = 20_000;

/** Requests from the renderer. Strict: unknown properties are rejected. */
export const attachmentSchema = z.strictObject({
  name: z.string().min(1).max(260),
  mime: z.string().max(100),
  data: z.instanceof(Uint8Array),
});
export const chatSendSchema = z
  .strictObject({
    text: z.string().trim().max(MAX_MESSAGE_CHARS),
    private: z.boolean(),
    source: z.enum(['keyboard', 'voice']).optional(),
    attachments: z.array(attachmentSchema).max(8).optional(),
    full: z.boolean().optional(),
  })
  .refine((v) => v.text !== '' || (v.attachments?.length ?? 0) > 0, { message: 'Сообщение пустое' });
export const chatHistorySchema = z.strictObject({ before: z.number().int().positive().optional(), limit: z.number().int().min(1).max(100) });
export const emptySchema = z.strictObject({});
export const privateSetSchema = z.strictObject({ value: z.boolean() });
export const permissionSetSchema = z.strictObject({ key: z.enum(['read', 'write', 'cloud']), value: z.boolean() });
/** Strict: every limit, whole numbers, nothing else. The ranges are checked in main against the ceiling. */
export const limitsSetSchema = z.strictObject({
  steps: z.number().int(),
  tokens: z.number().int(),
  totalMs: z.number().int(),
  cloudFirstChunkMs: z.number().int(),
  cloudStepMs: z.number().int(),
  localFirstChunkMs: z.number().int(),
  localStepMs: z.number().int(),
  pages: z.number().int(),
  pageChars: z.number().int(),
});
/** Strict and short; the rules (known providers, Ollama last, only usable ones) are checked in main. */
export const providerOrderSetSchema = z.strictObject({
  order: z.array(z.string().max(32)).max(8),
  disabled: z.array(z.string().max(32)).max(8),
});
/** Strict and short; the rules (a known provider that needs consent) are checked in main. */
export const autostartSetSchema = z.strictObject({ value: z.boolean() });
export const consentSetSchema = z.strictObject({ provider: z.string().max(32), value: z.boolean() });
export const localModelSetSchema = z.strictObject({ model: z.string().min(1).max(100).nullable() });
export const externalOpenSchema = z.strictObject({ url: z.string().min(1).max(2048) });

export type ChatSendInput = z.infer<typeof chatSendSchema>;
export type ChatHistoryInput = z.infer<typeof chatHistorySchema>;
export type ProviderOrderInput = z.infer<typeof providerOrderSetSchema>;

/** What the window gets about the models of DeepSeek and OpenRouter. */
export interface ModelChoiceInfo {
  chosen: Record<string, string>;
  hidden?: Record<string, string[]>;
  lists: Record<string, string[]>;
  known: Record<string, string[]>;
}
export interface ToolProbeInfo {
  target: 'deepseek' | 'openrouter';
  verdict: 'ok' | 'fail';
  ms?: number;
  reason: string;
}

export type MessageStatus = 'ok' | 'stopped' | 'error';

/** One tool call of an answer, as our code saw it in the real event stream (never from the words of the model). */
export interface ToolNote {
  tool: string;
  /** ok: it ran and returned; error: it ran and failed or was refused; not_run: it was asked for but never ran (declined, revoked, cut short). */
  status: 'ok' | 'error' | 'not_run';
  /** Short, masked arguments (a path, a query). Never the text of a file. */
  args?: string;
  /** Short, masked beginning of the result. */
  preview?: string;
  /** How long the call took, in milliseconds. */
  ms?: number;
}

export interface FallbackNote {
  provider: string;
  /** error kind from the router, e.g. "location", "rate_limit", "timeout" */
  reason: string;
}

export interface ChatMessage {
  id: number;
  ts: number;
  /** "system": a notice from the app (for example a closed approval request). Never sent to a model. */
  role: 'user' | 'assistant' | 'system';
  text: string;
  /** Sent in "private" mode (user message) or answering such a message (assistant message). */
  private: boolean;
  status: MessageStatus;
  /** The model that answered (assistant messages). */
  provider?: string;
  model?: string;
  /** Models that were tried before the answering one, and why they were skipped. */
  fallbacks?: FallbackNote[];
  /** Tool calls of this answer. Missing = no data (messages from before this was recorded); [] = no tool was called. */
  tools?: ToolNote[];
}

export type Phase = 'idle' | 'thinking' | 'awaiting_approval' | 'stopped';

export interface AppState {
  phase: Phase;
  /** The running request is private. */
  private: boolean;
  runId?: string;
}

/** Where a kill came from (goes to the journal). */
export type KillSource = 'hotkey' | 'tray' | 'button' | 'approval_window';

export interface KillState {
  /** The kill switch stopped the app; only "Продолжить" leaves this state. */
  stopped: boolean;
  /** registered: the hotkey works. unavailable: it could not be registered (Write is blocked). waived: the owner went on without it until restart. */
  hotkey: 'registered' | 'unavailable' | 'waived';
  stoppedAt?: number;
  source?: KillSource;
}

/** One provider of the read-only list in the limits panel. */
export interface ProviderRow {
  id: string;
  kind: 'cloud' | 'local';
  model: string;
  available: boolean;
  /** Why it is paused (router error kind), when it is. */
  cooldownKind?: string;
  /** Time left of the pause, in milliseconds. */
  retryInMs?: number;
  /** The owner's switch (cloud providers that can be used; Ollama is always on). Missing on a blocked row. */
  enabled?: boolean;
  /** Why the provider cannot be used or chosen (no key, not allowed by the environment, MAGNUS_CLOUD=off). The row is grey and has no controls. */
  blocked?: string;
  /** Shown next to a usable provider that may fail (Gemini without a proxy). Does not block anything. */
  warning?: string;
}

export interface LimitsPanel {
  ceiling: Limits;
  current: Limits;
  providers: ProviderRow[];
}

/** main -> renderer */
export type ChatEvent =
  /** What the running task has spent so far. */
  | { type: 'usage'; runId: string; steps: number; tokens: number; elapsedMs: number }
  | { type: 'context'; used: number; window: number }
  | { type: 'context-clear' }
  | { type: 'user-message'; message: ChatMessage }
  | { type: 'notice'; message: ChatMessage }
  | { type: 'delta'; runId: string; text: string }
  | { type: 'tool'; runId: string; tool: string; state: 'call' | 'result' | 'error' | 'not_run' | 'waiting'; toolCallId?: string; argsSummary?: string; preview?: string }
  | { type: 'done'; runId: string; message: ChatMessage }
  /** "Новый диалог": the window shows an empty chat; nothing was deleted. */
  | { type: 'dialog-reset' };

/** Result of every invoke: errors carry a short safe message, never internals. */
export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: string };

/** The bridge the preload script exposes as window.magnus. */
export interface MagnusBridge extends AccessReadBridge {
  readonly apiVersion: number;
  /** The tab "Автомат". Optional: older test doubles have none of it. */
  getAutomat?(): Promise<IpcResult<AutomatPanel>>;
  startAutomat?(): Promise<IpcResult<{ ok: boolean; text?: string }>>;
  stopAutomat?(): Promise<IpcResult<AutomatPanel>>;
  extendAutomat?(): Promise<IpcResult<{ ok: boolean; text?: string }>>;
  setAutomatSettings?(input: Partial<Omit<AutomatSettings, 'noAsk'>>): Promise<IpcResult<AutomatPanel>>;
  setAutomatNoAsk?(input: { category: DangerCategory; noAsk: boolean }): Promise<IpcResult<AutomatPanel>>;
  rollbackAutomat?(input: { folder: string; id: string }): Promise<IpcResult<{ ok: boolean; text: string }>>;
  snapshotAutomat?(input: { label?: string }): Promise<IpcResult<{ ok: boolean; text: string }>>;
  stopAutomatProcess?(input: { id: string }): Promise<IpcResult<AutomatPanel>>;
  setAutomatApps?(input: { apps: AppEntry[] }): Promise<IpcResult<AutomatPanel>>;
  findAutomatApps?(): Promise<IpcResult<AutomatPanel>>;
  restartAsAdmin?(): Promise<IpcResult<{ ok: boolean; text?: string }>>;
  decideCheckpoint?(input: { continue: boolean }): Promise<IpcResult<AutomatPanel>>;
  getAutomatShot?(): Promise<IpcResult<{ shot: number; jpeg: string | null }>>;
  /** The one switch "Авто": everything on in one click, or everything off. */
  setAutoMode?(input: { on: boolean }): Promise<IpcResult<{ ok: boolean; text?: string }>>;
  onAutomat?(listener: (panel: AutomatPanel) => void): () => void;
  sendMessage(input: ChatSendInput): Promise<IpcResult<{ runId: string }>>;
  stop(): Promise<IpcResult<Record<string, never>>>;
  loadHistory(input: ChatHistoryInput): Promise<IpcResult<{ messages: ChatMessage[] }>>;
  /** "Новый диалог": a boundary; the earlier messages stay stored but are neither shown nor sent to a model. */
  newDialog(): Promise<IpcResult<Record<string, never>>>;
  getState(): Promise<IpcResult<AppState>>;
  openExternal(url: string): Promise<IpcResult<Record<string, never>>>;
  /** Brings the approval window to the front. */
  showApprovals(): Promise<IpcResult<Record<string, never>>>;
  /** Private mode: the stored state (ON at the first start). */
  getPrivateMode(): Promise<IpcResult<{ value: boolean }>>;
  setPrivateMode(value: boolean): Promise<IpcResult<Record<string, never>>>;
  /** Read / Write / Cloud with the environment ceiling (locked + reason). */
  getPermissions(): Promise<IpcResult<PermissionsState>>;
  setPermission(input: { key: PermissionKey; value: boolean }): Promise<IpcResult<Record<string, never>>>;
  onPermissions(listener: (state: PermissionsState) => void): () => void;
  getKillState(): Promise<IpcResult<KillState>>;
  /** The Stop-all button. */
  killSwitch(): Promise<IpcResult<Record<string, never>>>;
  /** "Продолжить" after a kill. */
  resumeAfterKill(): Promise<IpcResult<Record<string, never>>>;
  retryKillHotkey(): Promise<IpcResult<Record<string, never>>>;
  continueWithoutKillHotkey(): Promise<IpcResult<Record<string, never>>>;
  onKillState(listener: (state: KillState) => void): () => void;
  getLimits(): Promise<IpcResult<LimitsPanel>>;
  setLimits(limits: Limits): Promise<IpcResult<Record<string, never>>>;
  /** The order of the model providers: cloud ones in the owner's order, then "ollama" last; `disabled` are the cloud ones switched off. */
  setProviderOrder(input: ProviderOrderInput): Promise<IpcResult<Record<string, never>>>;
  onLimits(listener: (panel: LimitsPanel) => void): () => void;
  /** API keys and the proxy: only "set / not set" and the source come back, never a value. */
  getConnections(): Promise<IpcResult<ConnectionsPanel>>;
  /** The value goes to main and is stored in the keyring. */
  setConnection(input: { id: ConnectionId; value: string }): Promise<IpcResult<ConnectionsPanel>>;
  removeConnection(input: { id: ConnectionId }): Promise<IpcResult<ConnectionsPanel>>;
  /** A live request to the provider (Gemini through the proxy, Groq directly). Only on the owner's button. */
  probeConnection(input: { target: ProbeTarget }): Promise<IpcResult<ProbeResult>>;
  onConnections(listener: (panel: ConnectionsPanel) => void): () => void;
  /** The log tab: read-only, newest first, secrets cut out again in main. */
  /** The tool registry (read-only), for the status panel. */
  getTools(): Promise<IpcResult<{ tools: ToolInfo[] }>>;
  /** The owner's consent per provider that needs it (DeepSeek, OpenRouter). Without it the key is not given to the agent. */
  /** Calls and tokens per provider today, and the daily caps. Numbers only. */
  getUsage(): Promise<IpcResult<UsagePanel>>;
  /** A daily cap in tokens for one cloud provider; null removes it. */
  setUsageLimit(input: { provider: string; tokens: number | null }): Promise<IpcResult<UsagePanel>>;
  /** The chosen models and the lists of the last good checks (DeepSeek, OpenRouter). */
  getModels(): Promise<IpcResult<ModelChoiceInfo>>;
  setModel(input: { provider: string; model: string | null }): Promise<IpcResult<ModelChoiceInfo>>;
  /** Takes a model out of the list of a provider (a name) or puts all of them back (null). */
  hideModel(input: { provider: string; model: string | null }): Promise<IpcResult<ModelChoiceInfo>>;
  /** One safe tool-call test (list_dir, nothing is run) for DeepSeek or OpenRouter, by the owner's button. */
  probeTool(input: { target: 'deepseek' | 'openrouter' }): Promise<IpcResult<ToolProbeInfo>>;
  /** Start with Windows (off by default; only the installed app can turn it on). */
  getAutostart(): Promise<IpcResult<{ available: boolean; enabled: boolean }>>;
  /** Which models may answer: the choice of this dialog, the default and what a request uses now. */
  getModelSet(): Promise<IpcResult<ModelSetState>>;
  /** The sign-ins of the owner in the browser of Magnus. */
  getBrowserProfile(): Promise<IpcResult<BrowserProfileInfo>>;
  setBrowserProfile(input: { enabled: boolean; accepted: boolean }): Promise<IpcResult<BrowserProfileInfo>>;
  openBrowserLogin(input: { url: string }): Promise<IpcResult<BrowserProfileInfo>>;
  clearBrowserProfile(): Promise<IpcResult<BrowserProfileInfo>>;
  /** The local model: the installed ones (from Ollama on this computer), the current one and how it calls tools. */
  getLocalModel(): Promise<IpcResult<LocalModelInfo>>;
  setLocalModel(input: { model: string | null }): Promise<IpcResult<LocalModelInfo>>;
  getLocalVisionModel(): Promise<IpcResult<LocalModelInfo>>;
  setLocalVisionModel(input: { model: string | null }): Promise<IpcResult<LocalModelInfo>>;
  /** R3: looks for local models on this computer (only 127.0.0.1); connects nothing. */
  discoverModels(input: { force: boolean }): Promise<IpcResult<DiscoveryInfo>>;
  /** First run: what is missing on this computer (Ollama, a main model for this video card, the picture model) and the progress of the install. */
  getSetup(): Promise<IpcResult<SetupPlan>>;
  runSetup(input: SetupRunInput): Promise<IpcResult<{ ok: boolean; text: string }>>;
  /** R3: the owner pressed "Запустить": starts Ollama from its usual place. */
  startOllama(): Promise<IpcResult<{ ok: boolean; text: string }>>;
  /** R3: one test request to the chosen local model. */
  checkLocalModel(input: { model: string }): Promise<IpcResult<FitResult>>;
  setModelSet(input: ModelSetSetInput): Promise<IpcResult<ModelSetState>>;
  setAutostart(input: { value: boolean }): Promise<IpcResult<{ available: boolean; enabled: boolean }>>;
  getConsent(): Promise<IpcResult<Record<string, boolean>>>;
  setConsent(input: { provider: string; value: boolean }): Promise<IpcResult<Record<string, boolean>>>;
  /** The memory of the owner (notes). Every call returns the whole panel; a refusal comes as a readable text. */
  getMemory(): Promise<IpcResult<MemoryPanel>>;
  addMemory(input: MemoryAddInput): Promise<IpcResult<MemoryPanel>>;
  updateMemory(input: MemoryUpdateInput): Promise<IpcResult<MemoryPanel>>;
  /** "Запомнить" on a message of the owner: main checks the message (not private, written by the owner) and the confirmed text. */
  rememberMessage(input: MemoryFromMessageInput): Promise<IpcResult<MemoryPanel>>;
  deleteMemory(id: number): Promise<IpcResult<MemoryPanel>>;
  /** Deletes everything (the call itself carries the confirmation; the window asks the owner twice before it). */
  clearMemory(): Promise<IpcResult<MemoryPanel>>;
  /** The queue "Предложенные": the owner approves (maybe edited) or rejects a note suggested from the internet. */
  decideProposal(input: { id: number; action: 'approve' | 'reject'; title?: string; text?: string; cloudOk?: boolean }): Promise<IpcResult<MemoryPanel>>;
  /** Approve suggested notes without asking (off by default). */
  setAutoApprove(input: { value: boolean }): Promise<IpcResult<MemoryPanel>>;
  /** The routines: the owner approves (maybe edited), rejects or deletes. */
  decidePlaybook(input: PlaybookDecideInput): Promise<IpcResult<MemoryPanel>>;
  onMemory(listener: (panel: MemoryPanel) => void): () => void;
  /** The browser of Magnus: what it does now, the history of steps, the stop button, the private-mode switch. */
  getBrowser(): Promise<IpcResult<BrowserPanel>>;
  stopBrowser(): Promise<IpcResult<BrowserPanel>>;
  getBrowserShot(): Promise<IpcResult<BrowserShot>>;
  setBrowserSettings(input: { allowInPrivate: boolean }): Promise<IpcResult<BrowserPanel>>;
  onBrowser(listener: (panel: BrowserPanel) => void): () => void;
  /** The MCP frame (read-only; no server is connected). */
  getMcp(): Promise<IpcResult<McpState>>;
  setMcpServer(input: { id: string; enabled: boolean }): Promise<IpcResult<McpState>>;
  setMcpTool(input: { id: string; tool: string; enabled: boolean }): Promise<IpcResult<McpState>>;
  checkMcp(input: { id: string }): Promise<IpcResult<{ ok: boolean; text: string }>>;
  addMcpPreset(input: { preset: 'roblox-studio' }): Promise<IpcResult<McpState>>;
  confirmMcpCommand(input: { id: string; commandHash: string }): Promise<IpcResult<McpState>>;
  setMcpStudio(input: { id: string; studioId: string }): Promise<IpcResult<McpState>>;
  listMcpStudios(input: { id: string }): Promise<IpcResult<{ ok: boolean; text: string }>>;
  listLogs(): Promise<IpcResult<{ files: LogFileInfo[] }>>;
  readLogs(input: LogsReadInput): Promise<IpcResult<LogPage>>;
  getVoiceState(): Promise<IpcResult<VoiceState>>;
  setVoiceConsent(input: { value: boolean }): Promise<IpcResult<VoiceState>>;
  setVoiceSettings(input: VoiceSettingsPatch): Promise<IpcResult<VoiceState>>;
  setVoiceMuted(input: { value: boolean }): Promise<IpcResult<VoiceState>>;
  /** The window tells main whether the "Чат" tab is shown and the window is visible (the microphone waits otherwise). */
  setVoicePresence(input: { chatVisible: boolean }): Promise<IpcResult<VoiceState>>;
  ackVoiceMigration(): Promise<IpcResult<VoiceState>>;
  ackVoiceHint(): Promise<IpcResult<VoiceState>>;
  /** The window tells main whether it is playing sound (the microphone must not hear Magnus). */
  setVoicePlayback(input: { playing: boolean }): Promise<IpcResult<Record<string, never>>>;
  stopVoiceSpeech(): Promise<IpcResult<Record<string, never>>>;
  /** Timings of the last voice exchanges (numbers only). */
  getVoiceTiming(): Promise<IpcResult<VoiceTimingSummary>>;
  /** The check button: one short request to every Gemini TTS route; the result in words. */
  checkVoiceTts(): Promise<IpcResult<VoiceTtsCheck>>;
  /** Numbers about the edges of the last cloud answer (no text, no keys). */
  getVoiceDebug(): Promise<IpcResult<VoiceDebugReport>>;
  /** Writes the last cloud answer as a WAV into the temp folder. */
  saveVoiceDebug(): Promise<IpcResult<{ ok: boolean; message: string; path?: string }>>;
  /** Keys of the voice services with their own key: only "set / not set" comes back, never a value. */
  getVoiceKeys(): Promise<IpcResult<VoiceKeysState>>;
  setVoiceKey(input: { provider: OwnKeyProviderId; value: string }): Promise<IpcResult<VoiceKeysState>>;
  removeVoiceKey(input: { provider: OwnKeyProviderId }): Promise<IpcResult<VoiceKeysState>>;
  onVoiceState(listener: (state: VoiceState) => void): () => void;
  /** One recorded utterance (16 kHz mono 16-bit PCM). Main ignores it unless the microphone is on. `probe`: recorded while Magnus speaks. */
  sendVoiceUtterance(pcm: Uint8Array, probe?: boolean): Promise<IpcResult<Record<string, never>>>;
  onVoiceAudio(listener: (chunk: VoiceAudioChunk) => void): () => void;
  onVoiceSay(listener: (cmd: VoiceSayCommand) => void): () => void;
  onVoiceAccepted(listener: (level: 'quiet' | 'normal') => void): () => void;
  onVoiceStop(listener: () => void): () => void;
  onChatEvent(listener: (event: ChatEvent) => void): () => void;
  onState(listener: (state: AppState) => void): () => void;
}
