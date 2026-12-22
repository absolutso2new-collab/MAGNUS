import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { Mastra } from '@mastra/core/mastra';
import { LibSQLStore } from '@mastra/libsql';
import { presetById, presetKeyNames } from '../../config/provider-presets.js';
import { createBrokerFetch } from './broker-fetch.js';
import { loadConfig } from '../../config/providers.js';
import { createAppLogger } from '../../core/app-log.js';
import { createLoopbackGuardFetch, guardProviderFetches } from '../../core/host-guard.js';
import { createModelFactories, resolveGeminiProxy } from '../../core/model-factories.js';
import type { ModelFactories } from '../../core/models.js';
import { redact } from '../../core/redact.js';
import { createMagnus } from '../../mastra/agent.js';
import { createActionLog } from '../../security/action-log.js';
import { pruneOutsideBackups, realPathForApproval } from '../../security/file-ops.js';
import { defaultZoneConfig } from '../../security/zones.js';
import { protectCodeRoot } from '../main/runtime-paths.js';
import { createApprovalGate } from '../../security/approval-gate.js';
import { cleanupTempFiles } from '../../security/atomic-write.js';
import { KeyStoreError, type KeyStore } from '../../security/key-store.js';
import { AUTOMAT_RUN_CEILING, ceilingFromEnv, clampLimits, type Limits } from '../../security/limits.js';
import { clampRunOrder } from '../../security/provider-order.js';
import type { FromAgent, ToAgent } from '../shared/agent-protocol.js';
import type { HostTool } from '../shared/browser.js';
import { withModelCallHook } from './model-call-hook.js';
import { removeStaleRunStorage } from './run-storage.js';
import { createAccessHolder } from './run-access.js';
import { createRunner, type Runner } from './runner.js';

type Init = Extract<ToAgent, { type: 'init' }>;

/** A read-only key store over the values main sent in the init message (memory only). */
function memoryKeyStore(values: Readonly<Record<string, string>>): KeyStore {
  const readOnly = () => {
    throw new KeyStoreError('The agent process cannot change secrets');
  };
  return { get: (name) => values[name], set: readOnly, delete: readOnly };
}

/**
 * Everything the agent process does, without Electron: builds the agent from the init message and handles
 * run/abort. The keys exist only in this object's memory; they are never written to process.env.
 */
export function createAgentHost(opts: {
  init: Init;
  post: (message: FromAgent) => void;
  factories?: ModelFactories;
  /** Where Mastra keeps the runs that wait for an approval (default: data\agent-runs.db). */
  storageUrl?: string;
}) {
  const { init } = opts;
  // the keys of the registry that main sent: they only feed the config and the model factories, never process.env
  const keyEnv: Record<string, string> = Object.fromEntries(presetKeyNames().flatMap((name) => (init.secrets[name] ? [[name, init.secrets[name]!]] : [])));
  const config = loadConfig({ ...init.env, ...keyEnv }, init.projectRoot);
  mkdirSync(config.sandboxDir, { recursive: true });
  cleanupTempFiles(config.sandboxDir); // leftovers of a write that was interrupted by a crash
  pruneOutsideBackups(config.backupDir, Date.now()); // old copies of personal files overwritten outside the sandbox

  const proxy = resolveGeminiProxy(memoryKeyStore(init.secrets));
  const secrets = [...config.secrets, ...proxy.secrets];
  // the key broker: in the app the requests of the cloud models go to main, and the keys above are only placeholders
  const brokerFetch = init.broker === true ? createBrokerFetch((m) => opts.post(m)) : undefined;
  const secretHashes = new Set(init.secretHashes ?? []);
  const redactText = (t: string) => redact(t, secrets);

  // runner is created below; the hook only runs later, when a model call happens
  let runner: Runner | undefined;
  const appLog = withModelCallHook(createAppLogger({ dir: config.logsDir, secrets }), (taskId, info) => runner?.noteModelCall(taskId, info));
  const actionLog = createActionLog({ file: path.join(config.logsDir, 'actions.jsonl'), secrets });

  // The environment is a hard ceiling: a permission can be off in the app only if it is on there too.
  const permissions = {
    readFiles: init.permissions.readFiles && config.permissions.readFiles,
    writeFiles: init.permissions.writeFiles && config.permissions.writeFiles,
  };

  // The ceiling of the limits comes from the environment; main may only ask for less (cut again on every run).
  const limitsCeiling = ceilingFromEnv({ ...init.env });
  let currentLimits: Limits = { ...limitsCeiling };

  const gate = createApprovalGate();
  // The access of the run that works now. Set again from the message of every run; between runs it is level 1.
  const runAccess = createAccessHolder();
  // Calls to the MCP servers go to main and wait for its answer here. Nothing is decided in this process.
  const mcpWaiting = new Map<string, (r: { ok: boolean; text: string }) => void>();
  let mcpSeq = 0;
  // the browser and the queue of suggested notes live in main too
  const browserWaiting = new Map<string, (r: { ok: boolean; text: string; image?: string }) => void>();
  let browserSeq = 0;
  const computerWaiting = new Map<string, (r: { ok: boolean; text: string; image?: string }) => void>();
  let computerSeq = 0;
  const failAllComputer = (text: string) => {
    for (const [id, done] of [...computerWaiting]) {
      computerWaiting.delete(id);
      done({ ok: false, text });
    }
  };
  const failAllBrowser = (text: string) => {
    for (const [id, done] of [...browserWaiting]) {
      browserWaiting.delete(id);
      done({ ok: false, text });
    }
  };
  const failAllMcp = (text: string) => {
    for (const [id, done] of [...mcpWaiting]) {
      mcpWaiting.delete(id);
      done({ ok: false, text });
    }
  };
  // true once the run has held personal data (a read outside the sandbox or of a marked file): what it writes next is marked
  let runHoldsPersonalData = false;
  /** The request itself was marked "Приватно". */
  let runIsPrivate = false;
  /**
   * The owner's decision: at level 3 with the switch on, what the tools return may go to the cloud, and in a session of "Автомат" the run
   * acts freely. Then a read does not turn the run private and does not close the network. A request marked "Приватно" always keeps the old rule.
   */
  const dataStaysOpen = (): boolean => {
    const a = runAccess.get();
    return !runIsPrivate && a.level === 3 && ((a.cloudFiles === true && !a.localOnly) || a.automat === true);
  };
  const { agent, router, fileCtx } = createMagnus({
    zones: protectCodeRoot(defaultZoneConfig(init.projectRoot), { codeRoot: init.codeRoot ?? init.projectRoot, packaged: init.codeRoot !== undefined }),
    access: runAccess.get,
    onOutsideRead: () => {
      if (dataStaysOpen()) return;
      runHoldsPersonalData = true;
      runner?.noteOutsideRead();
      runner?.noteLocalData();
    },
    onPrivateData: () => {
      if (!dataStaysOpen()) runner?.noteLocalData();
    },
    onWrite: (realPath) => {
      if (!runHoldsPersonalData) return;
      runAccess.addTainted(realPath); // at once, in this process
      runner?.noteTaintedFile(realPath); // and main keeps the mark
    },
    limits: () => currentLimits,
    config,
    appLog,
    actionLog,
    factories: opts.factories ?? createModelFactories(config, keyEnv),
    // every cloud provider may call only its own host, over https, without redirects (P2)
    baseFetchFor: ((cloud) => (id: string) =>
      // the local model may only talk to this computer (a second lock behind the check of OLLAMA_HOST at start)
      id === 'ollama' ? createLoopbackGuardFetch({ onDeny: (host) => appLog.warn('a request of the local model to another computer was refused', { host }) }) : cloud(id))(
      guardProviderFetches({ baseFetchFor: brokerFetch ? (id) => (presetById(id) ? brokerFetch.fetchFor(id) : undefined) : proxy.baseFetchFor, onDeny: (provider, host) => appLog.warn('a model request to a host that is not allowed was refused', { provider, host }) }),
    ),
    permissions,
    gate,
    knownSecretHashes: () => secretHashes,
    mcp: {
      call: (req) =>
        new Promise((resolve) => {
          const callId = `m${++mcpSeq}`;
          const timer = setTimeout(() => {
            mcpWaiting.delete(callId);
            resolve({ ok: false, text: 'MCP не ответил вовремя.' });
          }, 5 * 60_000);
          mcpWaiting.set(callId, (r) => {
            clearTimeout(timer);
            resolve(r);
          });
          opts.post({ type: 'mcp_call', callId, ...req });
        }),
    },
    onMcpResult: () => {
      if (dataStaysOpen()) return;
      // an answer of an MCP server is data from outside the sandbox: this run, its question and its answer stay private
      runHoldsPersonalData = true;
      runner?.noteOutsideRead();
      runner?.noteLocalData();
    },
    computer: {
      call: (req) =>
        new Promise((resolve) => {
          const callId = `c${++computerSeq}`;
          computerWaiting.set(callId, resolve); // main keeps the time limits: a command may run long, an answer may wait for the owner
          opts.post({ type: 'computer_call', callId, ...req });
        }),
    },
    browser: {
      call: (req) =>
        new Promise((resolve) => {
          const callId = `b${++browserSeq}`;
          const timer = setTimeout(() => {
            browserWaiting.delete(callId);
            resolve({ ok: false, text: 'Браузер не ответил вовремя.' });
          }, 2 * 60_000);
          browserWaiting.set(callId, (r) => {
            clearTimeout(timer);
            resolve(r);
          });
          opts.post({ type: 'browser_call', callId, ...req, tool: req.tool as HostTool });
        }),
    },
  });
  // A run that waits for an approval is suspended into this storage: the agent must belong to a Mastra instance that has one.
  mkdirSync(path.join(config.projectRoot, 'data'), { recursive: true });
  if (opts.storageUrl === undefined) removeStaleRunStorage(path.join(config.projectRoot, 'data')); // no run survives a restart; the snapshots hold what tools read
  const mastra = new Mastra({
    agents: { magnus: agent },
    storage: new LibSQLStore({ id: 'magnus-agent-runs', url: opts.storageUrl ?? `file:${path.join(config.projectRoot, 'data', 'agent-runs.db').replace(/\\/g, '/')}` }),
  });
  router.setCloudEnabled((init.cloud ?? true) && config.cloudEnabled);
  const allowedCloud = config.providers.filter((p) => p.kind === 'cloud').map((p) => p.id);
  const registered = mastra.getAgent('magnus');
  runner = createRunner({ agent: registered as never, redactText, gate, realPathOf: (tool, args) => realPathForApproval(fileCtx, tool, args) });
  const run = runner;

  return {
    /** The registered agent (tests use it to look at suspended runs). */
    agent: registered,
    permissions,
    secrets,
    redactText,
    appLog,
    async handle(message: ToAgent): Promise<void> {
      if (message.type === 'run') {
        // A second run is refused before it touches anything: its level, limits, order and marks would replace the running run's.
        if (run.activeRunId() !== undefined) {
          opts.post({ type: 'event', runId: message.runId, event: { type: 'error', message: 'The agent is already working on another request' } });
          return;
        }
        // a session of "Автомат" has its own budget in main: its ceiling for one run is the budget of the session, not the ceiling of a plain request
        currentLimits = clampLimits(message.limits, message.access?.automat === true ? AUTOMAT_RUN_CEILING : limitsCeiling); // applies to this run and the next ones until main sends others
        // The owner's order, cut to what this process allows (env set + keys), set again for every run. Cloud off and "private" stay in the router.
        router.setOrder(clampRunOrder(message.providerOrder, allowedCloud));
        router.setLocalAllowed(message.allowLocal !== false); // a private request keeps the local model in the router itself
        // Level and folders from this very message; local-only from the providers this run really gets (never from the message)
        // A private run may carry personal text in its context (answers of earlier runs that read outside the sandbox):
        // everything it writes is marked, whether or not this run read anything (audit N1).
        runHoldsPersonalData = message.private === true;
        runIsPrivate = message.private === true;
        runAccess.begin(message.access, { private: message.private }, router, message.tainted);
        // A run that is local-only now (so it may read outside the sandbox) stays local for its whole life, even if
        // a cloud provider comes back or the owner turns Cloud on while it waits: the model list is rebuilt after an approval.
        const isPrivate = message.private === true || runAccess.get().localOnly;
        try {
          await run.run({ runId: message.runId, messages: message.messages, private: isPrivate, ...(message.access ? { access: message.access } : {}), ...(message.fullMode ? { fullMode: true } : {}), ...(message.compact ? { compact: true } : {}), ...(message.memory ? { memory: message.memory } : {}), ...(message.mcp ? { mcp: message.mcp } : {}) }, (runId, event) =>
            opts.post({ type: 'event', runId, event }),
          );
        } finally {
          runAccess.end(); // between runs nothing outside the sandbox is open
          // cooldowns change while a run works: the panel shows the state after it
          opts.post({ type: 'providers', providers: router.status().map((s) => ({ id: s.id, available: s.available, ...(s.kind ? { kind: s.kind } : {}), ...(s.retryInMs !== undefined ? { retryInMs: s.retryInMs } : {}) })) });
        }
      } else if (message.type === 'access') {
        // a change while a run works: level and folders are replaced at once, local-only stays as the run started
        runAccess.update(message);
      } else if (message.type === 'mcp_result') {
        const done = mcpWaiting.get(message.callId);
        mcpWaiting.delete(message.callId);
        done?.({ ok: message.ok, text: message.text });
      } else if (message.type === 'browser_result') {
        const done = browserWaiting.get(message.callId);
        browserWaiting.delete(message.callId);
        done?.({ ok: message.ok, text: message.text, ...(message.image ? { image: message.image } : {}) });
      } else if (message.type === 'computer_result') {
        const done = computerWaiting.get(message.callId);
        computerWaiting.delete(message.callId);
        done?.({ ok: message.ok, text: message.text, ...(message.image ? { image: message.image } : {}) });
      } else if (message.type === 'net_head' || message.type === 'net_chunk' || message.type === 'net_end' || message.type === 'net_error') {
        brokerFetch?.deliver(message);
      } else if (message.type === 'abort') {
        failAllMcp('Задача остановлена.');
        failAllBrowser('Задача остановлена.');
        failAllComputer('Задача остановлена.');
        run.abort(message.runId);
      } else if (message.type === 'approval_decision') {
        run.decide(message);
      } else if (message.type === 'permissions') {
        // the same object the toolset builder and every tool read: the change is seen at once, with the ceiling applied again
        permissions.readFiles = message.readFiles && config.permissions.readFiles;
        permissions.writeFiles = message.writeFiles && config.permissions.writeFiles;
        router.setCloudEnabled(message.cloud && config.cloudEnabled);
      }
    },
  };
}
