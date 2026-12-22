// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/app/renderer/App.js';
import type { MagnusBridge } from '../../src/app/shared/chat.js';
import type { MemoryEntry, MemoryPanel } from '../../src/app/shared/memory.js';

// M3: the memory screen. Nothing is stored without a click; every change goes through main; refusals are shown in words.

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const entry = (over: Partial<MemoryEntry> = {}): MemoryEntry => ({ id: 1, created: 1_000, updated: 1_000, text: 'Отвечай коротко', source: 'manual', cloudOk: false, ...over });
const panelOf = (entries: MemoryEntry[]): MemoryPanel => ({ entries, count: entries.length, maxEntries: 100, maxText: 500, chars: entries.reduce((n, e) => n + e.text.length, 0) });

/** Behaves like main in the small: keeps the list, hands back the whole panel. */
function fakeBridge(initial: MemoryEntry[] = []) {
  let entries = [...initial];
  let nextId = 100;
  const refuse = { next: undefined as string | undefined };
  const reply = () => {
    if (refuse.next) {
      const error = refuse.next;
      refuse.next = undefined;
      return { ok: false as const, error };
    }
    return undefined;
  };
  const bridge = {
    apiVersion: 11,
    sendMessage: vi.fn(async () => ({ ok: true, data: { runId: 'r1' } })),
    stop: vi.fn(),
    loadHistory: vi.fn(async () => ({ ok: true, data: { messages: [] } })),
    newDialog: vi.fn(),
    getState: vi.fn(async () => ({ ok: true, data: { phase: 'idle', private: false } })),
    openExternal: vi.fn(),
    showApprovals: vi.fn(),
    getPrivateMode: vi.fn(async () => ({ ok: true, data: { value: false } })),
    setPrivateMode: vi.fn(async () => ({ ok: true, data: {} })),
    getPermissions: vi.fn(async () => ({ ok: true, data: { read: { value: true, locked: false }, write: { value: false, locked: false }, cloud: { value: true, locked: false } } })),
    setPermission: vi.fn(),
    onPermissions: () => () => undefined,
    getLimits: vi.fn(async () => ({ ok: true, data: { ceiling: {}, current: {}, providers: [] } })),
    setLimits: vi.fn(),
    onLimits: () => () => undefined,
    getKillState: vi.fn(async () => ({ ok: true, data: { stopped: false, hotkey: 'registered' } })),
    killSwitch: vi.fn(),
    resumeAfterKill: vi.fn(),
    retryKillHotkey: vi.fn(),
    continueWithoutKillHotkey: vi.fn(),
    onKillState: () => () => undefined,
    getAccess: vi.fn(async () => ({ ok: true, data: { level: 1, folders: [], pending: null, until: null, now: Date.now(), maxFolders: 20 } })),
    showAccess: vi.fn(),
    stopAccess: vi.fn(),
    onAccess: () => () => undefined,
    listLogs: vi.fn(async () => ({ ok: true, data: { files: [] } })),
    getConnections: vi.fn(async () => ({ ok: true, data: { apply: 'none', rows: [] } })),
    onConnections: () => () => undefined,
    onChatEvent: () => () => undefined,
    onState: () => () => undefined,
    getMemory: vi.fn(async () => ({ ok: true, data: panelOf(entries) })),
    addMemory: vi.fn(async (input: { text: string; cloudOk?: boolean }) => {
      const r = reply();
      if (r) return r;
      entries = [entry({ id: nextId++, text: input.text, cloudOk: input.cloudOk === true, updated: 5_000 }), ...entries];
      return { ok: true, data: panelOf(entries) };
    }),
    updateMemory: vi.fn(async (input: { id: number; text?: string; cloudOk?: boolean }) => {
      const r = reply();
      if (r) return r;
      entries = entries.map((e) => (e.id === input.id ? { ...e, ...(input.text !== undefined ? { text: input.text } : {}), ...(input.cloudOk !== undefined ? { cloudOk: input.cloudOk } : {}) } : e));
      return { ok: true, data: panelOf(entries) };
    }),
    deleteMemory: vi.fn(async (id: number) => {
      entries = entries.filter((e) => e.id !== id);
      return { ok: true, data: panelOf(entries) };
    }),
    clearMemory: vi.fn(async () => {
      entries = [];
      return { ok: true, data: panelOf(entries) };
    }),
  };
  return { bridge: bridge as unknown as MagnusBridge & typeof bridge, refuse };
}

async function openMemory(initial?: MemoryEntry[]) {
  const f = fakeBridge(initial);
  render(<App bridge={f.bridge} />);
  await screen.findByRole('button', { name: /^■ Остановить всё$/ });
  fireEvent.click(within(screen.getByRole('navigation', { name: 'Разделы' })).getByRole('button', { name: /^Память/ }));
  await screen.findByTestId('memory-screen');
  await waitFor(() => expect(f.bridge.getMemory).toHaveBeenCalled());
  return f;
}
const newBox = () => screen.getByRole('textbox', { name: 'Новая заметка' }) as HTMLTextAreaElement;
const saveNew = () => within(newBox().closest('section') as HTMLElement).getByRole('button', { name: 'Сохранить заметку' }) as HTMLButtonElement;

describe('the screen', () => {
  it('opens from the menu (it is no longer grey), says how it works, shows the counter and the empty state', async () => {
    await openMemory();
    expect(await screen.findByTestId('memory-empty')).toBeTruthy();
    expect(screen.getByTestId('memory-counter').textContent).toMatch(/Записей: 0 из 100/);
    const text = screen.getByTestId('memory-screen').textContent ?? '';
    expect(text).toMatch(/Агент сюда ничего не пишет/);
    expect(text).toMatch(/Видна облаку/);
    expect(text).toMatch(/Ключи, токены и пароли сохранить нельзя/);
  });

  it('nothing is stored by itself: opening the screen and typing call no write', async () => {
    const f = await openMemory();
    fireEvent.change(newBox(), { target: { value: 'ещё не сохранено' } });
    expect(f.bridge.addMemory).not.toHaveBeenCalled();
    expect(f.bridge.updateMemory).not.toHaveBeenCalled();
  });

  it('shows the notes with where they came from and, per note, the cloud switch (off by default)', async () => {
    await openMemory([entry({ id: 1, text: 'раз' }), entry({ id: 2, text: 'два', source: 'message', cloudOk: true })]);
    expect(await screen.findByText('раз')).toBeTruthy();
    expect(screen.getByTestId('memory-entry-1').textContent).toMatch(/вручную/);
    expect(screen.getByTestId('memory-entry-2').textContent).toMatch(/из сообщения/);
    expect(screen.getByRole('switch', { name: 'Видна облаку: заметка 1' }).getAttribute('aria-checked')).toBe('false');
    expect(screen.getByRole('switch', { name: 'Видна облаку: заметка 2' }).getAttribute('aria-checked')).toBe('true');
  });

  it('a note is text, never markup: a hostile text appears as characters and creates no element', async () => {
    await openMemory([entry({ text: '<img src=x onerror="window.pwned=1"><script>window.pwned=1</script>' })]);
    await screen.findByText(/<img src=x/);
    const root = screen.getByTestId('memory-screen');
    expect(root.querySelector('img, script, [onerror]')).toBeNull();
    expect((window as unknown as { pwned?: number }).pwned).toBeUndefined();
  });

  it('has no links, no outside addresses', async () => {
    await openMemory();
    const root = screen.getByTestId('memory-screen');
    expect(root.querySelector('a, img, iframe, [href], [src]')).toBeNull();
    expect(root.innerHTML).not.toMatch(/https?:/);
  });
});

describe('adding', () => {
  it('"Сохранить" is the only way in: it sends the text with the cloud flag off, then clears the field', async () => {
    const f = await openMemory();
    fireEvent.change(newBox(), { target: { value: 'Код пиши на TypeScript' } });
    expect(saveNew().disabled).toBe(false);
    fireEvent.click(saveNew());
    await waitFor(() => expect(f.bridge.addMemory).toHaveBeenCalledWith({ text: 'Код пиши на TypeScript', cloudOk: false }));
    expect(await screen.findByText('Код пиши на TypeScript')).toBeTruthy();
    await waitFor(() => expect(newBox().value).toBe(''));
    expect(screen.getByTestId('memory-counter').textContent).toMatch(/Записей: 1 из 100/);
  });

  it('the cloud switch of a new note starts off, can be turned on, and goes back off after saving', async () => {
    const f = await openMemory();
    const sw = () => screen.getByRole('switch', { name: 'Видна облаку: новая заметка' });
    expect(sw().getAttribute('aria-checked')).toBe('false');
    fireEvent.click(sw());
    fireEvent.change(newBox(), { target: { value: 'можно облаку' } });
    fireEvent.click(saveNew());
    await waitFor(() => expect(f.bridge.addMemory).toHaveBeenCalledWith({ text: 'можно облаку', cloudOk: true }));
    await waitFor(() => expect(sw().getAttribute('aria-checked')).toBe('false'));
  });

  it('empty or blank text is not sent: the button stays clickable and says what to do', async () => {
    const f = await openMemory();
    fireEvent.change(newBox(), { target: { value: '   ' } });
    expect(saveNew().disabled).toBe(false);
    fireEvent.click(saveNew());
    expect((await screen.findByRole('alert')).textContent).toMatch(/Впишите текст заметки/);
    expect(f.bridge.addMemory).not.toHaveBeenCalled();
    fireEvent.change(newBox(), { target: { value: 'теперь есть текст' } });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('the field takes at most 500 characters and shows how many are used', async () => {
    await openMemory();
    expect(newBox().maxLength).toBe(500);
    fireEvent.change(newBox(), { target: { value: 'абв' } });
    expect(screen.getByText(/3 из 500 знаков/)).toBeTruthy();
  });

  it('a refusal (a key-like text, the stopped app, a full memory) is shown in words and the text stays for the owner to fix', async () => {
    const f = await openMemory();
    f.refuse.next = 'Похоже на ключ, токен или пароль. Такое в память не сохраняется';
    fireEvent.change(newBox(), { target: { value: 'password: hunter2hunter2' } });
    fireEvent.click(saveNew());
    expect((await screen.findByRole('alert')).textContent).toMatch(/ключ, токен или пароль/);
    expect(newBox().value).toBe('password: hunter2hunter2');
    expect(screen.queryByTestId('memory-entry-100')).toBeNull();
    f.refuse.next = 'Приложение остановлено кнопкой аварийной остановки. Нажмите «Продолжить», чтобы работать дальше.';
    fireEvent.click(saveNew());
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/остановлено/));
  });
});

describe('changing and deleting', () => {
  it('edit: the text goes through main; cancel changes nothing', async () => {
    const f = await openMemory([entry({ id: 7, text: 'старый текст' })]);
    fireEvent.click(await screen.findByRole('button', { name: 'Изменить заметку' }));
    const box = screen.getByRole('textbox', { name: 'Текст заметки' }) as HTMLTextAreaElement;
    expect(box.value).toBe('старый текст');
    fireEvent.change(box, { target: { value: 'другой текст' } });
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));
    expect(f.bridge.updateMemory).not.toHaveBeenCalled();
    expect(screen.getByText('старый текст')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Изменить заметку' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Текст заметки' }), { target: { value: 'новый текст' } });
    fireEvent.click(within(screen.getByTestId('memory-entry-7')).getByRole('button', { name: 'Сохранить заметку' }));
    await waitFor(() => expect(f.bridge.updateMemory).toHaveBeenCalledWith({ id: 7, text: 'новый текст' }));
    expect(await screen.findByText('новый текст')).toBeTruthy();
  });

  it('the cloud switch of a note changes only that flag', async () => {
    const f = await openMemory([entry({ id: 3 })]);
    fireEvent.click(await screen.findByRole('switch', { name: 'Видна облаку: заметка 3' }));
    await waitFor(() => expect(f.bridge.updateMemory).toHaveBeenCalledWith({ id: 3, cloudOk: true }));
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Видна облаку: заметка 3' }).getAttribute('aria-checked')).toBe('true'));
  });

  it('deleting a note asks in a dialog that names the note; "Отмена" backs out', async () => {
    const f = await openMemory([entry({ id: 4, text: 'удаляемая' })]);
    fireEvent.click(await screen.findByRole('button', { name: 'Удалить заметку' }));
    expect(f.bridge.deleteMemory).not.toHaveBeenCalled();
    expect(within(screen.getByRole('dialog')).getByText(/«удаляемая»/)).toBeTruthy();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Отмена' }));
    expect(screen.getByText('удаляемая')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Удалить заметку' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Удалить заметку' }));
    await waitFor(() => expect(f.bridge.deleteMemory).toHaveBeenCalledWith(4));
    await waitFor(() => expect(screen.queryByText('удаляемая')).toBeNull());
  });

  it('"Удалить всю память" asks twice, then clears once; "Отмена" backs out', async () => {
    const f = await openMemory([entry({ id: 1, text: 'раз' }), entry({ id: 2, text: 'два' })]);
    fireEvent.click(await screen.findByRole('button', { name: 'Удалить всю память' }));
    expect(f.bridge.clearMemory).not.toHaveBeenCalled();
    expect(screen.getByText(/Удалить всю память \(2\)\?/)).toBeTruthy();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Отмена' }));
    expect(f.bridge.clearMemory).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Удалить всю память' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Удалить всю память' }));
    await waitFor(() => expect(f.bridge.clearMemory).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('memory-empty')).toBeTruthy());
  });
});
