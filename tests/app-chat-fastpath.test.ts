import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentClient } from '../src/app/main/agent-client.js';
import { createChatService } from '../src/app/main/chat-service.js';
import { openHistoryStore, type HistoryStore } from '../src/app/main/history-store.js';
import type { AgentEvent, AgentRunRequest } from '../src/app/shared/agent-protocol.js';
import type { ChatEvent } from '../src/app/shared/chat.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

let p: TmpProject;
let store: HistoryStore;
const url = (name: string) => `file:${join(p.root, name).split(String.fromCharCode(92)).join('/')}`;

beforeEach(async () => {
  p = makeTmpProject();
  store = await openHistoryStore({ url: url('state.db'), secrets: () => [] });
});
afterEach(async () => {
  await store.close();
  try {
    p.cleanup();
  } catch {
    // libsql keeps the file handle until garbage collection on Windows
  }
});

type Fast = (i: { text: string; private: boolean; runId: string }) => Promise<{ ok: boolean; text: string; tool: string } | undefined>;

function build(fastPath: Fast) {
  const sent: AgentRunRequest[] = [];
  const client: AgentClient = {
    run: vi.fn(async (req: AgentRunRequest, onEvent: (e: AgentEvent) => void) => {
      sent.push(req);
      onEvent({ type: 'text', text: 'ответ модели' });
      onEvent({ type: 'finish' });
    }),
    abort: vi.fn(),
    decideApproval: vi.fn(),
  };
  const events: ChatEvent[] = [];
  let n = 0;
  const service = createChatService({ store, agent: client, emit: (e) => void events.push(e), setState: () => undefined, newRunId: () => `run-${++n}`, log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }, fastPath });
  return { service, sent, events };
}

describe('a plain request to write to a contact does not go through the model', () => {
  it('the answer is the result of the tool, with the tool in the list of commands, and the model is not called', async () => {
    const seen: { text: string; runId: string }[] = [];
    const { service, sent, events } = build(async (i) => (seen.push({ text: i.text, runId: i.runId }), { ok: true, text: 'Открыт чат «Любимая». Сообщение отправлено.', tool: 'telegram_send' }));
    await service.send({ text: 'напиши любимой что я её люблю', private: true });
    await service.whenIdle();
    expect(sent).toHaveLength(0);
    expect(seen[0]!.runId).toBe('run-1');
    const done = events.find((e) => e.type === 'done');
    expect(done && done.type === 'done' ? done.message.text : '').toContain('Сообщение отправлено');
    expect(done && done.type === 'done' ? done.message.tools?.map((t) => [t.tool, t.status]) : []).toEqual([['telegram_send', 'ok']]);
    const shown = await service.history({ limit: 10 });
    expect(shown.map((m) => m.role)).toEqual(['user', 'assistant']);
  });

  it('a failure of the tool is shown as an error with its words', async () => {
    const { service, events } = build(async () => ({ ok: false, text: 'Окно Telegram не появилось за 20 секунд.', tool: 'telegram_send' }));
    await service.send({ text: 'напиши маме что буду в семь', private: true });
    await service.whenIdle();
    const done = events.find((e) => e.type === 'done');
    expect(done && done.type === 'done' ? done.message.status : '').toBe('error');
    expect(done && done.type === 'done' ? done.message.text : '').toContain('не появилось');
  });

  it('when the fast path says nothing the model gets the request as usual', async () => {
    const { service, sent } = build(async () => undefined);
    await service.send({ text: 'привет', private: true });
    await service.whenIdle();
    expect(sent).toHaveLength(1);
  });

  it('a fast path that throws never breaks the request: the model answers', async () => {
    const { service, sent } = build(async () => {
      throw new Error('boom');
    });
    await service.send({ text: 'напиши маме что буду в семь', private: true });
    await service.whenIdle();
    expect(sent).toHaveLength(1);
  });

  it('the window is free for the next request afterwards', async () => {
    const { service } = build(async () => ({ ok: true, text: 'Готово.', tool: 'telegram_send' }));
    await service.send({ text: 'напиши маме что буду в семь', private: true });
    await service.whenIdle();
    await expect(service.send({ text: 'и ещё напиши папе что тоже', private: true })).resolves.toBeTruthy();
  });
});
