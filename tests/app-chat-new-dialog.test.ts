import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentClient } from '../src/app/main/agent-client.js';
import { createChatService } from '../src/app/main/chat-service.js';
import { createDialogBoundary } from '../src/app/main/dialog-boundary.js';
import { openHistoryStore, type HistoryStore } from '../src/app/main/history-store.js';
import { openSettingsStore, type SettingsStore } from '../src/app/main/settings-store.js';
import type { AgentEvent, AgentRunRequest } from '../src/app/shared/agent-protocol.js';
import type { ChatEvent } from '../src/app/shared/chat.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

// N1: "Новый диалог" is a boundary, not a deletion: nothing before it is shown or sent to a model, everything stays stored.

let p: TmpProject;
let store: HistoryStore;
let settings: SettingsStore;
const url = (name: string) => `file:${join(p.root, name).split(String.fromCharCode(92)).join('/')}`;
const audit = vi.fn();

beforeEach(async () => {
  p = makeTmpProject();
  store = await openHistoryStore({ url: url('state.db'), secrets: () => [] });
  settings = await openSettingsStore({ url: url('settings.db'), actionLog: { append: vi.fn() } });
  audit.mockClear();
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

function build() {
  const sent: AgentRunRequest[] = [];
  const ends: Array<() => void> = [];
  const client: AgentClient = {
    run: vi.fn((req: AgentRunRequest, onEvent: (e: AgentEvent) => void) => {
      sent.push(req);
      return new Promise<void>((end) => {
        ends.push(end);
        onEvent({ type: 'text', text: `ответ на ${req.messages[req.messages.length - 1]!.content}` });
        onEvent({ type: 'finish' });
        end();
      });
    }),
    abort: vi.fn(),
    decideApproval: vi.fn(),
  };
  const events: ChatEvent[] = [];
  const boundary = createDialogBoundary({ settings, actionLog: { append: audit } });
  let n = 0;
  const service = createChatService({
    store,
    agent: client,
    emit: (e) => void events.push(e),
    setState: () => undefined,
    newRunId: () => `run-${++n}`,
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    dialog: boundary,
  });
  return { service, sent, events, boundary, client };
}

describe('the boundary', () => {
  it('after "Новый диалог" the next request carries none of the earlier messages, and the window history is empty', async () => {
    const { service, sent } = build();
    await service.send({ text: 'первый вопрос', private: false });
    await service.whenIdle();
    await service.send({ text: 'второй вопрос', private: false });
    await service.whenIdle();
    expect(sent[1]!.messages.map((m) => m.content)).toContain('первый вопрос'); // before: the context has the history

    await service.newDialog();
    expect(await service.history({ limit: 50 })).toEqual([]);

    await service.send({ text: 'новая тема', private: false });
    await service.whenIdle();
    expect(sent[2]!.messages.map((m) => m.content)).toEqual(['новая тема']);
    const shown = await service.history({ limit: 50 });
    expect(shown.map((m) => m.text)).toEqual(['новая тема', 'ответ на новая тема']);
  });

  it('nothing is deleted: the earlier messages stay in the database, private marks included', async () => {
    const { service } = build();
    await service.send({ text: 'тайный вопрос', private: true });
    await service.whenIdle();
    await service.newDialog();
    const all = await store.list({ limit: 50 });
    expect(all.map((m) => m.text)).toEqual(['тайный вопрос', 'ответ на тайный вопрос']);
    expect(all.every((m) => m.private)).toBe(true);
  });

  it('tells the window to clear (event "dialog-reset") and is written to the audit log without any text', async () => {
    const { service, events } = build();
    await service.send({ text: 'вопрос с секретом', private: false });
    await service.whenIdle();
    await service.newDialog();
    expect(events.filter((e) => e.type === 'dialog-reset')).toHaveLength(1);
    expect(audit).toHaveBeenCalledTimes(1);
    const entry = audit.mock.calls[0]![0] as { tool: string; decision: string; args: Record<string, unknown> };
    expect(entry.tool).toBe('setting:new_dialog');
    expect(entry.decision).toBe('auto');
    expect(JSON.stringify(entry)).not.toContain('секрет');
  });

  it('survives a restart: a new service on the same database starts after the same boundary', async () => {
    const first = build();
    await first.service.send({ text: 'до границы', private: false });
    await first.service.whenIdle();
    await first.service.newDialog();
    const second = build();
    expect(await second.service.history({ limit: 50 })).toEqual([]);
    await second.service.send({ text: 'после', private: false });
    await second.service.whenIdle();
    expect(second.sent[0]!.messages.map((m) => m.content)).toEqual(['после']);
  });

  it('works on an empty history and can be repeated', async () => {
    const { service } = build();
    await service.newDialog();
    await service.newDialog();
    await service.send({ text: 'раз', private: false });
    await service.whenIdle();
    await service.newDialog();
    expect(await service.history({ limit: 50 })).toEqual([]);
  });
});

describe('when it is refused', () => {
  it('while a request is running: nothing changes', async () => {
    const f = build();
    // the agent never answers
    (f.client.run as unknown as ReturnType<typeof vi.fn>).mockImplementation(() => new Promise<void>(() => undefined));
    await f.service.send({ text: 'долго', private: false });
    await expect(f.service.newDialog()).rejects.toThrow(/ещё работает/);
    expect(await f.boundary.read()).toBe(0);
    expect(audit).not.toHaveBeenCalled();
    expect((await f.service.history({ limit: 50 })).map((m) => m.text)).toEqual(['долго']);
  });

  it('while the app is stopped by the kill switch', async () => {
    const f = build();
    await f.service.send({ text: 'вопрос', private: false });
    await f.service.whenIdle();
    f.service.markStopped();
    await expect(f.service.newDialog()).rejects.toThrow(/остановлено/);
    expect(await f.boundary.read()).toBe(0);
    f.service.resume();
    await expect(f.service.newDialog()).resolves.toBeUndefined();
  });

  it('a write that fails leaves the dialog as it was and says so', async () => {
    const f = build();
    await f.service.send({ text: 'вопрос', private: false });
    await f.service.whenIdle();
    await settings.close();
    await expect(f.service.newDialog()).rejects.toBeTruthy();
    expect((await f.service.history({ limit: 50 })).length).toBe(2);
    settings = await openSettingsStore({ url: url('settings.db'), actionLog: { append: vi.fn() } }); // for afterEach
  });
});

describe('the stored boundary', () => {
  it('a missing value is "no boundary"; a stored whole number is the boundary', async () => {
    const boundary = createDialogBoundary({ settings, actionLog: { append: audit } });
    expect(await boundary.read()).toBe(0);
    await settings.setRaw('dialog_start_id', '42');
    expect(await boundary.read()).toBe(42);
  });

  // Changed on purpose (audit finding 7): a damaged value used to read as 0, which silently showed the whole old dialog to the
  // model again. Now it is an error, and the chat sends the request without any history and says so.
  it('a damaged value is an error, not "no boundary"', async () => {
    const boundary = createDialogBoundary({ settings, actionLog: { append: audit } });
    for (const bad of ['abc', '-5', '1.5', '', 'NaN', '9007199254740993', '[1]']) {
      await settings.setRaw('dialog_start_id', bad);
      await expect(boundary.read(), bad).rejects.toThrow(/damaged/);
    }
  });
});

describe('when the boundary cannot be read (audit finding 7)', () => {
  it('the request goes without any history (only the question), the chat says so, and the old messages are not sent', async () => {
    const f = build();
    await f.service.send({ text: 'прежний вопрос', private: false });
    await f.service.whenIdle();
    await settings.setRaw('dialog_start_id', 'garbage');
    const g = build(); // a fresh service reads the damaged value
    await g.service.send({ text: 'новый вопрос', private: false });
    await g.service.whenIdle();
    expect(g.sent[0]!.messages.map((m) => m.content)).toEqual(['новый вопрос']);
    const notice = g.events.filter((e) => e.type === 'notice').map((e) => (e as Extract<ChatEvent, { type: 'notice' }>).message);
    expect(notice).toHaveLength(1);
    expect(notice[0]!.role).toBe('system');
    expect(notice[0]!.text).toMatch(/граница диалога не читается/i);
    expect(notice[0]!.text).toMatch(/без прежних сообщений/);
  });

  it('a private message of the earlier dialog stays out as well (nothing is sent that was not meant to be)', async () => {
    const f = build();
    await f.service.send({ text: 'ТАЙНЫЙ вопрос', private: true });
    await f.service.whenIdle();
    await settings.setRaw('dialog_start_id', '1.5');
    const g = build();
    await g.service.send({ text: 'обычный', private: false });
    await g.service.whenIdle();
    expect(JSON.stringify(g.sent[0])).not.toContain('ТАЙНЫЙ');
  });

  it('"Новый диалог" repairs the boundary: the next request is a normal one again, with no notice', async () => {
    const f = build();
    await f.service.send({ text: 'до', private: false });
    await f.service.whenIdle();
    await settings.setRaw('dialog_start_id', 'garbage');
    const g = build();
    await g.service.newDialog();
    await g.service.send({ text: 'после', private: false });
    await g.service.whenIdle();
    expect(g.sent[0]!.messages.map((m) => m.content)).toEqual(['после']);
    expect(g.events.filter((e) => e.type === 'notice')).toHaveLength(0);
    expect(await g.boundary.read()).toBeGreaterThan(0);
  });

  it('a database that cannot be read gives the same: no history, a notice, and the request still runs', async () => {
    const f = build();
    await f.service.send({ text: 'до', private: false });
    await f.service.whenIdle();
    await settings.close();
    const g = build();
    await g.service.send({ text: 'во время сбоя', private: false });
    await g.service.whenIdle();
    expect(g.sent[0]!.messages.map((m) => m.content)).toEqual(['во время сбоя']);
    expect(g.events.some((e) => e.type === 'notice')).toBe(true);
    settings = await openSettingsStore({ url: url('settings.db'), actionLog: { append: vi.fn() } }); // for afterEach
  });
});
