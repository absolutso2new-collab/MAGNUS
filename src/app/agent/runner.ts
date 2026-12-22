import { stepArgsSummary, stepPreview } from '../shared/steps.js';
import { isQuickTool } from '../shared/computer.js';
import { SUMMARY_PREFIX } from '../shared/compact.js';
import { FULL_MODE_TOOL, isCompoundFollowUp, noteFullModeReason, noteRequest, OPENING } from '../../mastra/quick-stop.js';
import { RequestContext } from '@mastra/core/request-context';
import type { ApprovalGate } from '../../security/approval-gate.js';
import { bindRealPath, hashToolArgs } from '../../security/approval-hash.js';
import type { AgentEvent, AgentRunRequest, ContextMessage, ModelCallEvent, ToAgent } from '../shared/agent-protocol.js';

type Stream = { fullStream: ReadableStream<any> };
type Continuation = { runId: string; toolCallId: string; requestContext: RequestContext; abortSignal: AbortSignal };

export interface StreamingAgent {
  stream(messages: ContextMessage[], options: { requestContext: RequestContext; abortSignal: AbortSignal }): Promise<Stream>;
  approveToolCall(options: Continuation): Promise<Stream>;
  declineToolCall(options: Continuation & { reason?: string }): Promise<Stream>;
  listSuspendedRuns(): Promise<{ runs: { runId: string; toolCalls: { toolCallId?: string; toolName?: string; args?: unknown }[] }[] }>;
}

export interface RunnerDeps {
  agent: StreamingAgent;
  /** Scrubs secrets from any text that leaves this process. */
  redactText: (text: string) => string;
  /** The one-time approvals the tools check. Without it nothing that needs approval can be approved. */
  gate?: ApprovalGate;
  /** The real path write_file would write to now (computed again at every check, so a swapped path shows up as another hash). */
  realPathOf?: (tool: string, args: unknown) => string | undefined;
  /** Clock for the elapsed time of a run (tests replace it). */
  now?: () => number;
}

export type ApprovalDecision = Omit<Extract<ToAgent, { type: 'approval_decision' }>, 'type'>;

interface Waiting {
  toolCallId: string;
  tool: string;
  args: unknown;
  mastraRunId: string;
  decided: boolean;
}

interface ActiveRun {
  runId: string;
  controller: AbortController;
  requestContext: RequestContext;
  emit: (e: AgentEvent) => void;
  waiting?: Waiting | undefined;
  deliver?: ((d: ApprovalDecision) => void) | undefined;
}

export const EMPTY_ANSWER_TEXT = 'Модель вернула пустой ответ (возможно, сработал её фильтр)';

/**
 * In the lean step of "Авто" a weak model receives only the latest context (the last 2 pairs + the current query),
 * so it does not get confused by earlier dialog and saves tokens.
 */
export function sliceLeanMessages(messages: readonly ContextMessage[]): ContextMessage[] {
  const first = messages[0];
  if (first !== undefined && first.role === 'user' && first.content.startsWith(SUMMARY_PREFIX) && messages.length > 5) {
    let tail = messages.slice(-4);
    while (tail.length > 1 && tail[0]?.role === 'assistant') tail = tail.slice(1);
    return [first, ...tail];
  }
  let sliced = messages.slice(-5);
  while (sliced.length > 1 && sliced[0]?.role === 'assistant') {
    sliced = sliced.slice(1);
  }
  return [...sliced];
}

const MAX_ERROR_CHARS = 300;

const asCount = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
/** Tokens of one finished step. The usage object has differed between SDK versions: numbers or { total } parts. */
function tokensOfUsage(usage: unknown): number {
  if (usage === null || typeof usage !== 'object') return 0;
  const u = usage as Record<string, unknown>;
  if (typeof u['totalTokens'] === 'number') return asCount(u['totalTokens']);
  const part = (x: unknown) => (typeof x === 'number' ? asCount(x) : asCount((x as { total?: unknown } | undefined)?.total));
  return part(u['inputTokens']) + part(u['outputTokens']);
}
/** The size of the prompt of one finished step (what the model had to read). */
function inputOfUsage(usage: unknown): number {
  if (usage === null || typeof usage !== 'object') return 0;
  const x = (usage as Record<string, unknown>)['inputTokens'];
  return typeof x === 'number' ? asCount(x) : asCount((x as { total?: unknown } | undefined)?.total);
}
const DECLINE_ARGS_CHANGED = 'The action was cancelled because its arguments changed after the approval. Nothing was performed.';

/**
 * Runs one request at a time and turns the Mastra stream into small events for the UI.
 * Tool arguments and results never leave this process, except the arguments of an approval request:
 * main needs them to show the owner exactly what would be done.
 */
export function createRunner(deps: RunnerDeps) {
  let active: ActiveRun | undefined;
  /** Where the events of the latest run go. Kept after the run ends: a mark must still reach main (audit N4). */
  let last: { runId: string; emitTo: (runId: string, event: AgentEvent) => void } | undefined;

  const errorText = (e: unknown): string => {
    const raw = e instanceof Error ? e.message : typeof e === 'object' && e !== null && 'message' in e ? String((e as { message: unknown }).message) : String(e);
    return deps.redactText(raw).slice(0, MAX_ERROR_CHARS);
  };

  async function run(req: AgentRunRequest, emitTo: (runId: string, event: AgentEvent) => void): Promise<void> {
    if (active) {
      emitTo(req.runId, { type: 'error', message: 'The agent is already working on another request' });
      return;
    }
    last = { runId: req.runId, emitTo };
    const controller = new AbortController();
    let ended = false;
    const emit = (e: AgentEvent) => {
      if (!ended) emitTo(req.runId, e);
    };
    const end = (e: AgentEvent) => {
      emit(e);
      ended = true;
    };
    const now = deps.now ?? (() => Date.now());
    const startedAt = now();
    let steps = 0;
    let tokens = 0;
    /** The results of the quick tools that no words of the model followed. */
    let quickAnswer: string[] = [];
    /** The short first step of the mode "Авто" called full_mode or finished an opening quick tool on a compound request. */
    let wantsFull = false;
    const completedOpening: string[] = [];
    const seenCalls = new Map<string, { toolName: string; args: Record<string, unknown> }>();
    const lastUserText = [...req.messages].reverse().find((m) => m.role === 'user')?.content ?? '';
    /** Calls that our runner closed without running them: whatever the stream says about them later is not a result. */
    const notRun = new Set<string>();
    const toolEvent = (payload: Record<string, any>, state: 'call' | 'result' | 'error'): AgentEvent => {
      const id = payload['toolCallId'];
      const tool = String(payload['toolName'] ?? 'tool');
      // what the steps feed shows: short, masked, never the text that is written or typed (see stepArgsSummary)
      const argsSummary = state === 'call' ? stepArgsSummary(tool, payload['args']) : '';
      const preview = state === 'result' ? stepPreview(payload['result']) : state === 'error' ? stepPreview(payload['error'] instanceof Error ? payload['error'].message : payload['error']) : '';
      return { type: 'tool', tool, state, ...(typeof id === 'string' ? { toolCallId: id } : {}), ...(argsSummary !== '' ? { argsSummary } : {}), ...(preview !== '' ? { preview } : {}) };
    };
    const markNotRun = (w: Waiting) => {
      notRun.add(w.toolCallId);
      emit({ type: 'tool', tool: w.tool, state: 'not_run', toolCallId: w.toolCallId });
    };
    const requestContext = new RequestContext();
    const me: ActiveRun = { runId: req.runId, controller, emit, requestContext };
    active = me;

    const aborted = new Promise<'aborted'>((resolve) => controller.signal.addEventListener('abort', () => resolve('aborted'), { once: true }));
    let reader: ReadableStreamDefaultReader<any> | undefined;
    const stopReading = async () => {
      try {
        await reader?.cancel();
      } catch {
        // the stream is already broken: nothing to cancel
      }
    };

    /** Reads one stream to its end. 'approval' = the stream ended because a call waits for the owner. */
    async function consume(stream: Stream): Promise<'done' | 'approval' | 'stopped'> {
      reader = stream.fullStream.getReader();
      for (;;) {
        const next = await Promise.race([reader.read(), aborted]);
        if (next === 'aborted') {
          await stopReading();
          end({ type: 'aborted' });
          return 'stopped';
        }
        if (next.done) break;
        const chunk = next.value as { type?: string; runId?: string; payload?: Record<string, any> };
        const payload = chunk.payload ?? {};
        switch (chunk.type) {
          case 'text-delta':
            if (typeof payload['text'] === 'string' && payload['text'] !== '') {
              quickAnswer = [];
              emit({ type: 'text', text: payload['text'] });
            }
            break;
          case 'tool-call': {
            const callArgs = (payload['args'] ?? payload['input']) as Record<string, unknown> | undefined;
            if (typeof payload['toolCallId'] === 'string') {
              seenCalls.set(payload['toolCallId'], { toolName: String(payload['toolName'] ?? ''), args: callArgs ?? {} });
            }
            if (payload['toolName'] === FULL_MODE_TOOL) {
              // not a step of the task: the short first step asked for all tools, the run starts again below
              wantsFull = true;
              noteFullModeReason(String(callArgs?.['why'] ?? ''));
              notRun.add(String(payload['toolCallId'] ?? ''));
              break;
            }
            emit(toolEvent(payload, 'call'));
            break;
          }
          case 'tool-result': {
            const callId = String(payload['toolCallId'] ?? '');
            const tName = String(payload['toolName'] ?? '');
            if (!notRun.has(callId)) emit(toolEvent(payload, 'result')); // a declined call has no result
            {
              // a ready-made script ends the run by itself (quick-stop.ts): its own short result is then the answer the owner reads
              const r = payload['result'] as { ok?: unknown; text?: unknown } | undefined;
              if (isQuickTool(tName) && r?.ok === true && typeof r.text === 'string') quickAnswer.push(r.text);
              else quickAnswer = [];
              if (requestContext.get('toolset') !== 'full' && r?.ok === true && OPENING.has(tName)) {
                const callInfo = seenCalls.get(callId);
                const moreFlag = callInfo?.args?.['more'] === true;
                if (moreFlag || isCompoundFollowUp(lastUserText)) {
                  wantsFull = true;
                  completedOpening.push(`${tName}: ${typeof r.text === 'string' ? r.text : 'выполнено'}`);
                }
              }
            }
            break;
          }
          case 'tool-error':
            if (!notRun.has(String(payload['toolCallId'] ?? ''))) emit(toolEvent(payload, 'error'));
            break;
          case 'tool-call-approval': {
            if (me.waiting) {
              // several calls waiting at once: how Mastra resumes them is not verified, so nothing is approved
              controller.abort();
              await stopReading();
              end({ type: 'error', message: 'Several actions asked for approval at once. This is not supported yet; nothing was performed.' });
              return 'stopped';
            }
            const args = payload['args'] !== null && typeof payload['args'] === 'object' ? (payload['args'] as Record<string, unknown>) : {};
            me.waiting = {
              toolCallId: String(payload['toolCallId'] ?? ''),
              tool: String(payload['toolName'] ?? 'tool'),
              args,
              mastraRunId: String(chunk.runId ?? ''),
              decided: false,
            };
            emit({ type: 'approval_request', toolCallId: me.waiting.toolCallId, tool: me.waiting.tool, args });
            break;
          }
          case 'error':
            await stopReading();
            end({ type: 'error', message: errorText(payload['error']) });
            return 'stopped';
          case 'step-finish': {
            // the spent budget of the running task, counted by our code from the stream, not from model words
            steps += 1;
            tokens += tokensOfUsage(payload['output']?.usage);
            const inputTokens = inputOfUsage(payload['output']?.usage);
            emit({ type: 'usage', steps, tokens, elapsedMs: Math.max(0, Math.round(now() - startedAt)), ...(inputTokens > 0 ? { inputTokens } : {}) });
            break;
          }
          default:
            break; // start, step-start, text-start/end, finish, ... carry nothing the UI needs
        }
      }
      return me.waiting ? 'approval' : 'done';
    }

    /** True only if the arguments Mastra holds, the ones shown to the owner and the approved hash are all the same. */
    async function argsStillMatch(w: Waiting, approvedHash: string): Promise<boolean> {
      const hashOf = (tool: string, args: unknown) => hashToolArgs(tool, bindRealPath(tool, args, deps.realPathOf?.(tool, args)));
      if (hashOf(w.tool, w.args) !== approvedHash) return false;
      try {
        const { runs } = await deps.agent.listSuspendedRuns();
        const call = runs.find((r) => r.runId === w.mastraRunId)?.toolCalls.find((c) => c.toolCallId === w.toolCallId);
        return call !== undefined && hashOf(call.toolName ?? w.tool, call.args) === approvedHash;
      } catch {
        return false; // cannot verify: do not approve
      }
    }

    try {
      noteRequest(req.compact === true ? '' : (req.messages[req.messages.length - 1]?.content ?? ''), [...req.messages.filter((m) => m.role === 'user').slice(-8).map((m) => m.content), ...(req.memory ?? [])].join('\n'));
      requestContext.set('taskId', req.runId);
      requestContext.set('private', req.private === true);
      requestContext.set('memory', req.memory ?? []);
      requestContext.set('mcp', req.mcp ?? { tools: [], notes: [] });
      requestContext.set('holdsPrivate', false);

      if (req.fullMode === true) requestContext.set('toolset', 'full');
      if (req.compact === true) requestContext.set('compact', true);
      const isLean = req.compact !== true && req.access?.level === 3 && req.access?.automat === true && requestContext.get('toolset') !== 'full';
      const initialMessages = isLean ? sliceLeanMessages(req.messages) : req.messages;
      const starting = deps.agent.stream(initialMessages, { requestContext, abortSignal: controller.signal });
      starting.catch(() => undefined); // an abort may leave this promise rejected: it is handled below
      let source = await Promise.race([starting, aborted]);
      if (source === 'aborted') {
        end({ type: 'aborted' });
        return;
      }

      for (;;) {
        const outcome = await consume(source);
        if (outcome === 'stopped') return;
        if (outcome === 'done' && wantsFull && requestContext.get('toolset') !== 'full') {
          // once per run: the same request again, now with the whole prompt and every tool the mode gives
          wantsFull = false;
          quickAnswer = [];
          requestContext.set('toolset', 'full');
          const nextMessages =
            completedOpening.length > 0
              ? req.messages.map((m, idx) =>
                  idx === req.messages.length - 1 && m.role === 'user'
                    ? {
                        ...m,
                        content: `${m.content}\n\n[Шаг 1 уже выполнен: ${completedOpening.join('; ')}. Повторно запускать программу не нужно. Подожди загрузки (wait_ms 2500), найди и проверь окно (list_windows / focus_window / screen_ocr / ui_tree / screen_read) и выполни оставшуюся часть запроса владельца. Если на экране вход в аккаунт (логин/пароль/QR-код), ошибка или другая помеха — точно опиши владельцу, что видно на экране и что нужно сделать (например, войти и написать «вошёл»).]`,
                      }
                    : m,
                )
              : req.messages;
          const again = deps.agent.stream(nextMessages, { requestContext, abortSignal: controller.signal });
          again.catch(() => undefined);
          const restarted = await Promise.race([again, aborted]);
          if (restarted === 'aborted') {
            end({ type: 'aborted' });
            return;
          }
          source = restarted;
          continue;
        }
        if (outcome === 'done') break;

        // a call waits for the owner: the answer comes from main as an approval_decision message
        const w = me.waiting!;
        const decision = await Promise.race([new Promise<ApprovalDecision>((resolve) => (me.deliver = resolve)), aborted]);
        if (decision === 'aborted') {
          end({ type: 'aborted' });
          return;
        }
        me.waiting = undefined;
        me.deliver = undefined;
        const common: Continuation = { runId: w.mastraRunId, toolCallId: w.toolCallId, requestContext, abortSignal: controller.signal };

        let next: Promise<Stream>;
        if (decision.decision === 'allow' && deps.gate && (await argsStillMatch(w, decision.argsHash))) {
          deps.gate.grant(w.toolCallId, decision.argsHash); // before Mastra continues: the tool checks it
          next = deps.agent.approveToolCall(common);
        } else if (decision.decision === 'allow') {
          if (deps.gate) emit({ type: 'approval_args_changed', approvalId: decision.approvalId });
          markNotRun(w);
          next = deps.agent.declineToolCall({ ...common, reason: DECLINE_ARGS_CHANGED });
        } else {
          markNotRun(w);
          next = deps.agent.declineToolCall({ ...common, reason: decision.reason ?? 'The owner declined this action. It was not performed.' });
        }
        next.catch(() => undefined);
        try {
          const resumed = await Promise.race([next, aborted]);
          if (resumed === 'aborted') {
            end({ type: 'aborted' });
            return;
          }
          source = resumed;
        } catch (e) {
          deps.gate?.revoke(w.toolCallId);
          throw e;
        }
        // the grant is one-time and is removed after the continuation, used or not (see below)
        const callId = w.toolCallId;
        const finishedContinuation = consume(source);
        const result = await finishedContinuation;
        deps.gate?.revoke(callId);
        if (result === 'stopped') return;
        if (result === 'done') break;
        // 'approval' again (the model asked for another action): the loop waits for the next decision
        source = { fullStream: new ReadableStream({ start: (c) => c.close() }) };
      }
      if (quickAnswer.length > 0) emit({ type: 'text', text: deps.redactText(quickAnswer.join('\n')) });
      end({ type: 'finish' });
    } catch (e) {
      await stopReading();
      end(controller.signal.aborted ? { type: 'aborted' } : { type: 'error', message: errorText(e) });
    } finally {
      deps.gate?.clear();
      active = undefined;
    }
  }

  return {
    run,
    abort(runId: string): void {
      if (active?.runId === runId) active.controller.abort();
    },
    /** The owner's decision, from main. Only a decision for the call that is waiting, once, is accepted. */
    decide(msg: ApprovalDecision): void {
      const a = active;
      if (!a || a.runId !== msg.runId || !a.waiting || a.waiting.decided || a.waiting.toolCallId !== msg.toolCallId || !a.deliver) return;
      a.waiting.decided = true;
      a.deliver(msg);
    },
    /** A tool read outside the sandbox: the run turns private and main is told so the question and the answer are kept private. */
    noteOutsideRead(): void {
      // From now on the run is private: the model list is rebuilt after an approval and must stay local (audit H1).
      active?.requestContext.set('private', true);
      last?.emitTo(last.runId, { type: 'outside_read' }); // also after Stop, kill or an error: the question must still turn private
    },
    /** A tool returned data of this computer (a file, a folder, an MCP answer): from now on the network tools of this run are refused. */
    noteLocalData(): void {
      active?.requestContext.set('holdsPrivate', true);
    },
    /** A file was written by a run that held personal data: main is told so the mark outlives this process. */
    noteTaintedFile(realPath: string): void {
      last?.emitTo(last.runId, { type: 'tainted_file', path: realPath }); // also after the run ended (audit N4)
    },
    /** Called by the logger hook for every model call of a run (the UI shows which model answered and why others were skipped). */
    noteModelCall(taskId: string, call: ModelCallEvent): void {
      if (active?.runId === taskId) active.emit({ type: 'model_call', call });
    },
    activeRunId: (): string | undefined => active?.runId,
  };
}

export type Runner = ReturnType<typeof createRunner>;
