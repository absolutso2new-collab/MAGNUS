import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentClient } from '../src/app/main/agent-client.js';
import { COMPACT_MARK, createChatService } from '../src/app/main/chat-service.js';
import { createDialogBoundary } from '../src/app/main/dialog-boundary.js';
import { openHistoryStore, type HistoryStore } from '../src/app/main/history-store.js';
import { openSettingsStore, type SettingsStore } from '../src/app/main/settings-store.js';
import type { AgentEvent, AgentRunRequest } from '../src/app/shared/agent-protocol.js';
import type { ChatEvent } from '../src/app/shared/chat.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

let p: TmpProject;
let store: HistoryStore;
let settings: SettingsStore;
const url = (name: string) => `file:${join(p.root, name).split(String.fromCharCode(92)).join('/')}`;

beforeEach(async () => {
  p = makeTmpProject();
  store = await openHistoryStore({ url: url('state.db'), secrets: () => [] });
  settings = await openSettingsStore({ url: url('settings.db'), actionLog: { append: vi.fn() } });
});
afterEach(async () => {
  await store.close();
  await settings.close();
  try {
    p.cleanup();
  } catch {
    // libsql keeps the file handle until garbage collection on Windows
  }
});

function build(script?: (req: AgentRunRequest, onEvent: (e: AgentEvent) => void) => void) {
  const sent: AgentRunRequest[] = [];
  const client: AgentClient = {
    run: vi.fn(async (req: AgentRunRequest, onEvent: (e: AgentEvent) => void) => {
      sent.push(req);
      if (script) return script(req, onEvent);
      onEvent({ type: 'text', text: `ответ на ${req.messages[req.messages.length - 1]!.content}` });
      onEvent({ type: 'finish' });
    }),
    abort: vi.fn(),
    decideApproval: vi.fn(),
  };
  const events: ChatEvent[] = [];
  let n = 0;
  const service = createChatService({
    store,
    agent: client,
    emit: (e) => void events.push(e),
    setState: () => undefined,
    newRunId: () => `run-${++n}`,
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    dialog: createDialogBoundary({ settings, actionLog: { append: vi.fn() } }),
    contextWindow: (provider) => (provider === 'ollama' ? 8192 : 100_000),
  });
  return { service, sent, events };
}

describe('/clear', () => {
  it('starts a new dialog and never reaches the model', async () => {
    const { service, sent, events } = build();
    await service.send({ text: 'привет', private: false });
    await service.whenIdle();
    await service.send({ text: '/clear', private: false });
    expect(sent).toHaveLength(1);
    expect(events.some((e) => e.type === 'dialog-reset')).toBe(true);
    expect(await service.history({ limit: 50 })).toEqual([]);
  });

  it('works in any letter case and with spaces around', async () => {
    const { service, sent } = build();
    await service.send({ text: '  /CLEAR ', private: false });
    expect(sent).toHaveLength(0);
  });

  it('a line that only starts with the command is an ordinary message', async () => {
    const { service, sent } = build();
    await service.send({ text: '/clear всё и сразу', private: false });
    await service.whenIdle();
    expect(sent).toHaveLength(1);
  });
});

describe('/compact', () => {
  it('asks the model for a summary; the chat keeps every message and the model gets the summary instead of the earlier ones', async () => {
    const { service, sent, events } = build((req, onEvent) => {
      const last = req.messages[req.messages.length - 1]!.content;
      onEvent({ type: 'text', text: last.includes('сводку') ? 'Владелец просил открыть Telegram. Сделано: открыт.' : 'ок' });
      onEvent({ type: 'finish' });
    });
    await service.send({ text: 'открой телеграм', private: false });
    await service.whenIdle();
    await service.send({ text: '/compact', private: false });
    await service.whenIdle();
    expect(sent).toHaveLength(2);
    expect(sent[1]!.messages.map((m) => m.content)).toContain('открой телеграм');
    expect(sent[1]!.messages.at(-1)!.content).toContain('сводку');
    expect(sent[1]!.compact).toBe(true);
    expect(events.some((e) => e.type === 'dialog-reset')).toBe(false);
    expect(events.some((e) => e.type === 'context-clear')).toBe(true);
    const shown = await service.history({ limit: 50 });
    expect(shown.map((m) => m.role)).toEqual(['user', 'assistant', 'system']);
    expect(shown[0]!.text).toBe('открой телеграм');
    expect(shown[2]!.text.startsWith(COMPACT_MARK)).toBe(true);
    expect(shown[2]!.text).toContain('Владелец просил открыть Telegram');
    await service.send({ text: 'а теперь закрой', private: false });
    await service.whenIdle();
    expect(sent[2]!.messages[0]!.content).toContain('Владелец просил открыть Telegram');
    expect(sent[2]!.messages.map((m) => m.content)).not.toContain('открой телеграм');
  });

  it('a second compression is made from the first summary and what came after it', async () => {
    const { service, sent } = build((req, onEvent) => {
      const last = req.messages[req.messages.length - 1]!.content;
      onEvent({ type: 'text', text: last.includes('сводку') ? `Сводка номер ${req.messages.length}.` : 'ок' });
      onEvent({ type: 'finish' });
    });
    await service.send({ text: 'первый вопрос', private: false });
    await service.whenIdle();
    await service.send({ text: '/compact', private: false });
    await service.whenIdle();
    await service.send({ text: 'второй вопрос', private: false });
    await service.whenIdle();
    await service.send({ text: '/compact', private: false });
    await service.whenIdle();
    const second = sent.filter((r) => r.compact)[1]!;
    const texts = second.messages.map((m) => m.content).join('|');
    expect(texts).toContain('Сводка номер');
    expect(texts).toContain('второй вопрос');
    expect(texts).not.toContain('первый вопрос');
    expect((await service.history({ limit: 50 })).filter((m) => m.role === 'system' && m.text.startsWith(COMPACT_MARK))).toHaveLength(2);
  });

  it('with nothing to compress the model is not asked and the owner is told', async () => {
    const { service, sent, events } = build();
    await service.send({ text: '/compact', private: false });
    await service.whenIdle();
    expect(sent).toHaveLength(0);
    expect(events.some((e) => e.type === 'notice' && /нечего/.test(e.message.text))).toBe(true);
  });

  it('if the model fails the dialog stays as it was', async () => {
    let first = true;
    const { service, events } = build((_req, onEvent) => {
      if (first) {
        first = false;
        onEvent({ type: 'text', text: 'ок' });
        onEvent({ type: 'finish' });
        return;
      }
      onEvent({ type: 'error', message: 'модель недоступна' });
    });
    await service.send({ text: 'вопрос', private: false });
    await service.whenIdle();
    await service.send({ text: '/compact', private: false });
    await service.whenIdle();
    const shown = await service.history({ limit: 50 });
    expect(shown.map((m) => m.text)).toContain('вопрос');
    expect(events.some((e) => e.type === 'dialog-reset')).toBe(false);
    expect(events.some((e) => e.type === 'done' && /не удалось сжать/i.test(e.message.text))).toBe(true);
  });

  it('a private dialog stays private: the summary is stored as private', async () => {
    const { service } = build();
    await service.send({ text: 'секрет', private: true });
    await service.whenIdle();
    await service.send({ text: '/compact', private: false });
    await service.whenIdle();
    const shown = await service.history({ limit: 50 });
    const row = shown.find((m) => m.role === 'system' && m.text.startsWith(COMPACT_MARK));
    expect(row?.private).toBe(true);
  });
});

describe('the context gauge event', () => {
  it('reports the real prompt size of the last step and the window of the model that answered', async () => {
    const { service, events } = build((_req, onEvent) => {
      onEvent({ type: 'model_call', call: { provider: 'ollama', model: 'q', status: 200, ms: 5 } });
      onEvent({ type: 'usage', steps: 1, tokens: 700, elapsedMs: 5, inputTokens: 650 });
      onEvent({ type: 'text', text: 'ок' });
      onEvent({ type: 'finish' });
    });
    await service.send({ text: 'привет', private: false });
    await service.whenIdle();
    expect(events.find((e) => e.type === 'context')).toEqual({ type: 'context', used: 650, window: 8192 });
  });
});
