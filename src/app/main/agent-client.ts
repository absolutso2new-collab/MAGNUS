import { buildChildEnv, redactChildOutput } from './child-env.js';
import type { McpCallMessage } from '../shared/mcp.js';
import type { BrowserCallMessage } from '../shared/browser.js';
import type { ComputerCallMessage } from '../shared/computer.js';
import type { NetReply, NetRequest } from '../shared/key-broker.js';
import { fromAgentSchema, type AgentEvent, type RunAccessMessage, type AgentPermissions, type AgentRunRequest, type ApprovalDecisionMessage, type ProviderStatus, type ToAgent } from '../shared/agent-protocol.js';

/** What the chat service needs from the agent. */
export interface AgentClient {
  /** Resolves when the run has ended (finish, abort or error): the events go to `onEvent`. */
  run(req: AgentRunRequest, onEvent: (event: AgentEvent) => void): Promise<void>;
  abort(runId: string): void;
  /** The owner's decision about a waiting approval request (ids and hash only, never the arguments). */
  decideApproval(message: ApprovalDecisionMessage): void;
  /** The owner changed a permission. Never starts the process: a new process gets the current flags in its init message. */
  setPermissions?(permissions: AgentPermissions): void;
  /** The access level or folders changed. Never starts the process; every run carries the current access anyway. */
  setAccess?(access: RunAccessMessage): void;
  /** Hard stop of the agent process (the kill switch). */
  kill?(): void;
}

/** The part of Electron's UtilityProcess that we use (easy to fake in tests). */
export interface AgentProcessLike {
  postMessage(message: ToAgent): void;
  on(event: string, listener: (...args: any[]) => void): unknown;
  kill(): boolean;
  stdout?: { on(event: 'data', listener: (chunk: Buffer) => void): unknown } | null;
  stderr?: { on(event: 'data', listener: (chunk: Buffer) => void): unknown } | null;
}

export interface Logger {
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
}

/** Forks the agent process with a minimal environment: the parent's keys, tokens and proxy variables are not inherited. */
export function createSpawner(opts: {
  fork: (entry: string, args: string[], options: { env: Record<string, string>; stdio: 'pipe'; serviceName: string }) => AgentProcessLike;
  entryPath: string;
  parentEnv: Record<string, string | undefined>;
}): () => AgentProcessLike {
  return () => opts.fork(opts.entryPath, [], { env: buildChildEnv(opts.parentEnv), stdio: 'pipe', serviceName: 'magnus-agent' });
}

interface ActiveRun {
  runId: string;
  onEvent: (e: AgentEvent) => void;
  resolve: () => void;
  aborted: boolean;
}

export function createAgentClient(opts: {
  spawn: () => AgentProcessLike;
  buildInit: () => ToAgent;
  log: Logger;
  secrets: () => readonly (string | undefined)[];
  readyTimeoutMs?: number;
  /** The agent reports the order and cooldowns of the providers (after a run). */
  onProviders?: (providers: ProviderStatus[]) => void;
  /** A mark (tainted_file, outside_read) of a run that is no longer the active one: it must not be lost (audit N4). */
  onLateEvent?: (runId: string, event: AgentEvent) => void;
  /** The agent process asks for a tool of an MCP server. Main decides; the answer goes back as an mcp_result. */
  onMcpCall?: (msg: McpCallMessage) => Promise<{ ok: boolean; text: string }>;
  /** The agent process asks for a tool of the browser (or the queue of suggested notes). Main decides; the answer goes back as a browser_result. */
  onBrowserCall?: (msg: BrowserCallMessage) => Promise<{ ok: boolean; text: string; image?: string }>;
  /** The agent process asks for a tool of the computer. Main decides; the answer goes back as a computer_result. */
  onComputerCall?: (msg: ComputerCallMessage) => Promise<{ ok: boolean; text: string; image?: string }>;
  /** The requests of the cloud models: only main holds the keys. */
  broker?: { handle(m: NetRequest | { type: 'net_abort'; id: string }, reply: (r: NetReply) => void): Promise<void>; abortAll(): void };
}): AgentClient & { kill(): void; setPermissions(permissions: AgentPermissions): void; setAccess(access: RunAccessMessage): void } {
  const readyTimeoutMs = opts.readyTimeoutMs ?? 15_000;
  let proc: AgentProcessLike | undefined;
  let ready: Promise<void> | undefined;
  let isReady = false;
  let active: ActiveRun | undefined;
  let settleReady: { resolve(): void; reject(e: Error): void } | undefined;
  /** The latest flags given by the owner; sent again right after "ready" so a change made during start-up is not lost. */
  let latestPermissions: AgentPermissions | undefined;

  const scrub = (s: string) => redactChildOutput(s, opts.secrets());

  function finishActive(event?: AgentEvent): void {
    const run = active;
    if (!run) return;
    active = undefined;
    if (event) run.onEvent(event);
    run.resolve();
  }

  function dropProcess(p: AgentProcessLike, why: string): void {
    if (proc !== p) return;
    proc = undefined;
    ready = undefined;
    isReady = false;
    opts.broker?.abortAll();
    settleReady?.reject(new Error(why));
    settleReady = undefined;
    finishActive({ type: 'error', message: why });
  }

  function start(): Promise<void> {
    if (proc && ready) return ready;
    const p = opts.spawn();
    proc = p;
    isReady = false;
    const promise = new Promise<void>((resolve, reject) => {
      settleReady = { resolve, reject };
    });
    promise.catch(() => undefined); // a failed start is reported through the run, not as an unhandled rejection
    ready = promise;

    const timer = setTimeout(() => {
      if (proc === p && !isReady) {
        p.kill();
        dropProcess(p, 'The agent process did not start in time');
      }
    }, readyTimeoutMs);

    p.on('message', (data: unknown) => {
      if (proc !== p) return;
      const parsed = fromAgentSchema.safeParse(data);
      if (!parsed.success) {
        opts.log.warn('agent: a malformed message from the agent process was ignored');
        return;
      }
      const msg = parsed.data;
      if (msg.type === 'ready') {
        clearTimeout(timer);
        isReady = true;
        if (latestPermissions) p.postMessage({ type: 'permissions', ...latestPermissions });
        settleReady?.resolve();
        settleReady = undefined;
      } else if (msg.type === 'mcp_call') {
        const refuse = (text: string) => p.postMessage({ type: 'mcp_result', callId: msg.callId, ok: false, text });
        if (!opts.onMcpCall || !active || active.runId !== msg.runId) {
          refuse('MCP недоступен для этого запроса.'); // only the run that is working now may ask
          return;
        }
        opts
          .onMcpCall(msg)
          .then((r) => {
            if (proc === p) p.postMessage({ type: 'mcp_result', callId: msg.callId, ok: r.ok, text: r.text.slice(0, 70_000) });
          })
          .catch(() => {
            if (proc === p) refuse('Ошибка MCP.');
          });
      } else if (msg.type === 'browser_call') {
        const refuse = (text: string) => p.postMessage({ type: 'browser_result', callId: msg.callId, ok: false, text });
        if (!opts.onBrowserCall || !active || active.runId !== msg.runId) {
          refuse('Браузер недоступен для этого запроса.'); // only the run that is working now may ask
          return;
        }
        opts
          .onBrowserCall(msg)
          .then((r) => {
            if (proc === p) p.postMessage({ type: 'browser_result', callId: msg.callId, ok: r.ok, text: r.text.slice(0, 70_000), ...(r.image ? { image: r.image } : {}) });
          })
          .catch(() => {
            if (proc === p) refuse('Ошибка браузера.');
          });
      } else if (msg.type === 'computer_call') {
        const refuse = (text: string) => p.postMessage({ type: 'computer_result', callId: msg.callId, ok: false, text });
        if (!opts.onComputerCall || !active || active.runId !== msg.runId) {
          refuse('Инструмент недоступен для этого запроса.'); // only the run that is working now may ask
          return;
        }
        opts
          .onComputerCall(msg)
          .then((r) => {
            if (proc === p) p.postMessage({ type: 'computer_result', callId: msg.callId, ok: r.ok, text: r.text.slice(0, 190_000), ...(r.image ? { image: r.image } : {}) });
          })
          .catch(() => {
            if (proc === p) refuse('Ошибка инструмента.');
          });
      } else if (msg.type === 'net_request' || msg.type === 'net_abort') {
        const reply = (r: NetReply) => {
          if (proc === p) p.postMessage(r);
        };
        if (!opts.broker) {
          if (msg.type === 'net_request') reply({ type: 'net_error', id: msg.id, message: 'The key broker is not available' });
          return;
        }
        opts.broker.handle(msg, reply).catch(() => {
          if (msg.type === 'net_request') reply({ type: 'net_error', id: msg.id, message: 'The request failed' });
        });
      } else if (msg.type === 'providers') {
        opts.onProviders?.(msg.providers);
      } else if (msg.type === 'fatal') {
        opts.log.error('agent: the agent process reported a fatal error', { message: scrub(msg.message) });
        clearTimeout(timer);
        p.kill();
        dropProcess(p, `The agent process failed: ${scrub(msg.message)}`);
      } else if (active && active.runId === msg.runId) {
        const run = active;
        const e = msg.event;
        if (e.type === 'finish' || e.type === 'aborted' || e.type === 'error') finishActive(e);
        else run.onEvent(e);
      } else if (msg.type === 'event' && (msg.event.type === 'tainted_file' || msg.event.type === 'outside_read')) {
        opts.onLateEvent?.(msg.runId, msg.event);
      }
    });
    p.on('exit', (code: unknown) => {
      clearTimeout(timer);
      dropProcess(p, `The agent process stopped unexpectedly (code ${String(code)})`);
    });
    p.stdout?.on('data', (d) => opts.log.info('agent stdout', { text: scrub(String(d)) }));
    p.stderr?.on('data', (d) => opts.log.warn('agent stderr', { text: scrub(String(d)) }));

    p.postMessage(opts.buildInit());
    return promise;
  }

  return {
    async run(req, onEvent) {
      if (active) finishActive(); // the previous run was stopped by the user: nobody waits for it any more
      const done = new Promise<void>((resolve) => {
        active = { runId: req.runId, onEvent, resolve, aborted: false };
      });
      const run = active!;
      try {
        await start();
      } catch (e) {
        if (active === run) finishActive({ type: 'error', message: scrub(e instanceof Error ? e.message : String(e)) });
        return done;
      }
      if (active !== run) return done; // ended while the process was starting (kill, abort)
      if (run.aborted) {
        finishActive({ type: 'aborted' });
        return done;
      }
      proc!.postMessage({ type: 'run', runId: req.runId, messages: req.messages, private: req.private, ...(req.limits ? { limits: req.limits } : {}), ...(req.providerOrder ? { providerOrder: req.providerOrder } : {}), ...(req.allowLocal === false ? { allowLocal: false } : {}), ...(req.access ? { access: req.access } : {}), ...(req.tainted ? { tainted: req.tainted } : {}), ...(req.memory ? { memory: req.memory } : {}), ...(req.mcp ? { mcp: req.mcp } : {}) });
      return done;
    },

    abort(runId) {
      if (!active || active.runId !== runId) return;
      active.aborted = true;
      if (proc && isReady) proc.postMessage({ type: 'abort', runId });
    },

    decideApproval(message) {
      // only for the run that is active now, and only if the agent process is running: nothing is started for it
      if (!active || active.runId !== message.runId || !proc || !isReady) return;
      proc.postMessage({ type: 'approval_decision', ...message });
    },

    setPermissions(permissions) {
      latestPermissions = permissions;
      if (proc && isReady) proc.postMessage({ type: 'permissions', ...permissions });
    },

    setAccess(access) {
      if (proc && isReady) proc.postMessage({ type: 'access', ...access });
    },

    kill() {
      const p = proc;
      if (!p) return;
      p.kill();
      dropProcess(p, 'The agent process was stopped');
    },
  };
}
