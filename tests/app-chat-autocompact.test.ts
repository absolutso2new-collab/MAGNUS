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

/** `inputTokens`: what the model reports for each ordinary request; the summary request reports a small prompt. */
function build(inputTokens: number, over: { autoCompact?: () => boolean } = {}) {
  const sent: AgentRunRequest[] = [];
  const client: AgentClient = {
    run: vi.fn(async (req: AgentRunRequest, onEvent: (e: AgentEvent) => void) => {
      sent.push(req);
      onEvent({ type: 'model_call', call: { provider: 'ollama', model: 'q', status: 200, ms: 5 } });
      onEvent({ type: 'usage', steps: 1, tokens: inputTokens + 20, elapsedMs: 5, inputTokens: req.compact ? 900 : inputTokens });
      onEvent({ type: 'text', text: req.compact ? 'Резюме: владелец просил открыть Telegram.' : 'ответ '.repeat(400) });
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
    contextWindow: () => 8192,
    ...over,
  });
  return { service, sent, events };
}

const settle = async (service: { whenIdle(): Promise<void> }) => {
  await service.whenIdle();
  await new Promise((r) => setTimeout(r, 30));
  await service.whenIdle();
};

describe('automatic compression of the context', () => {
  it('at 80 percent and more the dialog is compressed by itself after the answer, with a summary request that has no tools', async () => {
    const { service, sent, events } = build(7000);
    await service.send({ text: 'открой телеграм ' + 'и ещё '.repeat(300), private: true });
    await settle(service);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.compact).toBe(true);
    expect(events.some((e) => e.type === 'notice' && /сжимаю/i.test(e.message.text))).toBe(true);
    const shown = await service.history({ limit: 50 });
    expect(shown.find((m) => m.role === 'system' && m.text.startsWith(COMPACT_MARK))).toBeTruthy();
    expect(shown.filter((m) => m.role === 'user' || m.role === 'assistant').length).toBeGreaterThanOrEqual(2);
  });

  it('below 80 percent nothing happens', async () => {
    const { service, sent } = build(5000);
    await service.send({ text: 'привет ' + 'ещё '.repeat(300), private: true });
    await settle(service);
    expect(sent).toHaveLength(1);
  });

  it('does not loop: the summary request itself never starts another compression', async () => {
    const { service, sent } = build(8000);
    await service.send({ text: 'раз ' + 'два '.repeat(600), private: true });
    await settle(service);
    expect(sent.filter((r) => r.compact)).toHaveLength(1);
    expect(sent).toHaveLength(2);
  });

  it('when the dialog is a small part of the context compression cannot help: the owner is told why instead', async () => {
    const { service, sent, events } = build(7500);
    await service.send({ text: 'привет', private: true });
    await settle(service);
    expect(sent.filter((r) => r.compact)).toHaveLength(0);
    const note = events.find((e) => e.type === 'notice' && /системн/i.test(e.message.text));
    expect(note).toBeTruthy();
  });

  it('can be switched off', async () => {
    const { service, sent } = build(7500, { autoCompact: () => false });
    await service.send({ text: 'открой ' + 'ещё '.repeat(300), private: true });
    await settle(service);
    expect(sent).toHaveLength(1);
  });
});
