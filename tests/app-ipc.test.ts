import { describe, expect, it, vi } from 'vitest';
import { registerIpc } from '../src/app/main/ipc.js';
import { CH, INVOKE_CHANNELS } from '../src/app/shared/channels.js';

const WIN = { id: 'win' };
const goodEvent = { sender: WIN, senderFrame: { url: 'magnus://app/index.html', parent: null } };
const evilEvents = {
  'foreign origin': { sender: WIN, senderFrame: { url: 'https://evil.example/', parent: null } },
  'another window': { sender: { id: 'x' }, senderFrame: { url: 'magnus://app/index.html', parent: null } },
  'sub frame': { sender: WIN, senderFrame: { url: 'magnus://app/index.html', parent: {} } },
  'no frame': { sender: WIN, senderFrame: null },
};

function setup() {
  const handlers = new Map<string, (e: any, payload: unknown) => Promise<any>>();
  const chat = {
    send: vi.fn(async () => ({ runId: 'r1' })),
    stop: vi.fn(async () => undefined),
    history: vi.fn(async () => [{ id: 1 }]),
    newDialog: vi.fn(async () => undefined),
    state: vi.fn(() => ({ phase: 'idle', private: false })),
  };
  const openExternal = vi.fn(async () => undefined);
  const settings = { getPrivate: vi.fn(async () => true), setPrivate: vi.fn(async () => undefined) };
  const approvalWindow = { show: vi.fn() };
  const permissions = {
    state: vi.fn(() => ({ read: { value: true, locked: false }, write: { value: false, locked: false }, cloud: { value: true, locked: false } })),
    set: vi.fn(async () => undefined),
  };
  const limits = {
    panel: vi.fn(() => ({ ceiling: { steps: 20 }, current: { steps: 20 }, providers: [] })),
    set: vi.fn(async () => undefined),
    setProviderOrder: vi.fn(async () => undefined),
  };
  const kill = {
    state: vi.fn(() => ({ stopped: false, hotkey: 'registered' })),
    kill: vi.fn(async () => ({ alreadyStopped: false, steps: [], errors: [], rejectedApprovals: 0 })),
    resume: vi.fn(async () => undefined),
    retryHotkey: vi.fn(async () => undefined),
    continueWithoutHotkey: vi.fn(async () => undefined),
  };
  const connections = {
    panel: vi.fn(() => ({ rows: [], apply: 'none' })),
    set: vi.fn(async () => ({ rows: [], apply: 'none' })),
    remove: vi.fn(async () => ({ rows: [], apply: 'none' })),
    probe: vi.fn(async () => ({ target: 'gemini', verdict: 'ok', ms: 5, reason: 'ok', viaProxy: false })),
  };
  const logs = {
    list: vi.fn(async () => [{ name: 'actions.jsonl', size: 1 }]),
    read: vi.fn(async () => ({ entries: [], nextCursor: null, scannedBytes: 0, skipped: 0, fileSize: 0 })),
  };
  const access = { state: vi.fn(() => ({ level: 1, folders: [], pending: null, until: null, now: 1, maxFolders: 20 })), stop: vi.fn(async () => ({ level: 1, folders: [], pending: null, until: null, now: 2, maxFolders: 20 })), setDuration: vi.fn(async () => ({ level: 1 })), setSystemWrite: vi.fn(async () => ({ level: 1 })) };
  const accessWindow = { show: vi.fn() };
  registerIpc({
    ipcMain: { handle: (ch: string, fn: any) => void handlers.set(ch, fn) },
    trust: { getWebContents: () => WIN, origins: ['magnus://app'] },
    log: { error: vi.fn() },
    chat: chat as never,
    openExternal,
    settings: settings as never,
    approvalWindow,
    permissions: permissions as never,
    limits: limits as never,
    kill: kill as never,
    connections: connections as never,
    logs: logs as never,
    access: access as never,
    accessWindow,
    memory: {} as never,
    consent: {} as never, usage: {} as never, models: {} as never, autostart: {} as never,
  });
  return { handlers, chat, openExternal, settings, approvalWindow, permissions, limits, kill, connections, logs, access, accessWindow };
}

describe('registerIpc', () => {
  it('registers exactly the declared invoke channels, nothing else', () => {
    const { handlers } = setup();
    expect([...handlers.keys()].sort()).toEqual([...INVOKE_CHANNELS].sort());
  });

  it('works for the real window', async () => {
    const { handlers, chat } = setup();
    expect(await handlers.get(CH.chatSend)!(goodEvent, { text: 'привет', private: true })).toEqual({ ok: true, data: { runId: 'r1' } });
    expect(chat.send).toHaveBeenCalledWith({ text: 'привет', private: true });
    expect((await handlers.get(CH.chatStop)!(goodEvent, {})).ok).toBe(true);
    expect(await handlers.get(CH.chatHistory)!(goodEvent, { limit: 20 })).toEqual({ ok: true, data: { messages: [{ id: 1 }] } });
    expect(await handlers.get(CH.chatNewDialog)!(goodEvent, {})).toEqual({ ok: true, data: {} });
    expect(chat.newDialog).toHaveBeenCalledTimes(1);
    // a payload with anything in it is refused (the channel takes nothing)
    expect((await handlers.get(CH.chatNewDialog)!(goodEvent, { before: 1 })).ok).toBe(false);
    expect(await handlers.get(CH.appState)!(goodEvent, {})).toEqual({ ok: true, data: { phase: 'idle', private: false } });
  });

  for (const [name, event] of Object.entries(evilEvents)) {
    it(`every channel refuses a request from: ${name}`, async () => {
      const { handlers, chat, openExternal, settings, approvalWindow, permissions, limits, kill, connections, logs, access, accessWindow } = setup();
      const payloads: Record<string, unknown> = {
        [CH.killGet]: {},
        [CH.killTrigger]: {},
        [CH.killResume]: {},
        [CH.killRetryHotkey]: {},
        [CH.killWaiveHotkey]: {},
        [CH.limitsGet]: {},
        [CH.limitsSet]: { steps: 5, tokens: 5000, totalMs: 20000, cloudFirstChunkMs: 1000, cloudStepMs: 2000, localFirstChunkMs: 1000, localStepMs: 2000, pages: 3, pageChars: 3000 },
        [CH.limitsOrderSet]: { order: ['groq', 'gemini', 'ollama'], disabled: [] },
        [CH.permissionsGet]: {},
        [CH.permissionsSet]: { key: 'write', value: true },
        [CH.chatSend]: { text: 'x', private: false },
        [CH.chatStop]: {},
        [CH.chatHistory]: { limit: 5 },
        [CH.chatNewDialog]: {},
        [CH.appState]: {},
        [CH.externalOpen]: { url: 'https://example.com/' },
        [CH.privateGet]: {},
        [CH.privateSet]: { value: false },
        [CH.approvalShow]: {},
        [CH.connectionsGet]: {},
        [CH.connectionsSet]: { id: 'gemini_key', value: 'AIzaSyFAKEKEYFORTESTS1234567890' },
        [CH.connectionsRemove]: { id: 'gemini_key' },
        [CH.connectionsProbe]: { target: 'gemini' },
        [CH.logsList]: {},
        [CH.logsRead]: { file: 'actions.jsonl', limit: 10 },
        [CH.accessGet]: {},
        [CH.accessShow]: {},
        [CH.accessStop]: {},
        [CH.accessSettings]: { systemWrite: false },
      };
      for (const ch of INVOKE_CHANNELS) expect(await handlers.get(ch)!(event, payloads[ch]), ch).toEqual({ ok: false, error: 'forbidden' });
      expect(chat.send).not.toHaveBeenCalled();
      expect(chat.stop).not.toHaveBeenCalled();
      expect(chat.newDialog).not.toHaveBeenCalled();
      expect(openExternal).not.toHaveBeenCalled();
      expect(settings.getPrivate).not.toHaveBeenCalled();
      expect(settings.setPrivate).not.toHaveBeenCalled();
      expect(approvalWindow.show).not.toHaveBeenCalled();
      expect(access.state).not.toHaveBeenCalled();
      expect(access.stop).not.toHaveBeenCalled();
      expect(accessWindow.show).not.toHaveBeenCalled();
      expect(permissions.set).not.toHaveBeenCalled();
      expect(limits.set).not.toHaveBeenCalled();
      expect(limits.setProviderOrder).not.toHaveBeenCalled();
      expect(kill.kill).not.toHaveBeenCalled();
      expect(kill.resume).not.toHaveBeenCalled();
      expect(kill.retryHotkey).not.toHaveBeenCalled();
      expect(kill.continueWithoutHotkey).not.toHaveBeenCalled();
      expect(connections.set).not.toHaveBeenCalled();
      expect(connections.remove).not.toHaveBeenCalled();
      expect(connections.probe).not.toHaveBeenCalled();
      expect(logs.list).not.toHaveBeenCalled();
      expect(logs.read).not.toHaveBeenCalled();
    });
  }

  it('the chat window can only ask to SHOW the approval window, nothing else about approvals', async () => {
    const { handlers, approvalWindow } = setup();
    expect((await handlers.get(CH.approvalShow)!(goodEvent, {})).ok).toBe(true);
    expect(approvalWindow.show).toHaveBeenCalledTimes(1);
    expect(await handlers.get(CH.approvalShow)!(goodEvent, { id: 'x' })).toEqual({ ok: false, error: 'invalid_request' });
    expect([...handlers.keys()].filter((k) => k.startsWith('approval:'))).toEqual([]);
  });

  it('the chat window can only READ the access level and open the access window; no access channel can change anything', async () => {
    const { handlers, access, accessWindow } = setup();
    expect(await handlers.get(CH.accessGet)!(goodEvent, {})).toEqual({ ok: true, data: { level: 1, folders: [], pending: null, until: null, now: 1, maxFolders: 20 } });
    expect(access.state).toHaveBeenCalledTimes(1);
    expect((await handlers.get(CH.accessShow)!(goodEvent, {})).ok).toBe(true);
    expect(accessWindow.show).toHaveBeenCalledTimes(1);
    expect(await handlers.get(CH.accessShow)!(goodEvent, { level: 2 })).toEqual({ ok: false, error: 'invalid_request' });
    // the only thing besides looking: the Stop button, which can only LOWER the level
    expect([...handlers.keys()].filter((k) => k.startsWith('access')).sort()).toEqual([CH.accessGet, CH.accessSettings, CH.accessShow, CH.accessStop].sort());
  });

  it('the settings of level 3 accept only a duration or the system tick, and never turn a level on', async () => {
    const { handlers, access } = setup();
    expect((await handlers.get(CH.accessSettings)!(goodEvent, { durationMinutes: 30 })).ok).toBe(true);
    expect(access.setDuration).toHaveBeenCalledWith(30, 'user');
    expect((await handlers.get(CH.accessSettings)!(goodEvent, { durationMinutes: 'unlimited' })).ok).toBe(true);
    expect((await handlers.get(CH.accessSettings)!(goodEvent, { systemWrite: true })).ok).toBe(true);
    expect(access.setSystemWrite).toHaveBeenCalledWith(true, 'user');
    for (const bad of [{}, { level: 3 }, { durationMinutes: 4 }, { durationMinutes: 1441 }, { durationMinutes: '60' }, { durationMinutes: 1.5 }, { systemWrite: 'yes' }, { source: 'kill', systemWrite: true }, null, 'x']) {
      expect(await handlers.get(CH.accessSettings)!(goodEvent, bad), JSON.stringify(bad)).toEqual({ ok: false, error: 'invalid_request' });
    }
    expect(access.setDuration).toHaveBeenCalledTimes(2);
    expect(access.setSystemWrite).toHaveBeenCalledTimes(1);
  });

  it('the Stop button of the header lowers the level; its source is fixed in main ("button"), a page cannot name one or ask for a level', async () => {
    const { handlers, access } = setup();
    expect((await handlers.get(CH.accessStop)!(goodEvent, {})).ok).toBe(true);
    expect(access.stop).toHaveBeenCalledTimes(1);
    expect(access.stop).toHaveBeenCalledWith('button');
    for (const bad of [{ level: 3 }, { source: 'kill' }, { level: 1 }, null, 'x']) {
      expect(await handlers.get(CH.accessStop)!(goodEvent, bad), JSON.stringify(bad)).toEqual({ ok: false, error: 'invalid_request' });
    }
    expect(access.stop).toHaveBeenCalledTimes(1);
  });

  it('the chat window gets NO channel to request or confirm a level', () => {
    for (const ch of [CH.accessRequest, CH.accessConfirm, CH.accessPick, CH.accessRemove, CH.accessCancel, CH.accessDisable, CH.accessState]) expect(INVOKE_CHANNELS as readonly string[]).not.toContain(ch);
  });

  it('rejects a bad payload on every channel', async () => {
    const { handlers, chat } = setup();
    expect(await handlers.get(CH.chatSend)!(goodEvent, { text: 'x' })).toEqual({ ok: false, error: 'invalid_request' });
    expect(await handlers.get(CH.chatSend)!(goodEvent, { text: 'x', private: 'yes' })).toEqual({ ok: false, error: 'invalid_request' });
    expect(await handlers.get(CH.chatStop)!(goodEvent, { extra: 1 })).toEqual({ ok: false, error: 'invalid_request' });
    expect(await handlers.get(CH.chatHistory)!(goodEvent, { limit: 1000 })).toEqual({ ok: false, error: 'invalid_request' });
    expect(chat.send).not.toHaveBeenCalled();
  });
});

describe('external:open', () => {
  it('passes a plain https link on to the confirmation dialog', async () => {
    const { handlers, openExternal } = setup();
    expect((await handlers.get(CH.externalOpen)!(goodEvent, { url: 'https://example.com/a?b=1' })).ok).toBe(true);
    expect(openExternal).toHaveBeenCalledWith('https://example.com/a?b=1');
  });

  for (const url of ['http://example.com', 'file:///C:/Windows/win.ini', 'javascript:alert(1)', 'https://user:pw@example.com', 'ms-msdt:/id', 'data:text/html,x']) {
    it(`refuses ${url}`, async () => {
      const { handlers, openExternal } = setup();
      const r = await handlers.get(CH.externalOpen)!(goodEvent, { url });
      expect(r.ok).toBe(false);
      expect(openExternal).not.toHaveBeenCalled();
    });
  }
});

describe('private mode channels', () => {
  it('get returns the stored value, set stores a boolean', async () => {
    const { handlers, settings } = setup();
    expect(await handlers.get(CH.privateGet)!(goodEvent, {})).toEqual({ ok: true, data: { value: true } });
    expect((await handlers.get(CH.privateSet)!(goodEvent, { value: false })).ok).toBe(true);
    expect(settings.setPrivate).toHaveBeenCalledWith(false);
  });

  for (const bad of [{ value: 'false' }, { value: 0 }, { value: null }, {}, { value: false, extra: 1 }, 'false', null]) {
    it(`set refuses ${JSON.stringify(bad)}`, async () => {
      const { handlers, settings } = setup();
      expect(await handlers.get(CH.privateSet)!(goodEvent, bad)).toEqual({ ok: false, error: 'invalid_request' });
      expect(settings.setPrivate).not.toHaveBeenCalled();
    });
  }
});

describe('permission channels', () => {
  it('get returns the state with locks', async () => {
    const { handlers } = setup();
    const r = await handlers.get(CH.permissionsGet)!(goodEvent, {});
    expect(r.ok).toBe(true);
    expect(r.data.write).toEqual({ value: false, locked: false });
  });

  it('set passes a known key and a boolean to the service, with the source "user"', async () => {
    const { handlers, permissions } = setup();
    expect((await handlers.get(CH.permissionsSet)!(goodEvent, { key: 'write', value: true })).ok).toBe(true);
    expect(permissions.set).toHaveBeenCalledWith('write', true, 'user');
  });

  for (const bad of [{ key: 'root', value: true }, { key: 'write', value: 'true' }, { key: 'write' }, { value: true }, { key: 'write', value: true, source: 'kill' }, null]) {
    it(`set refuses ${JSON.stringify(bad)}`, async () => {
      const { handlers, permissions } = setup();
      expect(await handlers.get(CH.permissionsSet)!(goodEvent, bad)).toEqual({ ok: false, error: 'invalid_request' });
      expect(permissions.set).not.toHaveBeenCalled();
    });
  }

  it('audit 2, N8: Write cannot be turned on while the app is stopped; turning it off still works', async () => {
    const { handlers, permissions, kill } = setup();
    kill.state.mockReturnValue({ stopped: true, hotkey: 'registered' });
    const on = await handlers.get(CH.permissionsSet)!(goodEvent, { key: 'write', value: true });
    expect(on).toEqual({ ok: false, error: expect.stringContaining('остановлено') });
    expect(permissions.set).not.toHaveBeenCalled();
    expect((await handlers.get(CH.permissionsSet)!(goodEvent, { key: 'write', value: false })).ok).toBe(true);
    expect(permissions.set).toHaveBeenCalledWith('write', false, 'user');
  });

  it('a refusal because of the environment ceiling reaches the user as a short message with the reason, not as an internal error', async () => {
    const { PermissionLockedError } = await import('../src/app/main/permission-service.js');
    const { handlers, permissions } = setup();
    permissions.set.mockRejectedValueOnce(new PermissionLockedError('write', 'Запрещено переменной окружения MAGNUS_ALLOW_WRITE'));
    const r = await handlers.get(CH.permissionsSet)!(goodEvent, { key: 'write', value: true });
    expect(r).toEqual({ ok: false, error: expect.stringContaining('MAGNUS_ALLOW_WRITE') });
  });
});

describe('limits channels', () => {
  const GOOD = { steps: 5, tokens: 5000, totalMs: 20000, cloudFirstChunkMs: 1000, cloudStepMs: 2000, localFirstChunkMs: 1000, localStepMs: 2000, pages: 3, pageChars: 3000 };
  it('get returns the panel', async () => {
    const { handlers } = setup();
    expect((await handlers.get(CH.limitsGet)!(goodEvent, {})).data).toMatchObject({ current: { steps: 20 } });
  });
  it('set passes the numbers on with the source "user"', async () => {
    const { handlers, limits } = setup();
    expect((await handlers.get(CH.limitsSet)!(goodEvent, GOOD)).ok).toBe(true);
    expect(limits.set).toHaveBeenCalledWith(GOOD, 'user');
  });
  for (const bad of [{ ...GOOD, steps: '5' }, { ...GOOD, extra: 1 }, { ...GOOD, steps: 1.5 }, { steps: 5 }, null, []]) {
    it(`set refuses ${JSON.stringify(bad)}`, async () => {
      const { handlers, limits } = setup();
      expect(await handlers.get(CH.limitsSet)!(goodEvent, bad)).toEqual({ ok: false, error: 'invalid_request' });
      expect(limits.set).not.toHaveBeenCalled();
    });
  }
  it('a refusal from the service (above the ceiling) reaches the user as a short readable message', async () => {
    const { LimitsInvalidError } = await import('../src/app/main/limits-service.js');
    const { handlers, limits } = setup();
    limits.set.mockRejectedValueOnce(new LimitsInvalidError('Шаги: допустимо от 1 до 20'));
    expect(await handlers.get(CH.limitsSet)!(goodEvent, GOOD)).toEqual({ ok: false, error: 'Шаги: допустимо от 1 до 20' });
  });
});

describe('provider order channel', () => {
  const ORDER = { order: ['groq', 'gemini', 'ollama'], disabled: ['gemini'] };
  it('passes the order on with the source "user"', async () => {
    const { handlers, limits } = setup();
    expect((await handlers.get(CH.limitsOrderSet)!(goodEvent, ORDER)).ok).toBe(true);
    expect(limits.setProviderOrder).toHaveBeenCalledWith(ORDER, 'user');
  });
  for (const bad of [{ ...ORDER, extra: 1 }, { order: ORDER.order }, { order: 'groq', disabled: [] }, { order: [1], disabled: [] }, { order: ORDER.order, disabled: [null] }, { order: Array(20).fill('groq'), disabled: [] }, null, []]) {
    it(`refuses ${JSON.stringify(bad)?.slice(0, 60)}`, async () => {
      const { handlers, limits } = setup();
      expect(await handlers.get(CH.limitsOrderSet)!(goodEvent, bad)).toEqual({ ok: false, error: 'invalid_request' });
      expect(limits.setProviderOrder).not.toHaveBeenCalled();
    });
  }
  it('a refusal from the service reaches the user as a short readable message', async () => {
    const { LimitsInvalidError } = await import('../src/app/main/limits-service.js');
    const { handlers, limits } = setup();
    limits.setProviderOrder.mockRejectedValueOnce(new LimitsInvalidError('Ollama должна быть последней'));
    expect(await handlers.get(CH.limitsOrderSet)!(goodEvent, ORDER)).toEqual({ ok: false, error: 'Ollama должна быть последней' });
  });
});

describe('kill switch channels', () => {
  it('get returns the state', async () => {
    const { handlers } = setup();
    expect(await handlers.get(CH.killGet)!(goodEvent, {})).toEqual({ ok: true, data: { stopped: false, hotkey: 'registered' } });
  });
  it('the Stop-all button kills with the source "button"', async () => {
    const { handlers, kill } = setup();
    expect((await handlers.get(CH.killTrigger)!(goodEvent, {})).ok).toBe(true);
    expect(kill.kill).toHaveBeenCalledWith('button');
  });
  it('Continue resumes with the source "button"', async () => {
    const { handlers, kill } = setup();
    expect((await handlers.get(CH.killResume)!(goodEvent, {})).ok).toBe(true);
    expect(kill.resume).toHaveBeenCalledWith('button');
  });
  it('retry and "continue without the key" are passed on', async () => {
    const { handlers, kill } = setup();
    expect((await handlers.get(CH.killRetryHotkey)!(goodEvent, {})).ok).toBe(true);
    expect((await handlers.get(CH.killWaiveHotkey)!(goodEvent, {})).ok).toBe(true);
    expect(kill.retryHotkey).toHaveBeenCalledTimes(1);
    expect(kill.continueWithoutHotkey).toHaveBeenCalledTimes(1);
  });
  for (const ch of ['killTrigger', 'killResume', 'killRetryHotkey', 'killWaiveHotkey'] as const) {
    it(`${ch} takes no payload: a source or any other property is refused`, async () => {
      const { handlers, kill } = setup();
      for (const bad of [{ source: 'hotkey' }, { x: 1 }, null, 'kill']) {
        expect(await handlers.get(CH[ch])!(goodEvent, bad)).toEqual({ ok: false, error: 'invalid_request' });
      }
      expect(kill.kill).not.toHaveBeenCalled();
      expect(kill.resume).not.toHaveBeenCalled();
    });
  }
});

describe('connections channels', () => {
  const SECRET = 'AIzaSyFAKEKEYFORTESTS1234567890';
  it('get returns the panel', async () => {
    const { handlers } = setup();
    expect(await handlers.get(CH.connectionsGet)!(goodEvent, {})).toEqual({ ok: true, data: { rows: [], apply: 'none' } });
  });
  it('set passes the id and the value to the service, and the answer holds no value', async () => {
    const { handlers, connections } = setup();
    const r = await handlers.get(CH.connectionsSet)!(goodEvent, { id: 'gemini_key', value: SECRET });
    expect(r.ok).toBe(true);
    expect(connections.set).toHaveBeenCalledWith('gemini_key', SECRET);
    expect(JSON.stringify(r)).not.toContain(SECRET);
  });
  it('remove and probe pass only the id / the target', async () => {
    const { handlers, connections } = setup();
    expect((await handlers.get(CH.connectionsRemove)!(goodEvent, { id: 'groq_key' })).ok).toBe(true);
    expect(connections.remove).toHaveBeenCalledWith('groq_key');
    expect((await handlers.get(CH.connectionsProbe)!(goodEvent, { target: 'groq' })).ok).toBe(true);
    expect(connections.probe).toHaveBeenCalledWith('groq');
  });
  const badSet: unknown[] = [{ id: 'telegram_token', value: SECRET }, { id: 'gemini_key' }, { value: SECRET }, { id: 'gemini_key', value: 5 }, { id: 'gemini_key', value: SECRET, extra: 1 }, { id: 'gemini_key', value: 'A'.repeat(2001) }, null, []];
  for (const bad of badSet) {
    it(`set refuses ${JSON.stringify(bad)?.slice(0, 50)} and does not echo the value`, async () => {
      const { handlers, connections } = setup();
      const r = await handlers.get(CH.connectionsSet)!(goodEvent, bad);
      expect(r).toEqual({ ok: false, error: 'invalid_request' });
      expect(connections.set).not.toHaveBeenCalled();
    });
  }
  it('remove / probe refuse extra or unknown fields', async () => {
    const { handlers, connections } = setup();
    for (const bad of [{ id: 'x' }, { id: 'groq_key', value: SECRET }, {}, null]) expect(await handlers.get(CH.connectionsRemove)!(goodEvent, bad)).toEqual({ ok: false, error: 'invalid_request' });
    for (const bad of [{ target: 'telegram' }, { target: 'gemini', proxy: 'http://a:b@c:1' }, {}, null]) expect(await handlers.get(CH.connectionsProbe)!(goodEvent, bad)).toEqual({ ok: false, error: 'invalid_request' });
    expect(connections.remove).not.toHaveBeenCalled();
    expect(connections.probe).not.toHaveBeenCalled();
  });
  it('a refusal from the service reaches the window as its short message; an unexpected error becomes internal_error without details', async () => {
    const { ConnectionError } = await import('../src/app/main/connections-service.js');
    const { handlers, connections } = setup();
    connections.set.mockRejectedValueOnce(new ConnectionError('Слишком короткий ключ'));
    expect(await handlers.get(CH.connectionsSet)!(goodEvent, { id: 'groq_key', value: SECRET })).toEqual({ ok: false, error: 'Слишком короткий ключ' });
    connections.set.mockRejectedValueOnce(new Error(`secret ${SECRET} leaked`));
    const r = await handlers.get(CH.connectionsSet)!(goodEvent, { id: 'groq_key', value: SECRET });
    expect(r).toEqual({ ok: false, error: 'internal_error' });
  });
  it('the handler error log does not carry the value', async () => {
    const log = { error: vi.fn() };
    const handlers = new Map<string, (e: any, p: unknown) => Promise<any>>();
    const { registerIpc: reg } = await import('../src/app/main/ipc.js');
    reg({
      ipcMain: { handle: (ch: string, fn: any) => void handlers.set(ch, fn) },
      trust: { getWebContents: () => WIN, origins: ['magnus://app'] },
      log,
      chat: {} as never, openExternal: vi.fn(), settings: {} as never, approvalWindow: { show: vi.fn() }, permissions: {} as never, limits: {} as never, kill: {} as never,
      connections: { panel: vi.fn(), remove: vi.fn(), probe: vi.fn(), set: vi.fn(async () => { throw new Error('keyring said no'); }) } as never,
      logs: {} as never, access: {} as never, accessWindow: { show: vi.fn() }, memory: {} as never, consent: {} as never, usage: {} as never, models: {} as never, autostart: {} as never,
    });
    await handlers.get(CH.connectionsSet)!(goodEvent, { id: 'gemini_key', value: SECRET });
    expect(JSON.stringify(log.error.mock.calls)).not.toContain(SECRET);
  });
});

describe('log channels', () => {
  it('list returns the files; read passes the filters on', async () => {
    const { handlers, logs } = setup();
    expect(await handlers.get(CH.logsList)!(goodEvent, {})).toEqual({ ok: true, data: { files: [{ name: 'actions.jsonl', size: 1 }] } });
    const input = { file: 'actions.jsonl', limit: 50, cursor: 120, level: 'warn', taskId: 'abc', onlyErrors: true, search: 'timeout' };
    expect((await handlers.get(CH.logsRead)!(goodEvent, input)).ok).toBe(true);
    expect(logs.read).toHaveBeenCalledWith(input);
  });
  const bad: unknown[] = [
    {}, { limit: 10 }, { file: 'a.jsonl' }, { file: 'actions.jsonl', limit: 0 }, { file: 'actions.jsonl', limit: 201 }, { file: 'actions.jsonl', limit: 1.5 },
    { file: 'actions.jsonl', limit: 10, cursor: -1 }, { file: 'actions.jsonl', limit: 10, level: 'fatal' }, { file: 'actions.jsonl', limit: 10, onlyErrors: 'yes' },
    { file: 'actions.jsonl', limit: 10, search: 'x'.repeat(201) }, { file: 'actions.jsonl', limit: 10, taskId: 'x'.repeat(65) }, { file: 'x'.repeat(65), limit: 10 },
    { file: 'actions.jsonl', limit: 10, dir: 'C:\\Windows' }, null, [],
  ];
  for (const b of bad) {
    it(`read refuses ${JSON.stringify(b)?.slice(0, 60)}`, async () => {
      const { handlers, logs } = setup();
      expect(await handlers.get(CH.logsRead)!(goodEvent, b)).toEqual({ ok: false, error: 'invalid_request' });
      expect(logs.read).not.toHaveBeenCalled();
    });
  }
  it('list takes no payload', async () => {
    const { handlers } = setup();
    expect(await handlers.get(CH.logsList)!(goodEvent, { dir: 'x' })).toEqual({ ok: false, error: 'invalid_request' });
  });
  it('a refused file name reaches the window as a short message', async () => {
    const { LogError } = await import('../src/app/main/log-reader.js');
    const { handlers, logs } = setup();
    logs.read.mockRejectedValueOnce(new LogError('Этот файл нельзя открыть'));
    expect(await handlers.get(CH.logsRead)!(goodEvent, { file: '../x', limit: 10 })).toEqual({ ok: false, error: 'Этот файл нельзя открыть' });
  });
});
