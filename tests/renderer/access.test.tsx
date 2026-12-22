// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccessApp } from '../../src/app/renderer/access/AccessApp.js';
import type { AccessBridge, AccessState } from '../../src/app/shared/access.js';

const T0 = 1_000_000;

const state = (over: Partial<AccessState> = {}): AccessState => ({ level: 1, folders: [], pending: null, until: null, now: T0, maxFolders: 20, durationMinutes: 60, unlimited: false, systemWrite: false, ...over });
const pendingAt = (t: number, level: 2 | 3 = 2) => ({ level, armedAt: t + 1500, expiresAt: t + 60_000 });

function fakeBridge(initial: AccessState, marked: string[] = []) {
  let listener: (s: AccessState) => void = () => undefined;
  const ok = <T,>(data: T) => ({ ok: true, data }) as const;
  const bridge = {
    getState: vi.fn(async () => ok(initial)),
    pickFolder: vi.fn(async () => ok({ ok: true, added: 'C:\\Work' }) as { ok: true; data: any }),
    removeFolder: vi.fn(async (_i: { path: string }) => ok(initial)),
    requestEnable: vi.fn(async (_i: { level: 2 | 3 }) => ok(initial)),
    confirmEnable: vi.fn(async (_i: { level: 2 | 3; code?: string }) => ok({ ok: true }) as { ok: true; data: any }),
    getChallenge: vi.fn(async () => ok(null)),
    cancelEnable: vi.fn(async () => ok(initial)),
    disable: vi.fn(async () => ok(initial)),
    listMarked: vi.fn(async () => ok(marked)),
    clearMark: vi.fn(async (i: { path: string }) => ok(marked.filter((m) => m !== i.path))),
    onUpdate: (l: (s: AccessState) => void) => {
      listener = l;
      return () => undefined;
    },
  };
  return { bridge: bridge as unknown as AccessBridge & typeof bridge, push: (s: AccessState) => act(() => listener(s)) };
}

async function renderIt(initial: AccessState, marked: string[] = []) {
  const f = fakeBridge(initial, marked);
  render(<AccessApp bridge={f.bridge} />);
  await screen.findByTestId('level');
  return f;
}

async function advance(ms: number) {
  vi.setSystemTime(Date.now() + ms);
  await act(async () => {
    await new Promise((r) => setTimeout(r, 320));
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const btn = (name: RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;

describe('AccessApp', () => {
  it('level 1: shows the level and what is closed; the "tools are not connected" warning is gone', async () => {
    await renderIt(state());
    expect(screen.getByTestId('level').textContent).toContain('уровень 1');
    expect(screen.getByText(/запись только в sandbox/i)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/ещё не используют|реального доступа сейчас нет/i);
    expect(screen.getByText(/только в запуске на локальной модели/i)).toBeTruthy();
  });

  it('lists the chosen folders as text and removes one on the button', async () => {
    const f = await renderIt(state({ folders: ['C:\\Work', 'D:\\Notes'] }));
    expect(screen.getByText('C:\\Work')).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: /убрать/i })[0]!);
    await waitFor(() => expect(f.bridge.removeFolder).toHaveBeenCalledWith({ path: 'C:\\Work' }));
  });

  it('a folder path in the list is shown as text, never as markup', async () => {
    await renderIt(state({ folders: ['C:\\<img src=x onerror=alert(1)>'] }));
    expect(document.querySelector('img')).toBeNull();
    expect(screen.getByText('C:\\<img src=x onerror=alert(1)>')).toBeTruthy();
  });

  it('"Добавить папку" opens the dialog in main (no path from the page) and shows a refusal message', async () => {
    const f = await renderIt(state());
    f.bridge.pickFolder.mockResolvedValueOnce({ ok: true, data: { ok: false, reason: 'rejected', message: 'Корень диска выбирать нельзя' } });
    fireEvent.click(btn(/добавить папку/i));
    expect((await screen.findByRole('alert')).textContent).toContain('Корень диска');
    expect(f.bridge.pickFolder).toHaveBeenCalledWith();
  });

  it('a closed dialog shows nothing', async () => {
    const f = await renderIt(state());
    f.bridge.pickFolder.mockResolvedValueOnce({ ok: true, data: { ok: false, reason: 'cancelled' } });
    fireEvent.click(btn(/добавить папку/i));
    await waitFor(() => expect(f.bridge.pickFolder).toHaveBeenCalled());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('"Включить уровень 2…" is closed until a folder is chosen', async () => {
    await renderIt(state());
    expect(btn(/включить уровень 2…/i).disabled).toBe(true);
  });

  it('with a folder it only REQUESTS (nothing is confirmed by that click)', async () => {
    const f = await renderIt(state({ folders: ['C:\\Work'] }));
    fireEvent.click(btn(/включить уровень 2…/i));
    await waitFor(() => expect(f.bridge.requestEnable).toHaveBeenCalledWith({ level: 2 }));
    expect(f.bridge.confirmEnable).not.toHaveBeenCalled();
  });

  describe('the confirmation', () => {
    const waiting = () => state({ folders: ['C:\\Work'], pending: pendingAt(T0) });

    it('shows what opens and for how long, the folders, and a countdown by the main clock', async () => {
      await renderIt(waiting());
      expect(screen.getByText(/что откроется и на какой срок/i)).toBeTruthy();
      expect(screen.getByText(/после перезапуска всегда уровень 1/i)).toBeTruthy();
      expect(screen.getAllByText('C:\\Work').length).toBeGreaterThanOrEqual(2); // in the list and in the confirmation
      expect(screen.getByTestId('countdown').textContent).toContain('01:00');
    });

    it('the safe answer (Cancel) has the focus', async () => {
      await renderIt(waiting());
      await waitFor(() => expect(document.activeElement).toBe(btn(/^отмена$/i)));
    });

    it('the confirm button is closed for the first 1.5 s and then opens', async () => {
      await renderIt(waiting());
      const confirm = () => screen.getByRole('button', { name: /включить уровень 2/i }) as HTMLButtonElement;
      expect(confirm().disabled).toBe(true);
      expect(confirm().textContent).toMatch(/ждите/);
      await advance(1600);
      expect(confirm().disabled).toBe(false);
      expect(confirm().textContent).not.toMatch(/ждите/);
    });

    it('the countdown and the 1.5 s timer follow the main clock, not the page clock', async () => {
      vi.setSystemTime(T0 + 10 * 60_000); // the page clock is ten minutes ahead of main
      const f = fakeBridge(waiting());
      render(<AccessApp bridge={f.bridge} />);
      await screen.findByTestId('level');
      await act(async () => {
        await new Promise((r) => setTimeout(r, 320)); // let the page timer tick (250 ms) at least once
      });
      expect(screen.getByTestId('countdown').textContent).toContain('01:00');
      expect((screen.getByRole('button', { name: /включить уровень 2/i }) as HTMLButtonElement).disabled).toBe(true);
    });

    it('a real mouse click confirms', async () => {
      const f = await renderIt(waiting());
      await advance(1600);
      fireEvent.click(btn(/^включить уровень 2$/i), { detail: 1 });
      await waitFor(() => expect(f.bridge.confirmEnable).toHaveBeenCalledWith({ level: 2 }));
    });

    it('a keyboard activation (click with detail 0: Enter or Space) never confirms', async () => {
      const f = await renderIt(waiting());
      await advance(1600);
      fireEvent.click(btn(/^включить уровень 2$/i), { detail: 0 });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20));
      });
      expect(f.bridge.confirmEnable).not.toHaveBeenCalled();
    });

    it('Enter is blocked everywhere except on Cancel', async () => {
      await renderIt(waiting());
      await advance(1600);
      const ev = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
      btn(/^включить уровень 2$/i).dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(true);
      const onCancel = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
      btn(/^отмена$/i).dispatchEvent(onCancel);
      expect(onCancel.defaultPrevented).toBe(false);
    });

    it('the refusal of main ("too early") is shown, the page clock is not trusted', async () => {
      const f = await renderIt(waiting());
      f.bridge.confirmEnable.mockResolvedValueOnce({ ok: true, data: { ok: false, reason: 'too_early' } });
      await advance(1600);
      fireEvent.click(btn(/^включить уровень 2$/i), { detail: 1 });
      expect((await screen.findByRole('alert')).textContent).toMatch(/слишком рано/i);
    });

    it('Cancel cancels the request', async () => {
      const f = await renderIt(waiting());
      fireEvent.click(btn(/^отмена$/i));
      await waitFor(() => expect(f.bridge.cancelEnable).toHaveBeenCalled());
      expect(f.bridge.confirmEnable).not.toHaveBeenCalled();
    });

    it('an update from main replaces the screen (request gone -> no confirmation block)', async () => {
      const f = await renderIt(waiting());
      await f.push(state({ folders: ['C:\\Work'] }));
      expect(screen.queryByText(/что откроется/i)).toBeNull();
    });
  });

  it('level 2: shows it and offers to switch off; the switch-off button calls disable', async () => {
    const f = await renderIt(state({ level: 2, folders: ['C:\\Work'] }));
    expect(screen.getByTestId('level').textContent).toContain('уровень 2');
    expect(screen.getByText(/уровень вернётся на 1/i)).toBeTruthy();
    fireEvent.click(btn(/выключить/i));
    await waitFor(() => expect(f.bridge.disable).toHaveBeenCalled());
  });

  it('shows a short note when a call fails (no internals)', async () => {
    const f = await renderIt(state({ folders: ['C:\\Work'] }));
    f.bridge.requestEnable.mockResolvedValueOnce({ ok: false, error: 'internal_error' } as never);
    fireEvent.click(btn(/включить уровень 2…/i));
    expect((await screen.findByRole('alert')).textContent).toBeTruthy();
  });
});

describe('AccessApp: level 3', () => {
  const HOUR = 3_600_000;
  const waiting3 = () => state({ pending: pendingAt(T0, 3) });

  it('level 3 can be requested with NO folder chosen; the click only requests', async () => {
    const f = await renderIt(state());
    expect(btn(/включить уровень 3…/i).disabled).toBe(false);
    fireEvent.click(btn(/включить уровень 3…/i));
    await waitFor(() => expect(f.bridge.requestEnable).toHaveBeenCalledWith({ level: 3 }));
    expect(f.bridge.confirmEnable).not.toHaveBeenCalled();
  });

  it('the confirmation says what opens and for how long: the whole disk except the forbidden list, writes only through approvals, one hour', async () => {
    await renderIt(waiting3());
    const text = document.body.textContent ?? '';
    expect(screen.getByText(/что откроется и на какой срок/i)).toBeTruthy();
    expect(text).toMatch(/ко всем дискам и папкам компьютера/i);
    expect(text).toMatch(/запретн/i);
    expect(text).toMatch(/окн\S* одобрения/i);
    expect(text).toMatch(/тумблер/i);
    expect(text).toMatch(/60 мин/);
    expect(text).toMatch(/локальной модели/i);
    expect(text).toMatch(/не продлевается/i);
    expect(screen.getByTestId('countdown').textContent).toContain('01:00');
  });

  it('Cancel has the focus; the confirm button is closed for 1.5 s by the main clock', async () => {
    await renderIt(waiting3());
    await waitFor(() => expect(document.activeElement).toBe(btn(/^отмена$/i)));
    const confirm = () => screen.getByRole('button', { name: /включить на свой риск/i }) as HTMLButtonElement;
    expect(confirm().disabled).toBe(true);
    expect(confirm().textContent).toMatch(/ждите/);
    await advance(1600);
    expect(confirm().disabled).toBe(false);
  });

  it('a real mouse click confirms level 3 (and not level 2)', async () => {
    const f = await renderIt(waiting3());
    await advance(1600);
    fireEvent.click(btn(/^включить на свой риск$/i), { detail: 1 });
    await waitFor(() => expect(f.bridge.confirmEnable).toHaveBeenCalledWith({ level: 3 }));
    expect(f.bridge.confirmEnable).not.toHaveBeenCalledWith({ level: 2 });
  });

  it('Enter and Space (a click with detail 0) never confirm level 3; Enter is blocked outside Cancel', async () => {
    const f = await renderIt(waiting3());
    await advance(1600);
    fireEvent.click(btn(/^включить на свой риск$/i), { detail: 0 });
    const ev = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    btn(/^включить на свой риск$/i).dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(f.bridge.confirmEnable).not.toHaveBeenCalled();
  });

  it('Cancel cancels the request', async () => {
    const f = await renderIt(waiting3());
    fireEvent.click(btn(/^отмена$/i));
    await waitFor(() => expect(f.bridge.cancelEnable).toHaveBeenCalled());
    expect(f.bridge.confirmEnable).not.toHaveBeenCalled();
  });

  it('a refusal of main (stopped app) is shown', async () => {
    const f = await renderIt(waiting3());
    f.bridge.confirmEnable.mockResolvedValueOnce({ ok: true, data: { ok: false, reason: 'stopped' } });
    await advance(1600);
    fireEvent.click(btn(/^включить на свой риск$/i), { detail: 1 });
    expect((await screen.findByRole('alert')).textContent).toMatch(/остановлено/i);
  });

  it('level 3 on: shows the level and the time left by the main clock; extending is a NEW request, not a button that extends', async () => {
    const f = await renderIt(state({ level: 3, until: T0 + HOUR - 61_000 }));
    expect(screen.getByTestId('level').textContent).toContain('уровень 3');
    expect(screen.getByTestId('level-left').textContent).toContain('58:59');
    fireEvent.click(btn(/продлить/i));
    await waitFor(() => expect(f.bridge.requestEnable).toHaveBeenCalledWith({ level: 3 }));
    expect(f.bridge.confirmEnable).not.toHaveBeenCalled();
  });

  it('level 3 on: the switch-off button calls disable', async () => {
    const f = await renderIt(state({ level: 3, until: T0 + HOUR }));
    fireEvent.click(btn(/выключить/i));
    await waitFor(() => expect(f.bridge.disable).toHaveBeenCalled());
  });
});

describe('AccessApp: files only for the private mode (audit M5)', () => {
  it('lists the marked files as text and says so when there are none', async () => {
    await renderIt(state());
    expect(screen.getByText('Помеченных файлов нет.')).toBeTruthy();
    cleanup();
    await renderIt(state(), ['c:\magnus\sandbox\<b>x</b>.txt']);
    expect(await screen.findByText('c:\magnus\sandbox\<b>x</b>.txt')).toBeTruthy();
  });

  it('"Снять метку" needs a real mouse click; the keyboard (detail 0) does nothing', async () => {
    const f = await renderIt(state(), ['c:\a.txt']);
    const b = await screen.findByRole('button', { name: 'Снять метку' });
    fireEvent.click(b, { detail: 0 });
    expect(f.bridge.clearMark).not.toHaveBeenCalled();
    fireEvent.click(b, { detail: 1 });
    await waitFor(() => expect(f.bridge.clearMark).toHaveBeenCalledWith({ path: 'c:\a.txt' }));
    await waitFor(() => expect(screen.getByText('Помеченных файлов нет.')).toBeTruthy());
  });
});
