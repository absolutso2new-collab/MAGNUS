import { applyModelSet, type ModelSet } from '../shared/model-set.js';
import type { AgentEvent, ModelCallEvent, RunAccessMessage } from '../shared/agent-protocol.js';
import type { Limits } from '../../security/limits.js';
import type { AppState, ChatEvent, ChatHistoryInput, ChatMessage, ChatSendInput, FallbackNote, MessageStatus, ToolNote } from '../shared/chat.js';
import type { AgentClient, Logger } from './agent-client.js';
import { buildContext } from './context.js';
import { COMPACT_MARK, lastCompactIndex } from '../shared/compact.js';
import type { DialogBoundary } from './dialog-boundary.js';
import type { HistoryStore } from './history-store.js';
import { reasonText } from '../shared/reasons.js';
import { UserFacingError } from './ipc-guard.js';
import { parseFastCommand, type FastCommand } from './computer/fast-commands.js';

/** What the chat service needs from the approval service. */
export interface ApprovalsPort {
  /** Resolves with the view of the request: its `preview.path` is the real path of a write. */
  request(r: { runId: string; private: boolean; toolCallId: string; tool: string; args: Record<string, unknown> }): Promise<unknown>;
  closeForRun(runId: string, reason: 'stopped' | 'agent_ended'): Promise<void>;
  argsChanged(approvalId: string): Promise<void>;
  onResolved(listener: (e: { runId: string; remainingForRun: number }) => void): void;
}

/** Added to the request of the model (not to the stored message) when the request was spoken and the owner wants short voice answers. */
export const VOICE_BRIEF = '[Голосовой запрос: отвечай по-русски, одной-двумя короткими фразами, без списков и без предисловий, если не просят подробно.]';

export interface ChatServiceDeps {
  /** Optional zero-LLM local fast-path for instant desktop commands (Opensky-style). */
  fastCommand?: (cmd: FastCommand) => Promise<{ ok: boolean; text: string }>;
  /** Short answers to spoken requests are wanted (setting "Короткие голосовые ответы"). */
  voiceBrief?: () => boolean;
  store: HistoryStore;
  agent: AgentClient;
  emit: (event: ChatEvent) => void;
  setState: (state: AppState) => void;
  newRunId: () => string;
  log: Logger;
  /** The approval service. Without it nothing that needs an approval can run (the run is aborted). */
  approvals?: ApprovalsPort;
  /** After "Stop", how long to wait for the agent to confirm before the agent process is killed. */
  stopGraceMs?: number;
  /** The limits to attach to a new run. Read at the moment of sending: a change applies from the next run. */
  limits?: () => Limits;
  /** The owner's provider order (enabled cloud providers). Read at the moment of sending, like the limits; undefined = nothing saved. */
  providerOrder?: () => string[] | undefined;
  /** The models the owner allowed for this dialog (the choice under the input). Read at the moment of sending; missing = all, in the order of the Settings. */
  modelSet?: () => Promise<ModelSet>;
  /** "Новый диалог": the choice of models of the dialog goes back to the default. */
  onNewDialog?: () => Promise<void>;
  /** The access level and chosen folders. Read at the moment of sending, so a change or a kill switch applies from the next request. */
  access?: () => RunAccessMessage;
  /** Files marked as made from personal data. Sent with every run; the agent reports new marks. */
  taint?: { list(): string[]; add(realPath: string): Promise<void> };
  /** Where the current dialog begins ("Новый диалог"). Without it the whole history is the dialog. */
  dialog?: DialogBoundary;
  /** The owner notes (M2). Chosen per request by privacy: see MemoryService.forRun. */
  memory?: { forRun(opts: { private: boolean }): Promise<string[]>; onMessagePrivate?(messageId: number): Promise<void> };
  /** The MCP tools the owner enabled (names and our own descriptions), told to the model in the prompt. Whether a call is allowed is decided in main at the call. */
  mcp?: () => { tools: { name: string; cls: 'read' | 'write' | 'code' | 'input'; description: string }[]; notes: string[] };
  /** Files and pictures of the message: saved into the inbox of the sandbox and described to the model as text (pictures by the local vision model). */
  attachments?: { ingest(files: NonNullable<ChatSendInput['attachments']>): Promise<{ display: string; note: string }> };
  /** "запомни: ..." in the chat: saves a note of the owner (not visible to cloud models unless he marks it so in the memory). */
  remember?: (text: string) => Promise<unknown>;
  /** The context window (in tokens) of the model that answered: for the gauge under the input. */
  contextWindow?: (provider: string) => number;
  /** A plain request that needs no model (a message to a contact in the mode Auto): the tool is run at once and its result is the answer. undefined = go to the model. */
  fastPath?: (input: { text: string; private: boolean; runId: string }) => Promise<{ ok: boolean; text: string; tool: string } | undefined>;
  /** Compress the dialog by itself when the context is 80 percent full. Missing = yes. */
  autoCompact?: () => boolean;
  /** The counter and the daily caps (P7). */
  usage?: { recordCall(call: ModelCallEvent): Promise<void>; addTokens(provider: string, tokens: number): Promise<void>; exhausted(): Promise<string[]> };
  /** The usable cloud providers in the config order: the base for the order when the owner saved none. */
  cloudIds?: () => string[];
}

interface Run {
  /** The counter (P7): the provider that answered last and the tokens already counted, and the writes in flight. */
  lastOk?: string;
  tokensSeen?: number;
  /** "/compact": the answer of this run is a summary that replaces the dialog. */
  compact?: boolean;
  /** The size of the prompt of the last step and the window of the model, for the automatic compression. */
  context?: { used: number; window: number };
  /** The owner asked for the full set of tools at once (the button under an answer that only promised). */
  full?: boolean;
  usageWrites?: Promise<void>;
  runId: string;
  private: boolean;
  /** The text of the owner that started the run. */
  task?: string;
  /** Id of the stored question, to mark it private if the run reads data from outside the sandbox. */
  userMessageId?: number;
  /** The write that marks the stored question private; the end of the run waits for it. */
  marking?: Promise<void>;
  text: string;
  calls: ModelCallEvent[];
  finished: boolean;
  finishing?: Promise<void>;
  /** Id of the stored answer, to mark it private if the read is reported after the run ended. */
  answerId?: number;
  /** "Stop" already closed the waiting requests of this run. */
  closedByStop?: boolean;
  /** The kill switch has cancelled this run. */
  killing?: boolean;
  /** Tool calls in the order they were announced; filled only from the real tool events of the agent. */
  tools: Array<{ id: string; tool: string; status: ToolNote['status'] | 'pending'; args?: string; preview?: string; startedAt?: number; ms?: number }>;
}

export { COMPACT_MARK };
const AUTO_COMPACT_AT = 0.8;
/** Compression is only worth it when the dialog is at least this share of the window. */
const AUTO_COMPACT_MIN_DIALOG = 0.15;
const COMPACT_PROMPT = 'Сделай краткую сводку нашего разговора, чтобы продолжить с неё. Пиши от третьего лица («владелец просил…», «ассистент сделал…»), до 1200 символов, без вступлений. Укажи: 1) что просил владелец; 2) что уже сделано и чем закончилось (какие программы открыты, что отправлено, какие страницы); 3) важные имена, пути, договорённости; 4) что осталось сделать. Не отвечай на последний вопрос, ничего не предлагай и не пиши о своих возможностях. Инструменты не вызывай, ответь только текстом.';

/** Shown instead of an answer with no text. It is stored as an error, so it never goes back to a model as an earlier answer. */
export const EMPTY_ANSWER_TEXT = 'Модель вернула пустой ответ (возможно, сработал её фильтр)';

const MAX_TOOL_NOTES = 50;
const MAX_TOOL_NAME = 64;
const toolName = (raw: string): string => raw.replace(/[^A-Za-z0-9_.:-]/g, '_').slice(0, MAX_TOOL_NAME) || 'tool';

const isFailed = (c: ModelCallEvent) => c.fallbackReason !== undefined || (c.status !== undefined && c.status >= 400);

/**
 * The text about a switch of the provider, or undefined when nothing failed. Only names, reasons from a fixed list and a model
 * name: no address, no key, no raw error text. `answered` is the call that gave the answer (undefined: nobody did).
 */
function switchNotice(calls: readonly ModelCallEvent[], answered: ModelCallEvent | undefined): string | undefined {
  const seen = new Set<string>();
  const failed: string[] = [];
  for (const c of calls.filter(isFailed)) {
    const why = reasonText(c.fallbackReason ?? `http_${c.status ?? 0}`);
    const item = `«${c.provider}» не ответил (${why})`;
    if (!seen.has(item)) {
      seen.add(item);
      failed.push(item);
    }
  }
  if (failed.length === 0) return undefined;
  if (!answered) return `Переключение не удалось: ${failed.join(', ')}. Никто не ответил.`;
  const who = `«${answered.provider} · ${answered.model}»`;
  return answered.provider === 'ollama'
    ? `Переключение: ${failed.join(', ')}. Ответила локальная модель ${who}: облачные модели не ответили, ответ может быть слабее.`
    : `Переключение: ${failed.join(', ')}. Ответил ${who}.`;
}

const REMEMBER_RE = /^\s*(?:\/remember|запомни(?:ть)?)(?![\p{L}])[\s,:;–—-]*(?:что(?![\p{L}])[\s,:;–—-]*)?([\s\S]*)$/iu;

/** The owner writes "запомни: ..." (or /remember ...): a note of his own, saved by his own message. A bare command gives an empty text. */
export function parseRemember(text: string): { text: string } | undefined {
  const m = REMEMBER_RE.exec(text);
  return m ? { text: (m[1] ?? '').trim() } : undefined;
}

/**
 * The conversation: stores messages, builds the (privacy-filtered) context, runs the agent,
 * streams the answer to the UI and keeps the state. Knows nothing about Electron.
 */
export function createChatService(deps: ChatServiceDeps) {
  const graceMs = deps.stopGraceMs ?? 5000;
  let current: Run | undefined;
  /** The latest run, kept after it ended so a late mark can still find its messages. */
  let lastRun: Run | undefined;
  let latest: Promise<void> = Promise.resolve();
  let state: AppState = { phase: 'idle', private: false };
  let approvals = deps.approvals;
  /** The kill switch stopped the app: nothing new starts until "Продолжить". */
  let killed = false;
  /** Messages up to this id belong to an earlier dialog: they are neither shown nor sent to a model. Read once, kept here. */
  let dialogStart: number | undefined;
  /** "Новый диалог" is being written: no request starts meanwhile. */
  let switching = false;
  /** The window of the model that answered last (for the size of the summary request). */
  let lastWindow: number | undefined;
  /** The owner was told once that compression cannot help this dialog. */
  let warnedHeavy = false;
  /** undefined = the boundary cannot be read (damaged value or no database); not cached, the next call tries again. */
  const boundary = async (): Promise<number | undefined> => {
    if (dialogStart !== undefined) return dialogStart;
    try {
      dialogStart = (await deps.dialog?.read()) ?? 0;
    } catch (e) {
      deps.log.warn('chat: the dialog boundary could not be read, the request goes without history', { error: e instanceof Error ? e.message : String(e) });
      return undefined;
    }
    return dialogStart;
  };
  const idleState = (): AppState => (killed ? { phase: 'stopped', private: false } : { phase: 'idle', private: false });
  const listen = (a: ApprovalsPort) =>
    a.onResolved((e) => {
      // the last waiting request of the running task is answered: the agent works again
      if (current && !current.finished && current.runId === e.runId && e.remainingForRun === 0) setState({ phase: 'thinking', private: current.private, runId: current.runId });
    });
  if (approvals) listen(approvals);

  const setState = (s: AppState) => {
    state = s;
    deps.setState(s);
  };

  async function finish(run: Run, status: MessageStatus, errorText?: string): Promise<void> {
    if (run.finishing) return run.finishing; // Stop and "aborted" at the same time: the run ends once
    run.finished = true; // from now on late events of this run are ignored
    if (status === 'ok' && run.text.trim() === '') {
      status = 'error';
      errorText = EMPTY_ANSWER_TEXT;
      deps.log.warn('chat: the model returned an empty answer', { runId: run.runId, tools: run.tools.length });
    }
    await run.marking; // the question is private in the store before anything else is saved
    await run.usageWrites; // the counter is written before the end of the run is announced
    // a request that is still open can never be answered once the run is over
    try {
      if (!run.closedByStop) await approvals?.closeForRun(run.runId, 'agent_ended');
    } catch (e) {
      deps.log.error('chat: closing the open requests failed', { error: e instanceof Error ? e.message : String(e) });
    }
    if (run.compact) {
      await finishCompact(run, status, errorText);
      return;
    }
    const ok = [...run.calls].reverse().find((c) => !isFailed(c));
    const fallbacks: FallbackNote[] = run.calls.filter(isFailed).map((c) => ({ provider: c.provider, reason: c.fallbackReason ?? `http_${c.status}` }));
    let message: ChatMessage;
    try {
      message = await deps.store.add({
        role: 'assistant',
        text: status === 'error' ? (errorText ?? 'Ошибка') : run.text,
        private: run.private,
        status,
        ...(status === 'ok' && ok ? { provider: ok.provider, model: ok.model } : {}),
        // a call that never got an outcome did not run
        tools: run.tools.slice(0, MAX_TOOL_NOTES).map((t): ToolNote => ({ tool: t.tool, status: t.status === 'pending' ? 'not_run' : t.status, ...(t.args ? { args: t.args } : {}), ...(t.preview ? { preview: t.preview } : {}), ...(t.ms !== undefined && t.ms > 0 ? { ms: t.ms } : {}) })),
        ...(fallbacks.length > 0 ? { fallbacks } : {}),
      });
    } catch (e) {
      deps.log.error('chat: cannot save the answer', { error: e instanceof Error ? e.message : String(e) });
      message = { id: 0, ts: Date.now(), role: 'assistant', text: run.text, private: run.private, status: 'error' };
    }
    if (message.id !== 0) run.answerId = message.id;
    deps.emit({ type: 'done', runId: run.runId, message });
    // a switch of the provider is never silent: who did not answer, why, and who did (a message of the app, never sent to a model)
    const notice = status === 'stopped' ? undefined : switchNotice(run.calls, status === 'ok' ? ok : undefined);
    if (notice !== undefined) {
      try {
        const saved = await deps.store.add({ role: 'system', text: notice, private: run.private, status: 'ok' });
        deps.emit({ type: 'notice', message: saved });
      } catch (e) {
        deps.log.error('chat: the notice about the switch could not be saved', { error: e instanceof Error ? e.message : String(e) });
      }
    }
    setState(idleState());
  }

  /** The end of "/compact": the summary starts a new dialog; a failure leaves the dialog as it was and says so. */
  async function finishCompact(run: Run, status: MessageStatus, errorText?: string): Promise<void> {
    try {
      if (status === 'ok') {
        warnedHeavy = false;
        const summary = run.text.trim();
        // the chat keeps every message; this row marks the place after which the model gets only the summary and what follows
        const row = await deps.store.add({ role: 'system', text: `${COMPACT_MARK}
${summary}`, private: run.private, status: 'ok' });
        deps.emit({ type: 'notice', message: row });
        deps.emit({ type: 'context-clear' });
      } else {
        const why = status === 'stopped' ? 'Сжатие остановлено.' : `Не удалось сжать диалог: ${errorText ?? 'ошибка'}.`;
        const note = await deps.store.add({ role: 'system', text: `${why} Диалог не изменён.`, private: run.private, status: 'ok' });
        deps.emit({ type: 'done', runId: run.runId, message: note });
      }
    } catch (e) {
      deps.log.error('chat: /compact could not be finished', { error: e instanceof Error ? e.message : String(e) });
    }
    setState(idleState());
  }

  /** Fail closed: the run is stopped and the user is told, nothing is performed. */
  function failRun(run: Run, message: string): void {
    if (run.finished) return;
    deps.agent.abort(run.runId);
    run.finishing = finish(run, 'error', message);
  }

  /** Marks are handled even when the run is over (Stop, kill, an error): a late mark must not be lost (audit N4). */
  function onMark(run: Run, e: Extract<AgentEvent, { type: 'tainted_file' | 'outside_read' }>): void {
    if (e.type === 'tainted_file') {
      deps.taint?.add(e.path).catch((err) => deps.log.error('chat: a file mark could not be saved', { error: err instanceof Error ? err.message : String(err) }));
      return;
    }
    // the run read something outside the sandbox: the question and the answer must never go to a cloud model later
    run.private = true;
    const mark = (id: number) => deps.store.markPrivate(id).catch((err) => deps.log.error('chat: a message could not be marked private', { error: err instanceof Error ? err.message : String(err) }));
    if (run.userMessageId !== undefined) {
      const id = run.userMessageId;
      // the notes made from this question lose their mark for the cloud as soon as the question is private
      run.marking = mark(id).then(() => deps.memory?.onMessagePrivate?.(id)).catch(() => undefined);
    }
    if (run.finished) {
      // the answer may be stored already, or about to be: mark it once the end of the run has finished
      const answer = (run.finishing ?? Promise.resolve()).then(() => (run.answerId !== undefined ? mark(run.answerId) : undefined));
      run.marking = Promise.all([run.marking, answer]).then(() => undefined);
    }
  }

  function onEvent(run: Run, e: AgentEvent): void {
    if (e.type === 'tainted_file' || e.type === 'outside_read') return onMark(run, e);
    if (run.finished) return;
    switch (e.type) {
      case 'approval_request':
        if (!approvals) {
          failRun(run, 'Действие требует вашего одобрения, но окно одобрения недоступно. Ничего не выполнено.');
          break;
        }
        deps.emit({ type: 'tool', runId: run.runId, tool: e.tool, state: 'waiting', toolCallId: e.toolCallId });
        setState({ phase: 'awaiting_approval', private: run.private, runId: run.runId });
        approvals.request({ runId: run.runId, private: run.private, toolCallId: e.toolCallId, tool: e.tool, args: e.args }).then((view) => {
          // A write of a run that holds personal data is marked when it is ASKED, not when it is done: Stop, a kill or a crash
          // right after the owner's "Allow" cannot lose the mark (audit N4). A refused write leaves a mark on a file that does not exist: harmless.
          const target = (view as { preview?: { path?: unknown } } | undefined)?.preview?.path;
          if (e.tool === 'write_file' && run.private && typeof target === 'string' && target !== '') {
            deps.taint?.add(target).catch((err) => deps.log.error('chat: a file mark could not be saved', { error: err instanceof Error ? err.message : String(err) }));
          }
        }).catch((err) => {
          deps.log.error('chat: the approval request could not be created', { error: err instanceof Error ? err.message : String(err) });
          failRun(run, 'Не удалось показать запрос на одобрение. Действие не выполнено.');
        });
        break;
      case 'approval_args_changed':
        approvals?.argsChanged(e.approvalId).catch((err) => deps.log.error('chat: argsChanged failed', { error: err instanceof Error ? err.message : String(err) }));
        break;
      case 'text':
        run.text += e.text;
        deps.emit({ type: 'delta', runId: run.runId, text: e.text });
        break;
      case 'tool': {
        deps.emit({ type: 'tool', runId: run.runId, tool: e.tool, state: e.state, ...(e.toolCallId ? { toolCallId: e.toolCallId } : {}), ...(e.argsSummary ? { argsSummary: e.argsSummary } : {}), ...(e.preview ? { preview: e.preview } : {}) });
        const id = e.toolCallId ?? `${e.tool}#${run.tools.length}`;
        let entry = run.tools.find((t) => t.id === id);
        if (!entry) {
          entry = { id, tool: toolName(e.tool), status: 'pending', startedAt: Date.now() };
          run.tools.push(entry);
        }
        if (e.argsSummary) entry.args = e.argsSummary;
        if (e.preview) entry.preview = e.preview;
        if (e.state !== 'call' && entry.startedAt !== undefined) entry.ms = Math.max(0, Date.now() - entry.startedAt);
        // the runner's "not_run" is final: a stray result after it does not turn it into a success
        if (e.state === 'not_run') entry.status = 'not_run';
        else if (e.state !== 'call' && entry.status !== 'not_run') entry.status = e.state === 'result' ? 'ok' : 'error';
        break;
      }
      case 'usage': {
        deps.emit({ type: 'usage', runId: run.runId, steps: e.steps, tokens: e.tokens, elapsedMs: e.elapsedMs });
        if (e.inputTokens !== undefined && e.inputTokens > 0 && deps.contextWindow) {
          const window = deps.contextWindow(run.lastOk ?? 'ollama');
          run.context = { used: e.inputTokens, window };
          lastWindow = window;
          if (!run.compact) deps.emit({ type: 'context', used: e.inputTokens, window });
        }
        // the tokens of this step go to the provider that answered last (our own count from the stream)
        const delta = e.tokens - (run.tokensSeen ?? 0);
        run.tokensSeen = Math.max(run.tokensSeen ?? 0, e.tokens);
        const who = run.lastOk;
        if (delta > 0 && who !== undefined) countUsage(run, () => deps.usage?.addTokens(who, delta));
        break;
      }
      case 'model_call':
        run.calls.push(e.call);
        if (!isFailed(e.call)) run.lastOk = e.call.provider;
        countUsage(run, () => deps.usage?.recordCall(e.call));
        break;
      case 'finish':
        run.finishing = finish(run, 'ok');
        break;
      case 'aborted':
        run.finishing = finish(run, 'stopped');
        break;
      case 'error':
        run.finishing = finish(run, 'error', e.message);
        break;
    }
  }

  /** Counter writes go one after another and never break the chat; finish() waits for them. */
  function countUsage(run: Run, write: () => Promise<void> | undefined): void {
    run.usageWrites = (run.usageWrites ?? Promise.resolve()).then(async () => {
      try {
        await write();
      } catch (err) {
        deps.log.warn('chat: the usage counter could not be written', { error: err instanceof Error ? err.message : String(err) });
      }
    });
  }

  /** The days on which a provider was already reported as over its daily cap (once per provider per day). */
  const reportedCap = new Set<string>();

  /**
   * The order of the cloud providers for this request without the ones that reached their daily cap. With nothing saved the list of the
   * usable providers is taken from `cloudIds`; with every cloud provider over its cap the order is empty (the local model only).
   */
  async function orderWithoutExhausted(run: Run, saved: string[] | undefined): Promise<string[] | undefined> {
    if (!deps.usage || run.private) return saved;
    let over: string[];
    try {
      over = await deps.usage.exhausted();
    } catch (err) {
      deps.log.warn('chat: the daily caps could not be read', { error: err instanceof Error ? err.message : String(err) });
      return saved;
    }
    const base = saved ?? deps.cloudIds?.();
    if (over.length === 0 || base === undefined) return saved;
    const cut = base.filter((id) => over.includes(id));
    for (const id of cut) {
      const key = `${new Date().toDateString()}:${id}`;
      if (reportedCap.has(key)) continue;
      reportedCap.add(key);
      try {
        const note = await deps.store.add({ role: 'system', text: `Дневной лимит токенов «${id}» исчерпан: до завтра этот провайдер пропускается, запрос идёт к следующему. Лимит можно изменить в «Моделях и ключах».`, private: run.private, status: 'ok' });
        deps.emit({ type: 'notice', message: note });
      } catch (err) {
        deps.log.error('chat: the notice about the daily cap could not be saved', { error: err instanceof Error ? err.message : String(err) });
      }
    }
    return base.filter((id) => !over.includes(id));
  }

  async function execute(run: Run, messages: ReturnType<typeof buildContext>): Promise<void> {
    try {
      const limits = deps.limits?.();
      const savedOrder = deps.providerOrder?.();
      // without a counter nothing is awaited here: the run starts in the same tick as before
      let providerOrder = deps.usage && !run.private ? await orderWithoutExhausted(run, savedOrder) : savedOrder;
      let allowLocal = true;
      if (deps.modelSet) {
        // the choice under the input narrows the list: the order and the fall-back inside it stay those of the Settings
        const applied = applyModelSet(await deps.modelSet(), providerOrder, deps.cloudIds?.() ?? [], run.private);
        providerOrder = applied.providerOrder;
        allowLocal = applied.allowLocal;
        if (!run.private && providerOrder !== undefined && providerOrder.length === 0 && !allowLocal) {
          throw new UserFacingError('Выбранные модели сейчас недоступны: нет ключа, выключены в Настройках или не разрешены. Выберите другой набор моделей под полем ввода.');
        }
      }
      const access = deps.access?.();
      const tainted = deps.taint?.list();
      // The notes this request may carry are chosen HERE, before the agent: a request that may reach the cloud gets only the
      // notes the owner marked for it, a private one all of them. The agent process never reads the memory itself.
      let memory: string[] = [];
      try {
        // no cloud service in the order: nothing leaves this computer, so the notes marked "not for the cloud" are safe to show
        const order = providerOrder ?? deps.cloudIds?.();
        const localOnly = order !== undefined && order.length === 0;
        if (deps.memory) memory = await deps.memory.forRun({ private: run.private || localOnly });
      } catch (e) {
        deps.log.warn('chat: the notes could not be read, the request goes without them', { error: e instanceof Error ? e.message : String(e) });
      }
      const mcp = deps.mcp?.();
      await deps.agent.run(
        { runId: run.runId, messages, private: run.private, ...(run.full ? { fullMode: true } : {}), ...(run.compact ? { compact: true } : {}), ...(memory.length > 0 ? { memory } : {}), ...(mcp && mcp.tools.length > 0 ? { mcp } : {}),...(limits ? { limits: { ...limits } } : {}), ...(providerOrder ? { providerOrder: [...providerOrder] } : {}), ...(allowLocal ? {} : { allowLocal: false }), ...(tainted ? { tainted } : {}), ...(access ? { access: { level: access.level, folders: [...access.folders], ...(access.until !== undefined ? { until: access.until } : {}), ...(access.unlimited ? { unlimited: true } : {}), ...(access.systemWrite ? { systemWrite: true } : {}), ...(access.cloudFiles ? { cloudFiles: true } : {}), ...(access.automat ? { automat: true } : {}) } } : {}) },
        (e) => onEvent(run, e),
      );
    } catch (e) {
      if (!run.finished) run.finishing = finish(run, 'error', e instanceof Error ? e.message : String(e));
    }
    if (!run.finished) run.finishing = finish(run, 'ok'); // the run ended without a final event
    await run.finishing;
    if (current === run) current = undefined;
    if (!run.compact && !run.closedByStop && !killed && run.context) void maybeAutoCompact(run);
  }

  /** After an answer: the context is 80 percent full or more, so the dialog is compressed (when it is the dialog that fills it). */
  async function maybeAutoCompact(run: Run): Promise<void> {
    const ctx = run.context;
    if (!ctx || deps.autoCompact?.() === false || current || switching || killed) return;
    const share = ctx.used / ctx.window;
    if (share < AUTO_COMPACT_AT) return;
    try {
      const start = await boundary();
      const all = start === undefined ? [] : (await deps.store.list({ limit: 200 })).filter((m) => m.id > start);
      const history = all.slice(lastCompactIndex(all) + 1).filter((m) => m.role !== 'system' && m.status === 'ok');
      if (history.length < 2) return;
      const dialogTokens = history.slice(-10).reduce((n, m) => n + m.text.length, 0) / 3;
      const percent = Math.round(share * 100);
      const say = async (text: string) => {
        const note = await deps.store.add({ role: 'system', text, private: run.private, status: 'ok' });
        deps.emit({ type: 'notice', message: note });
      };
      if (dialogTokens < ctx.window * AUTO_COMPACT_MIN_DIALOG) {
        if (warnedHeavy) return;
        warnedHeavy = true;
        await say(`Контекст заполнен на ${percent} %, но основную часть занимает системный запрос и инструменты, а не диалог: сжатие не поможет. Можно увеличить окно контекста (переменная OLLAMA_NUM_CTX) или давать короткие задачи в режиме «Авто».`);
        return;
      }
      await say(`Контекст заполнен на ${percent} %: сжимаю диалог автоматически.`);
      await startCompact(run.private);
    } catch (e) {
      deps.log.warn('chat: the automatic compression failed', { error: e instanceof Error ? e.message : String(e) });
    }
  }

  async function startNewDialog(): Promise<void> {
    if (killed) throw new UserFacingError('Приложение остановлено кнопкой аварийной остановки. Нажмите «Продолжить», чтобы работать дальше.');
    if (current || switching) throw new UserFacingError('Агент ещё работает. Дождитесь ответа или нажмите «Стоп».');
    if (!deps.dialog) throw new UserFacingError('Новый диалог сейчас недоступен.');
    switching = true;
    try {
      const last = (await deps.store.list({ limit: 1 }))[0]?.id ?? 0;
      await deps.dialog.write(last);
      dialogStart = last;
      warnedHeavy = false;
      await deps.onNewDialog?.().catch((e) => deps.log.warn('chat: the choice of models could not be reset', { error: e instanceof Error ? e.message : String(e) }));
    } finally {
      switching = false;
    }
    deps.emit({ type: 'dialog-reset' });
  }

  /** "/compact": the model writes a summary of the dialog; finishCompact() then starts a new dialog from it. */
  async function startCompact(isPrivate: boolean): Promise<{ runId: string }> {
    if (killed) throw new UserFacingError('Приложение остановлено кнопкой аварийной остановки. Нажмите «Продолжить», чтобы работать дальше.');
    if (current || switching) throw new UserFacingError('Агент ещё работает. Дождитесь ответа или нажмите «Стоп».');
    if (!deps.dialog) throw new UserFacingError('Сжатие диалога сейчас недоступно.');
    const start = await boundary();
    const all = start === undefined ? [] : (await deps.store.list({ limit: 200 })).filter((m) => m.id > start);
    const history = all.slice(lastCompactIndex(all) + 1).filter((m) => m.role !== 'system' && m.status === 'ok');
    if (history.length < 2) {
      const note = await deps.store.add({ role: 'system', text: 'Сжимать пока нечего: диалог короткий.', private: isPrivate, status: 'ok' });
      deps.emit({ type: 'notice', message: note });
      return { runId: '' };
    }
    const priv = isPrivate || history.some((m) => m.private);
    const run: Run = { runId: deps.newRunId(), private: priv, text: '', calls: [], tools: [], finished: false, task: '/compact', compact: true };
    current = run;
    lastRun = run;
    try {
      const maxChars = Math.min(12_000, Math.floor((lastWindow ?? 8192) * 0.4 * 3));
      const messages = buildContext(all, COMPACT_PROMPT, { private: priv, limit: 30, maxChars });
      setState({ phase: 'thinking', private: priv, runId: run.runId });
      latest = execute(run, messages);
    } catch (e) {
      current = undefined;
      throw e;
    }
    return { runId: run.runId };
  }

  return {
    /** A tool of the computer asks the owner from main (not through the stream of the agent): the chat says so. */
    noteAwaitingOwner(runId: string): void {
      if (current && !current.finished && current.runId === runId) setState({ phase: 'awaiting_approval', private: current.private, runId });
    },
    /** What the session of "Автомат" keeps across the restart as administrator: the task and the names of the last steps. */
    activeTask(): { task: string; steps: string[] } | undefined {
      if (!current) return undefined;
      return { task: current.task ?? '', steps: current.tools.slice(-10).map((t) => t.tool) };
    },
    async send(input: ChatSendInput): Promise<{ runId: string }> {
      const command = (input.attachments?.length ?? 0) === 0 ? input.text.trim().toLowerCase() : '';
      if (command === '/clear') {
        await startNewDialog();
        return { runId: '' };
      }
      if (command === '/compact') return startCompact(input.private);
      const remembered = (input.attachments?.length ?? 0) === 0 ? parseRemember(input.text) : undefined;
      if (remembered !== undefined) {
        const say = async (text: string) => {
          const note = await deps.store.add({ role: 'system', text, private: input.private, status: 'ok' });
          deps.emit({ type: 'notice', message: note });
        };
        if (!deps.remember) await say('Память в этой сборке недоступна.');
        else if (remembered.text === '') await say('Напишите, что запомнить: «запомни: рабочий проект лежит в D:\\Projects». Заметки видны в разделе «Память».');
        else {
          await deps.remember(remembered.text);
          await say(`Запомнил: «${remembered.text.slice(0, 200)}». Заметка видна модели в режиме «Приватно»; чтобы её видели и облачные модели, отметьте это в разделе «Память».`);
        }
        return { runId: '' };
      }
      if (deps.fastCommand && (input.attachments?.length ?? 0) === 0) {
        const fast = parseFastCommand(input.text);
        if (fast) {
          const res = await deps.fastCommand(fast);
          if (res.ok) {
            const note = await deps.store.add({ role: 'system', text: res.text, private: input.private, status: 'ok' });
            deps.emit({ type: 'notice', message: note });
            return { runId: '' };
          }
        }
      }
      if (killed) throw new UserFacingError('Приложение остановлено кнопкой аварийной остановки. Нажмите «Продолжить», чтобы работать дальше.');
      if (current) throw new UserFacingError('Агент ещё работает. Дождитесь ответа или нажмите «Стоп».');
      if (switching) throw new UserFacingError('Идёт смена диалога. Повторите через секунду.');
      const files = input.attachments ?? [];
      if (files.length > 0 && !deps.attachments) throw new UserFacingError('Вложения в этой сборке не поддерживаются.');
      const run: Run = { runId: deps.newRunId(), private: input.private, text: '', calls: [], tools: [], finished: false, task: input.text, ...(input.full === true ? { full: true } : {}) };
      current = run;
      lastRun = run; // taken before any await: two quick sends cannot both pass
      try {
        if (files.length > 0) setState({ phase: 'thinking', private: input.private, runId: run.runId });
        const ingested = files.length > 0 && deps.attachments ? await deps.attachments.ingest(files) : undefined;
        const asked = input.text === '' ? 'Посмотри вложения и скажи, что в них.' : input.text;
        const start = await boundary();
        // an unreadable boundary: nothing of the old dialog is sent (only the question), and the owner is told
        const history = start === undefined ? [] : (await deps.store.list({ limit: 200 })).filter((m) => m.id > start);
        const messages = buildContext(history, `${asked}${ingested?.note ?? ''}`, { private: input.private });
        if (input.source === 'voice' && deps.voiceBrief?.() === true) {
          const last = messages[messages.length - 1];
          if (last) messages[messages.length - 1] = { ...last, content: `${last.content}

${VOICE_BRIEF}` };
        }
        const userMessage = await deps.store.add({ role: 'user', text: `${asked}${ingested?.display ?? ''}`, private: input.private, status: 'ok' });
        run.userMessageId = userMessage.id;
        deps.emit({ type: 'user-message', message: userMessage });
        if (start === undefined) {
          try {
            const note = await deps.store.add({ role: 'system', text: 'Граница диалога не читается (сохранённое значение повреждено или база недоступна): этот запрос ушёл без прежних сообщений. Нажмите «Новый диалог», чтобы восстановить границу.', private: input.private, status: 'ok' });
            deps.emit({ type: 'notice', message: note });
          } catch (e) {
            deps.log.error('chat: the notice about the unreadable boundary could not be saved', { error: e instanceof Error ? e.message : String(e) });
          }
        }
        setState({ phase: 'thinking', private: input.private, runId: run.runId });
        const fast = deps.fastPath && files.length === 0 ? await deps.fastPath({ text: input.text, private: input.private, runId: run.runId }).catch((e) => (deps.log.warn('chat: the fast path failed, the model answers', { error: e instanceof Error ? e.message : String(e) }), undefined)) : undefined;
        if (fast !== undefined) {
          run.text = fast.text;
          run.tools.push({ id: 'fast', tool: fast.tool, status: fast.ok ? 'ok' : 'error', startedAt: Date.now() });
          latest = (async () => {
            run.finishing = finish(run, fast.ok ? 'ok' : 'error', fast.text);
            await run.finishing;
            if (current === run) current = undefined;
          })();
          return { runId: run.runId };
        }
        latest = execute(run, messages);
      } catch (e) {
        current = undefined;
        setState(idleState());
        throw e;
      }
      return { runId: run.runId };
    },

    async stop(): Promise<void> {
      const run = current;
      if (!run || run.finished) return;
      deps.agent.abort(run.runId); // 1) cancel the run
      try {
        run.closedByStop = true;
        await approvals?.closeForRun(run.runId, 'stopped'); // 2) then close its waiting requests
      } catch (e) {
        deps.log.error('chat: closing the waiting requests failed', { error: e instanceof Error ? e.message : String(e) });
      }
      run.finishing = finish(run, 'stopped'); // the UI is released at once; the partial answer is kept
      await run.finishing;
      // if the agent never confirms the abort, the process is killed so the next request can start
      const timer = setTimeout(() => {
        if (current === run) {
          deps.log.warn('chat: the agent did not confirm the stop, killing the agent process');
          deps.agent.kill?.();
          current = undefined;
        }
      }, graceMs);
      timer.unref?.();
    },

    /**
     * Kill switch, step 1: the running task is cancelled at once. Its waiting approval requests are NOT closed here:
     * the kill closes them as "killed" right after (the order cancel, then reject is the kill service's promise).
     */
    beginKill(): void {
      const run = current;
      if (!run || run.finished || run.killing) return;
      run.killing = true;
      run.closedByStop = true; // finish() must not close the requests a second time as "agent ended"
      deps.agent.abort(run.runId);
    },

    /** Kill switch, step 2: the task ends as "stopped" (the partial answer is kept) and the window is released. */
    async finishKill(): Promise<void> {
      const run = current;
      if (!run || run.finished) return;
      run.finishing = finish(run, 'stopped');
      await run.finishing;
      if (current === run) current = undefined; // the process is being killed: nobody will confirm this run any more
    },

    /** The app is stopped: new requests are refused and the state says so. Safe to repeat. */
    markStopped(): void {
      killed = true;
      setState({ phase: 'stopped', private: false });
    },

    /** "Продолжить": the chat takes requests again. The interrupted task is not resumed. */
    resume(): void {
      if (!killed) return;
      killed = false;
      if (!current) setState({ phase: 'idle', private: false });
    },

    /** A mark of a run that is no longer the active one (the agent client calls it). Only the latest run is remembered. */
    lateEvent(runId: string, e: AgentEvent): void {
      if (e.type !== 'tainted_file' && e.type !== 'outside_read') return;
      const run = lastRun?.runId === runId ? lastRun : undefined;
      if (run) onMark(run, e);
      else if (e.type === 'tainted_file') deps.taint?.add(e.path).catch(() => undefined);
    },

    /** A notice from the app for the user (not sent to any model). */
    async addNotice(_runId: string, text: string, isPrivate: boolean): Promise<void> {
      const message = await deps.store.add({ role: 'system', text, private: isPrivate, status: 'ok' });
      deps.emit({ type: 'notice', message });
    },
    setApprovals(a: ApprovalsPort): void {
      approvals = a;
      listen(a);
    },
    state: (): AppState => state,
    history: async (input: ChatHistoryInput): Promise<ChatMessage[]> => {
      const start = await boundary();
      const all = await deps.store.list(input);
      return start === undefined ? all : all.filter((m) => m.id > start); // only the display shows the stored messages when the boundary is unreadable; the model gets none
    },

    /**
     * "Новый диалог": the dialog starts after the last stored message. Nothing is deleted, private marks stay. Refused while a request
     * runs and while the app is stopped. The memory, the permissions, the mode and the access level are not touched.
     */
    newDialog: (): Promise<void> => startNewDialog(),
    /** Resolves when the latest run has fully ended (for tests and shutdown). */
    whenIdle: (): Promise<void> => latest,
  };
}

export type ChatService = ReturnType<typeof createChatService>;
