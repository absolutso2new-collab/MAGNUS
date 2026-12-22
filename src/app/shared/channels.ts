/** IPC channel names. Plain constants: the preload scripts import this file, so it must stay tiny. */
export const CH = {
  chatSend: 'chat:send',
  chatStop: 'chat:stop',
  chatHistory: 'chat:history',
  /** chat window: start a new dialog (a boundary; nothing is deleted) */
  chatNewDialog: 'chat:new-dialog',
  appState: 'app:state',
  externalOpen: 'external:open',
  privateGet: 'settings:private-get',
  privateSet: 'settings:private-set',
  permissionsGet: 'permissions:get',
  permissionsSet: 'permissions:set',
  limitsGet: 'limits:get',
  limitsSet: 'limits:set',
  limitsOrderSet: 'limits:order-set',
  killGet: 'kill:get',
  killTrigger: 'kill:trigger',
  killResume: 'kill:resume',
  killRetryHotkey: 'kill:retry-hotkey',
  killWaiveHotkey: 'kill:waive-hotkey',
  connectionsGet: 'connections:get',
  connectionsSet: 'connections:set',
  connectionsRemove: 'connections:remove',
  connectionsProbe: 'connections:probe',
  connectionsProbeTool: 'connections:probe-tool',
  /** chat window: the model of DeepSeek / OpenRouter */
  modelsGet: 'models:get',
  modelsSet: 'models:set',
  modelsHide: 'models:hide',
  /** chat window: the tool registry, read-only */
  toolsGet: 'tools:get',
  /** chat window: the MCP frame (no servers, read-only) */
  mcpGet: 'mcp:get',
  /** chat window: the owner's switches on the MCP screen. Servers are never added with their own command from here; only the built-in preset. */
  mcpServerSet: 'mcp:server-set',
  mcpToolSet: 'mcp:tool-set',
  mcpCheck: 'mcp:check',
  mcpPresetAdd: 'mcp:preset-add',
  mcpCommandConfirm: 'mcp:command-confirm',
  mcpStudioSet: 'mcp:studio-set',
  mcpStudiosList: 'mcp:studios-list',
  /** chat window: the memory of the owner (notes written only by the owner's clicks) */
  /** chat window: the owner's consent to send data to DeepSeek / OpenRouter */
  /** chat window: the counter of calls and tokens, and the daily cap per provider */
  usageGet: 'usage:get',
  usageLimitSet: 'usage:limit-set',
  /** chat window: "Запускать вместе с Windows" (installed app only) */
  autostartGet: 'autostart:get',
  autostartSet: 'autostart:set',
  consentGet: 'consent:get',
  consentSet: 'consent:set',
  memoryGet: 'memory:get',
  memoryAdd: 'memory:add',
  memoryUpdate: 'memory:update',
  memoryDelete: 'memory:delete',
  memoryClear: 'memory:clear',
  /** "Запомнить" on a message of the owner */
  memoryFromMessage: 'memory:from-message',
  /** the queue of notes suggested from the internet: approve (maybe edited) or reject; the switch for approving without asking */
  memoryProposalDecide: 'memory:proposal-decide',
  memoryAutoApprove: 'memory:auto-approve-set',
  playbookDecide: 'playbook:decide',
  /** chat window: the browser of Magnus (state, the stop button, the switch for private mode); read-only apart from these */
  browserGet: 'browser:get',
  browserStop: 'browser:stop',
  browserSettings: 'browser:settings-set',
  browserShot: 'browser:shot',
  /** the sign-ins of the owner in the browser of Magnus (level 3): the switch, the window to sign in by hand, clearing */
  browserProfileGet: 'browser:profile-get',
  browserProfileSet: 'browser:profile-set',
  browserLoginOpen: 'browser:login-open',
  browserProfileClear: 'browser:profile-clear',
  logsList: 'logs:list',
  logsRead: 'logs:read',
  /** chat window: bring the approval window to the front */
  approvalShow: 'approvals:show',
  /** chat window: read the access level, open the access window (it cannot change anything) */
  accessGet: 'access:get',
  accessShow: 'access:show',
  /** chat window: the Stop button (back to level 1); it can only lower the level */
  accessStop: 'access:stop',
  /** main window, Settings: how long level 3 lasts and the tick for system folders (neither turns a level on) */
  accessSettings: 'access:settings',
  /** chat window and Settings: which models may answer (the choice under the input and the default) */
  modelSetGet: 'modelset:get',
  modelSetSet: 'modelset:set',
  /** Settings: the local model (the installed ones come from Ollama on this computer) */
  localModelGet: 'localmodel:get',
  localModelSet: 'localmodel:set',
  localVisionModelGet: 'local-vision-model:get',
  localVisionModelSet: 'local-vision-model:set',
  /** R3: the search for local models (Ollama, LM Studio, ...), the start of Ollama, the test request to a local model */
  discoverGet: 'discover:get',
  discoverStartOllama: 'discover:start-ollama',
  setupGet: 'setup:get',
  setupRun: 'setup:run',
  localModelCheck: 'localmodel:check',
  /** the tab "Автомат": the state, the owner's buttons and settings. The agent has no way here. */
  automatGet: 'automat:get',
  automatStart: 'automat:start',
  automatStop: 'automat:stop',
  automatExtend: 'automat:extend',
  automatSettings: 'automat:settings',
  automatNoAsk: 'automat:no-ask',
  automatRollback: 'automat:rollback',
  automatSnapshot: 'automat:snapshot',
  automatStopProcess: 'automat:stop-process',
  automatAppsSet: 'automat:apps-set',
  automatAppsFind: 'automat:apps-find',
  automatRestart: 'automat:restart-admin',
  automatCheckpoint: 'automat:checkpoint',
  automatShot: 'automat:shot',
  /** the one switch "Авто" (stage 12): the owner's click in the main window */
  automatAuto: 'automat:auto',
  automatEvent: 'automat:event',
  /** access window only */
  accessState: 'access-win:state',
  accessPick: 'access-win:pick',
  accessRemove: 'access-win:remove',
  accessRequest: 'access-win:request',
  accessConfirm: 'access-win:confirm',
  accessChallenge: 'access-win:challenge',
  accessCancel: 'access-win:cancel',
  accessDisable: 'access-win:disable',
  /** access window only: the files marked as made from personal data */
  accessTaintList: 'access-win:taint-list',
  accessTaintClear: 'access-win:taint-clear',
  /** approval window only */
  approvalSnapshot: 'approval:snapshot',
  approvalDecide: 'approval:decide',
  approvalKill: 'approval:kill',
  /** chat window: voice state, consent, settings, mute, playback state, stop speaking */
  voiceGet: 'voice:get',
  voiceConsentSet: 'voice:consent-set',
  voiceSettingsSet: 'voice:settings-set',
  voiceMuteSet: 'voice:mute-set',
  voicePresence: 'voice:presence',
  voiceMigrationAck: 'voice:migration-ack',
  voiceHintAck: 'voice:hint-ack',
  voicePlayback: 'voice:playback',
  voiceStopSpeech: 'voice:stop-speech',
  voiceTimingGet: 'voice:timing-get',
  voiceTtsCheck: 'voice:tts-check',
  voiceDebugGet: 'voice:debug-get',
  voiceDebugSave: 'voice:debug-save',
  /** the keys of the voice services with their own key: which are set, set one, remove one (the value never comes back) */
  voiceKeysGet: 'voice:keys-get',
  voiceKeySet: 'voice:key-set',
  voiceKeyRemove: 'voice:key-remove',
  /** main -> renderer events */
  chatEvent: 'chat:event',
  stateEvent: 'app:state-event',
  approvalEvent: 'approval:event',
  permissionsEvent: 'permissions:event',
  limitsEvent: 'limits:event',
  killEvent: 'kill:event',
  connectionsEvent: 'connections:event',
  accessEvent: 'access:event',
  voiceEvent: 'voice:event',
  browserEvent: 'browser:event',
  memoryEvent: 'memory:event',
  /** chat window -> main: one recorded utterance for the recogniser (only while the microphone is on) */
  voiceUtterance: 'voice:utterance',
  /** main -> chat window: a piece of synthesised speech to play; speak this with the Windows voice; the short tone; cut all sound now */
  voiceAudioEvent: 'voice:audio',
  voiceSayEvent: 'voice:say',
  voiceAcceptedEvent: 'voice:accepted',
  voiceStopEvent: 'voice:stop',
} as const;

/** Channels the chat window may call. */
export const INVOKE_CHANNELS = [CH.chatSend, CH.chatStop, CH.chatHistory, CH.chatNewDialog, CH.appState, CH.externalOpen, CH.privateGet, CH.privateSet, CH.approvalShow, CH.permissionsGet, CH.permissionsSet, CH.limitsGet, CH.limitsSet, CH.limitsOrderSet, CH.killGet, CH.killTrigger, CH.killResume, CH.killRetryHotkey, CH.killWaiveHotkey, CH.connectionsGet, CH.connectionsSet, CH.connectionsRemove, CH.connectionsProbe, CH.logsList, CH.logsRead, CH.accessGet, CH.accessShow, CH.accessStop, CH.accessSettings, CH.modelSetGet, CH.modelSetSet, CH.localModelGet, CH.localModelSet, CH.localVisionModelGet, CH.localVisionModelSet, CH.discoverGet, CH.discoverStartOllama, CH.localModelCheck, CH.toolsGet, CH.mcpGet, CH.mcpServerSet, CH.mcpToolSet, CH.mcpCheck, CH.mcpPresetAdd, CH.mcpCommandConfirm, CH.mcpStudioSet, CH.mcpStudiosList, CH.memoryGet, CH.memoryAdd, CH.memoryUpdate, CH.memoryDelete, CH.memoryClear, CH.memoryFromMessage, CH.memoryProposalDecide, CH.memoryAutoApprove, CH.playbookDecide, CH.browserGet, CH.browserStop, CH.browserSettings, CH.browserShot, CH.browserProfileGet, CH.browserProfileSet, CH.browserLoginOpen, CH.browserProfileClear, CH.consentGet, CH.consentSet, CH.usageGet, CH.usageLimitSet, CH.connectionsProbeTool, CH.modelsGet, CH.modelsSet, CH.modelsHide, CH.autostartGet, CH.autostartSet, CH.voiceGet, CH.voiceConsentSet, CH.voiceSettingsSet, CH.voiceMuteSet, CH.voicePresence, CH.voiceMigrationAck, CH.voiceHintAck, CH.voicePlayback, CH.voiceStopSpeech, CH.voiceTimingGet, CH.voiceTtsCheck, CH.voiceDebugGet, CH.voiceDebugSave, CH.voiceKeysGet, CH.voiceKeySet, CH.voiceKeyRemove, CH.voiceUtterance, CH.automatGet, CH.automatStart, CH.automatStop, CH.automatExtend, CH.automatSettings, CH.automatNoAsk, CH.automatRollback, CH.automatSnapshot, CH.automatStopProcess, CH.automatAppsSet, CH.automatAppsFind, CH.automatRestart, CH.automatCheckpoint, CH.automatShot, CH.automatAuto, CH.setupGet, CH.setupRun] as const;

/** Channels only the access window may call, for the marked files. */
export const TAINT_INVOKE_CHANNELS = [CH.accessTaintList, CH.accessTaintClear] as const;

/** Channels only the approval window may call: the chat window is NOT trusted for them. */
export const APPROVAL_INVOKE_CHANNELS = [CH.approvalSnapshot, CH.approvalDecide, CH.approvalKill] as const;

/** Channels only the access window may call: the chat window is NOT trusted for them. */
export const ACCESS_INVOKE_CHANNELS = [CH.accessState, CH.accessPick, CH.accessRemove, CH.accessRequest, CH.accessConfirm, CH.accessChallenge, CH.accessCancel, CH.accessDisable] as const;
