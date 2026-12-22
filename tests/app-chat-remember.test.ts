import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentClient } from '../src/app/main/agent-client.js';
import { createChatService, parseRemember } from '../src/app/main/chat-service.js';
import { UserFacingError } from '../src/app/main/ipc-guard.js';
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

describe('parseRemember', () => {
  it('takes the text after "запомни", "запомнить" or /remember', () => {
    expect(parseRemember('запомни: рабочий проект в Aurogram')).toEqual({ text: 'рабочий проект в Aurogram' });
    expect(parseRemember('Запомни, что я люблю чай')).toEqual({ text: 'я люблю чай' });
    expect(parseRemember('  /remember мой ник в Aurogram: neko  ')).toEqual({ text: 'мой ник в Aurogram: neko' });
    expect(parseRemember('запомнить - пароль от wifi в блокноте')).toEqual({ text: 'пароль от wifi в блокноте' });
  });
  it('a bare command asks what to remember; ordinary text is not a command', () => {
    expect(parseRemember('запомни')).toEqual({ text: '' });
    expect(parseRemember('/remember')).toEqual({ text: '' });
    expect(parseRemember('Ты можешь запомнить это?')).toBeUndefined();
    expect(parseRemember('запомнил бы я, но нет')).toBeUndefined();
    expect(parseRemember('привет')).toBeUndefined();
  });
});

function build(remember?: (text: string) => Promise<unknown>) {
  const sent: AgentRunRequest[] = [];
  const client: AgentClient = {
    run: vi.fn(async (req: AgentRunRequest, onEvent: (e: AgentEvent) => void) => {
      sent.push(req);
      onEvent({ type: 'text', text: 'ок' });
      onEvent({ type: 'finish' });
    }),
    abort: vi.fn(),
    decideApproval: vi.fn(),
  };
  const events: ChatEvent[] = [];
  let n = 0;
  const service = createChatService({ store, agent: client, emit: (e) => void events.push(e), setState: () => undefined, newRunId: () => `run-${++n}`, log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }, ...(remember ? { remember } : {}) });
  return { service, sent, events };
}

describe('"запомни" in the chat', () => {
  it('saves the note, tells the owner what was saved and where it is visible, and does not run the model', async () => {
    const remember = vi.fn(async () => undefined);
    const { service, sent, events } = build(remember);
    await service.send({ text: 'запомни: рабочий проект в Aurogram', private: true });
    expect(remember).toHaveBeenCalledWith('рабочий проект в Aurogram');
    expect(sent).toHaveLength(0);
    const note = events.find((e) => e.type === 'notice');
    expect(note && note.type === 'notice' ? note.message.text : '').toContain('рабочий проект в Aurogram');
    expect(note && note.type === 'notice' ? note.message.text : '').toMatch(/Приватно/);
  });

  it('a bare "запомни" explains how to use it and saves nothing', async () => {
    const remember = vi.fn(async () => undefined);
    const { service, events } = build(remember);
    await service.send({ text: 'запомни', private: true });
    expect(remember).not.toHaveBeenCalled();
    const note = events.find((e) => e.type === 'notice');
    expect(note && note.type === 'notice' ? note.message.text : '').toMatch(/запомни:/);
  });

  it('a refusal of the memory (full, stopped) reaches the owner as it is', async () => {
    const { service } = build(async () => {
      throw new UserFacingError('Память заполнена');
    });
    await expect(service.send({ text: 'запомни: что-то', private: true })).rejects.toThrow('Память заполнена');
  });

  it('a build without memory says so', async () => {
    const { service, events } = build();
    await service.send({ text: 'запомни: что-то', private: true });
    const note = events.find((e) => e.type === 'notice');
    expect(note && note.type === 'notice' ? note.message.text : '').toMatch(/недоступн/);
  });

  it('an ordinary message that only mentions remembering goes to the model', async () => {
    const remember = vi.fn(async () => undefined);
    const { service, sent } = build(remember);
    await service.send({ text: 'Ты можешь запомнить это?', private: true });
    await service.whenIdle();
    expect(sent).toHaveLength(1);
    expect(remember).not.toHaveBeenCalled();
  });
});

describe('which notes a run may see', () => {
  function withMemory(cloudIds: () => string[] | undefined, providerOrder?: () => string[] | undefined) {
    const forRun = vi.fn(async (_o: { private: boolean }) => ['рабочий проект']);
    const client: AgentClient = {
      run: vi.fn(async (_req: AgentRunRequest, onEvent: (e: AgentEvent) => void) => {
        onEvent({ type: 'text', text: 'ок' });
        onEvent({ type: 'finish' });
      }),
      abort: vi.fn(),
      decideApproval: vi.fn(),
    };
    let n = 0;
    const service = createChatService({ store, agent: client, emit: () => undefined, setState: () => undefined, newRunId: () => `run-${++n}`, log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }, memory: { forRun }, ...(cloudIds ? { cloudIds: cloudIds as () => string[] } : {}), ...(providerOrder ? { providerOrder } : {}) });
    return { service, forRun };
  }

  it('with no cloud service connected nothing can leave the computer, so a request without "Приватно" sees all notes too', async () => {
    const { service, forRun } = withMemory(() => []);
    await service.send({ text: 'привет', private: false });
    await service.whenIdle();
    expect(forRun).toHaveBeenCalledWith({ private: true });
  });

  it('with a cloud service connected the rule stays: only notes marked for the cloud', async () => {
    const { service, forRun } = withMemory(() => ['groq']);
    await service.send({ text: 'привет', private: false });
    await service.whenIdle();
    expect(forRun).toHaveBeenCalledWith({ private: false });
  });

  it('an order that the owner emptied also means local only', async () => {
    const { service, forRun } = withMemory(() => ['groq'], () => []);
    await service.send({ text: 'привет', private: false });
    await service.whenIdle();
    expect(forRun).toHaveBeenCalledWith({ private: true });
  });
});
