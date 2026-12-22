import { describe, expect, it, vi } from 'vitest';
import { registerAccessIpc } from '../src/app/main/access-ipc.js';
import { AccessError, AccessFolderError } from '../src/app/main/access-service.js';
import { ACCESS_INVOKE_CHANNELS, CH, INVOKE_CHANNELS } from '../src/app/shared/channels.js';

const ACCESS_WIN = { id: 'access-window' };
const CHAT_WIN = { id: 'chat-window' };
const ev = (sender: unknown, url = 'magnus://app/access.html', parent: unknown = null) => ({ sender, senderFrame: { url, parent } });

const STATE = { level: 1, folders: [], pending: null, now: 5, maxFolders: 20 };

function setup(over: { pick?: () => Promise<string | undefined>; addFolder?: (p: string) => Promise<string> } = {}) {
  const handlers = new Map<string, (e: any, payload: unknown) => Promise<any>>();
  const service = {
    state: vi.fn(() => STATE),
    addFolder: vi.fn(over.addFolder ?? (async (p: string) => p)),
    removeFolder: vi.fn(async () => undefined),
    requestEnable: vi.fn(async () => STATE),
    confirmEnable: vi.fn(async () => ({ ok: true }) as const),
    cancelEnable: vi.fn(async () => STATE),
    disable: vi.fn(async () => STATE),
  };
  const pickFolder = vi.fn(over.pick ?? (async () => 'C:\\Work'));
  registerAccessIpc({
    ipcMain: { handle: (ch: string, fn: any) => void handlers.set(ch, fn) },
    // ONLY the access window is trusted here
    trust: { getWebContents: () => ACCESS_WIN, origins: ['magnus://app'] },
    log: { error: vi.fn() },
    service: service as never,
    pickFolder,
  });
  return { handlers, service, pickFolder };
}

describe('the access channels', () => {
  it('are separate from the chat channels, and the chat window gets no way to change anything', () => {
    for (const ch of ACCESS_INVOKE_CHANNELS) expect(INVOKE_CHANNELS as readonly string[]).not.toContain(ch);
    expect(INVOKE_CHANNELS).toContain(CH.accessGet);
    expect(INVOKE_CHANNELS).toContain(CH.accessShow);
    for (const ch of [CH.accessPick, CH.accessRemove, CH.accessRequest, CH.accessConfirm, CH.accessCancel, CH.accessDisable]) expect(INVOKE_CHANNELS as readonly string[]).not.toContain(ch);
  });

  it('registers exactly the declared access channels', () => {
    const { handlers } = setup();
    expect([...handlers.keys()].sort()).toEqual([...ACCESS_INVOKE_CHANNELS].sort());
  });

  it('the access window reads the state and runs the whole flow', async () => {
    const { handlers, service } = setup();
    const w = ev(ACCESS_WIN);
    expect(await handlers.get(CH.accessState)!(w, {})).toEqual({ ok: true, data: STATE });
    expect((await handlers.get(CH.accessRemove)!(w, { path: 'C:\\Work' })).ok).toBe(true);
    expect(service.removeFolder).toHaveBeenCalledWith('C:\\Work', 'user');
    expect((await handlers.get(CH.accessRequest)!(w, { level: 2 })).ok).toBe(true);
    expect(service.requestEnable).toHaveBeenCalledWith(2);
    expect(await handlers.get(CH.accessConfirm)!(w, { level: 2 })).toEqual({ ok: true, data: { ok: true } });
    expect(service.confirmEnable).toHaveBeenCalledWith(2, undefined);
    expect((await handlers.get(CH.accessCancel)!(w, {})).ok).toBe(true);
    expect((await handlers.get(CH.accessDisable)!(w, {})).ok).toBe(true);
    expect(service.disable).toHaveBeenCalledWith('user'); // the source is fixed in main
  });

  describe('picking a folder', () => {
    it('main opens the dialog and adds what the owner chose', async () => {
      const { handlers, service, pickFolder } = setup();
      expect(await handlers.get(CH.accessPick)!(ev(ACCESS_WIN), {})).toEqual({ ok: true, data: { ok: true, added: 'C:\\Work' } });
      expect(pickFolder).toHaveBeenCalledOnce();
      expect(service.addFolder).toHaveBeenCalledWith('C:\\Work', 'user');
    });

    it('a closed dialog adds nothing', async () => {
      const { handlers, service } = setup({ pick: async () => undefined });
      expect(await handlers.get(CH.accessPick)!(ev(ACCESS_WIN), {})).toEqual({ ok: true, data: { ok: false, reason: 'cancelled' } });
      expect(service.addFolder).not.toHaveBeenCalled();
    });

    it('a refused folder comes back as a short message, not as an error', async () => {
      const { handlers } = setup({
        addFolder: async () => {
          throw new AccessFolderError('drive_root');
        },
      });
      const r = await handlers.get(CH.accessPick)!(ev(ACCESS_WIN), {});
      expect(r).toMatchObject({ ok: true, data: { ok: false, reason: 'rejected' } });
      expect(r.data.message).toContain('Корень диска');
    });

    it('a page cannot name the folder: any payload is refused and no dialog opens', async () => {
      const { handlers, pickFolder, service } = setup();
      for (const bad of [{ path: 'C:\\' }, { path: '' }, null, 'C:\\Windows']) {
        expect(await handlers.get(CH.accessPick)!(ev(ACCESS_WIN), bad)).toEqual({ ok: false, error: 'invalid_request' });
      }
      expect(pickFolder).not.toHaveBeenCalled();
      expect(service.addFolder).not.toHaveBeenCalled();
    });

    it('an unexpected failure is reported without internals', async () => {
      const { handlers } = setup({
        addFolder: async () => {
          throw new Error('disk exploded at C:\\secret');
        },
      });
      expect(await handlers.get(CH.accessPick)!(ev(ACCESS_WIN), {})).toEqual({ ok: false, error: 'internal_error' });
    });
  });

  it('a refusal of the service is shown to the owner as a message', async () => {
    const { handlers, service } = setup();
    service.requestEnable.mockRejectedValueOnce(new AccessError('no_folders'));
    const r = await handlers.get(CH.accessRequest)!(ev(ACCESS_WIN), { level: 2 });
    expect(r).toEqual({ ok: false, error: 'Сначала выберите хотя бы одну папку.' });
  });

  it('THE CHAT WINDOW CANNOT TOUCH ACCESS: every access channel refuses it and nothing happens', async () => {
    const { handlers, service, pickFolder } = setup();
    const payloads: Record<string, unknown> = {
      [CH.accessState]: {},
      [CH.accessPick]: {},
      [CH.accessRemove]: { path: 'C:\\Work' },
      [CH.accessRequest]: { level: 2 },
      [CH.accessConfirm]: { level: 2 },
      [CH.accessCancel]: {},
      [CH.accessDisable]: {},
    };
    for (const ch of ACCESS_INVOKE_CHANNELS) {
      expect(await handlers.get(ch)!(ev(CHAT_WIN, 'magnus://app/index.html'), payloads[ch]), ch).toEqual({ ok: false, error: 'forbidden' });
    }
    expect(pickFolder).not.toHaveBeenCalled();
    for (const fn of Object.values(service)) expect(fn).not.toHaveBeenCalled();
  });

  for (const [name, event] of Object.entries({
    'foreign origin': ev(ACCESS_WIN, 'https://evil.example/access.html'),
    'sub frame': ev(ACCESS_WIN, 'magnus://app/access.html', {}),
    'no frame': { sender: ACCESS_WIN, senderFrame: null },
  })) {
    it(`refuses the confirmation from ${name}`, async () => {
      const { handlers, service } = setup();
      expect(await handlers.get(CH.accessConfirm)!(event, { level: 2 })).toEqual({ ok: false, error: 'forbidden' });
      expect(service.confirmEnable).not.toHaveBeenCalled();
    });
  }

  it('level 3 can be requested and confirmed through the access window like level 2', async () => {
    const { handlers, service } = setup();
    const w = ev(ACCESS_WIN);
    expect((await handlers.get(CH.accessRequest)!(w, { level: 3 })).ok).toBe(true);
    expect(service.requestEnable).toHaveBeenCalledWith(3);
    expect((await handlers.get(CH.accessConfirm)!(w, { level: 3 })).ok).toBe(true);
    expect(service.confirmEnable).toHaveBeenCalledWith(3, undefined);
  });

  for (const bad of [{}, { level: 4 }, { level: 1 }, { level: '2' }, { level: '3' }, { level: 3, extra: 1 }, { level: 3, durationMs: 1 }, { level: 2, extra: 1 }, { level: 2, source: 'kill' }, null, 2]) {
    it(`rejects a bad level payload ${JSON.stringify(bad)}`, async () => {
      const { handlers, service } = setup();
      for (const ch of [CH.accessRequest, CH.accessConfirm]) expect(await handlers.get(ch)!(ev(ACCESS_WIN), bad), ch).toEqual({ ok: false, error: 'invalid_request' });
      expect(service.requestEnable).not.toHaveBeenCalled();
      expect(service.confirmEnable).not.toHaveBeenCalled();
    });
  }

  it('the disable, cancel and state channels take no payload (a page cannot name a source)', async () => {
    const { handlers, service } = setup();
    for (const ch of [CH.accessDisable, CH.accessCancel, CH.accessState]) expect(await handlers.get(ch)!(ev(ACCESS_WIN), { source: 'kill' }), ch).toEqual({ ok: false, error: 'invalid_request' });
    expect(service.disable).not.toHaveBeenCalled();
  });
});
