import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentClient } from '../src/app/main/agent-client.js';
import { createChatService } from '../src/app/main/chat-service.js';
import { openHistoryStore, type HistoryStore } from '../src/app/main/history-store.js';
import type { AgentEvent, AgentRunRequest } from '../src/app/shared/agent-protocol.js';
import type { ChatEvent, ChatMessage } from '../src/app/shared/chat.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

let p: TmpProject;
let store: HistoryStore;
beforeEach(async () => {
  p = makeTmpProject();
  store = await openHistoryStore({ url: `file:${join(p.root, 'state.db').replace(/\\/g, '/')}`, secrets: () => [] });
});
afterEach(async () => {
  await store.close();
  try {
    p.cleanup();
  } catch {
    // libsql keeps the file handle until garbage collection on Windows
  }
});

/** Runs one request; `events` are what the agent process reports (the model can say anything in its text). */
async function ask(events: AgentEvent[]): Promise<{ message: ChatMessage; chat: ChatEvent[] }> {
  const chat: ChatEvent[] = [];
  const agent: AgentClient = {
    run: vi.fn(async (_req: AgentRunRequest, onEvent) => {
      for (const e of events) onEvent(e);
    }),
    abort: vi.fn(),
    decideApproval: vi.fn(),
  };
  const service = createChatService({ store, agent, emit: (e) => void chat.push(e), setState: () => undefined, newRunId: () => 'run1', log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } });
  await service.send({ text: 'сделай', private: false });
  await service.whenIdle();
  const done = chat.find((e): e is Extract<ChatEvent, { type: 'done' }> => e.type === 'done')!;
  return { message: done.message, chat };
}
const text = (t: string): AgentEvent => ({ type: 'text', text: t });
const tool = (name: string, state: 'call' | 'result' | 'error' | 'not_run', id = `${name}-1`): AgentEvent => ({ type: 'tool', tool: name, state, toolCallId: id });
const FIN: AgentEvent = { type: 'finish' };

describe('the tools note comes from the real tool events', () => {
  it('THE LYING MODEL: it writes "файл создан" but no tool was called, so the note says none were called', async () => {
    const { message } = await ask([text('Готово, файл note.txt создан в sandbox.'), FIN]);
    expect(message.text).toContain('файл note.txt создан');
    expect(message.tools).toEqual([]);
  });

  it('text that names a tool does not make it "called"', async () => {
    const { message } = await ask([text('Я вызвал read_file и write_file, всё прочитано.'), FIN]);
    expect(message.tools).toEqual([]);
  });

  it('a call with a result is "ok"', async () => {
    const { message } = await ask([tool('read_file', 'call'), tool('read_file', 'result'), text('прочитал'), FIN]);
    expect(message.tools).toMatchObject([{ tool: 'read_file', status: 'ok' }]);
  });

  it('a call that failed is "error"', async () => {
    const { message } = await ask([tool('read_file', 'call'), tool('read_file', 'error'), FIN]);
    expect(message.tools).toMatchObject([{ tool: 'read_file', status: 'error' }]);
  });

  it('a call the runner marked "not_run" (declined, revoked) stays "not_run", even if a stray result follows', async () => {
    const { message } = await ask([tool('write_file', 'call'), tool('write_file', 'not_run'), tool('write_file', 'result'), FIN]);
    expect(message.tools).toMatchObject([{ tool: 'write_file', status: 'not_run' }]);
  });

  it('a call that never got an outcome by the end of the run is "not_run"', async () => {
    const { message } = await ask([tool('write_file', 'call'), FIN]);
    expect(message.tools).toMatchObject([{ tool: 'write_file', status: 'not_run' }]);
  });

  it('calls are kept in order, one entry per call (two calls of the same tool are two entries)', async () => {
    const { message } = await ask([
      tool('read_file', 'call', 'a'),
      tool('read_file', 'result', 'a'),
      tool('write_file', 'call', 'b'),
      tool('write_file', 'not_run', 'b'),
      tool('read_file', 'call', 'c'),
      tool('read_file', 'error', 'c'),
      FIN,
    ]);
    expect(message.tools).toMatchObject([
      { tool: 'read_file', status: 'ok' },
      { tool: 'write_file', status: 'not_run' },
      { tool: 'read_file', status: 'error' },
    ]);
  });

  it('an outcome for a call that was never announced is still recorded as a call', async () => {
    const { message } = await ask([tool('read_file', 'result', 'x'), FIN]);
    expect(message.tools).toMatchObject([{ tool: 'read_file', status: 'ok' }]);
  });

  it('a stopped run keeps what happened before the stop', async () => {
    const { message } = await ask([tool('read_file', 'call'), tool('read_file', 'result'), { type: 'aborted' }]);
    expect(message.status).toBe('stopped');
    expect(message.tools).toMatchObject([{ tool: 'read_file', status: 'ok' }]);
  });

  it('a failed run keeps what happened before the error', async () => {
    const { message } = await ask([tool('read_file', 'call'), { type: 'error', message: 'boom' }]);
    expect(message.status).toBe('error');
    expect(message.tools).toMatchObject([{ tool: 'read_file', status: 'not_run' }]);
  });

  it('an odd tool name is cut and cleaned, and the number of entries is limited', async () => {
    const weird = `x${'a'.repeat(200)}<script>`;
    const many = Array.from({ length: 80 }, (_, i) => [tool('read_file', 'call', `c${i}`), tool('read_file', 'result', `c${i}`)]).flat();
    const { message } = await ask([tool(weird, 'call', 'w'), tool(weird, 'result', 'w'), ...many, FIN]);
    expect(message.tools![0]!.tool.length).toBeLessThanOrEqual(64);
    expect(message.tools![0]!.tool).not.toMatch(/[<>]/);
    expect(message.tools!.length).toBeLessThanOrEqual(50);
  });

  it('the saved message has the same note as the one shown', async () => {
    const { message } = await ask([tool('read_file', 'call'), tool('read_file', 'result'), FIN]);
    const saved = (await store.list({ limit: 10 })).find((m) => m.id === message.id)!;
    expect(saved.tools).toEqual(message.tools);
  });

  it('only answers of the assistant have a note: the user message and notices have none', async () => {
    const { chat } = await ask([FIN]);
    const user = chat.find((e) => e.type === 'user-message') as Extract<ChatEvent, { type: 'user-message' }>;
    expect(user.message.tools).toBeUndefined();
  });

  it('the live "tool" event is passed on to the window with its state', async () => {
    const { chat } = await ask([tool('read_file', 'call'), tool('read_file', 'result'), FIN]);
    expect(chat.filter((e) => e.type === 'tool').map((e) => (e as { state: string }).state)).toEqual(['call', 'result']);
  });
});
