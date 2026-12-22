// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/app/renderer/App.js';
import type { AppState, KillState, MagnusBridge } from '../../src/app/shared/chat.js';

afterEach(cleanup);

const OK_STATE: KillState = { stopped: false, hotkey: 'registered' };

function fakeBridge(initial: KillState = OK_STATE, appState: AppState = { phase: 'idle', private: false }, killResult: { ok: boolean; error?: string } = { ok: true }) {
  let killListener: (s: KillState) => void = () => undefined;
  let stateListener: (s: AppState) => void = () => undefined;
  const res = () => (killResult.ok ? { ok: true, data: {} } : { ok: false, error: killResult.error });
  const bridge = {
    apiVersion: 6,
    sendMessage: vi.fn(),
    stop: vi.fn(),
    loadHistory: vi.fn(async () => ({ ok: true, data: { messages: [] } })),
    getState: vi.fn(async () => ({ ok: true, data: appState })),
    openExternal: vi.fn(),
    showApprovals: vi.fn(),
    getPrivateMode: vi.fn(async () => ({ ok: true, data: { value: false } })),
    setPrivateMode: vi.fn(),
    getPermissions: vi.fn(async () => ({ ok: true, data: { read: { value: true, locked: false }, write: { value: false, locked: false }, cloud: { value: true, locked: false } } })),
    setPermission: vi.fn(),
    onPermissions: () => () => undefined,
    getLimits: vi.fn(async () => ({ ok: true, data: { ceiling: {}, current: {}, providers: [] } })),
    setLimits: vi.fn(),
    onLimits: () => () => undefined,
    getKillState: vi.fn(async () => ({ ok: true, data: initial })),
    killSwitch: vi.fn(async () => res()),
    resumeAfterKill: vi.fn(async () => res()),
    retryKillHotkey: vi.fn(async () => res()),
    continueWithoutKillHotkey: vi.fn(async () => res()),
    onKillState: (l: (s: KillState) => void) => {
      killListener = l;
      return () => undefined;
    },
    onChatEvent: () => () => undefined,
    onState: (l: (s: AppState) => void) => {
      stateListener = l;
      return () => undefined;
    },
  };
  return { bridge: bridge as unknown as MagnusBridge & typeof bridge, pushKill: (s: KillState) => act(() => killListener(s)), pushState: (s: AppState) => act(() => stateListener(s)) };
}
const stopAll = () => screen.findByRole('button', { name: /остановить всё/i });

describe('the Stop-all button', () => {
  it('is always there (also while stopped and while idle) and kills on one click', async () => {
    const f = fakeBridge();
    render(<App bridge={f.bridge} />);
    fireEvent.click(await stopAll());
    await waitFor(() => expect(f.bridge.killSwitch).toHaveBeenCalledTimes(1));
  });

  it('stays available while the app is stopped (a repeated kill is harmless)', async () => {
    const f = fakeBridge({ stopped: true, hotkey: 'registered' });
    render(<App bridge={f.bridge} />);
    fireEvent.click(await stopAll());
    await waitFor(() => expect(f.bridge.killSwitch).toHaveBeenCalledTimes(1));
  });

  it('shows the hotkey in its tooltip', async () => {
    render(<App bridge={fakeBridge().bridge} />);
    expect((await stopAll()).getAttribute('title')).toMatch(/Ctrl\+Alt\+Shift\+K/);
  });

  it('a failure to kill is shown loudly', async () => {
    const f = fakeBridge(OK_STATE, undefined, { ok: false, error: 'internal_error' });
    render(<App bridge={f.bridge} />);
    fireEvent.click(await stopAll());
    expect(await screen.findByRole('alert')).toBeTruthy();
  });
});

describe('the stopped state', () => {
  it('shows a clear banner and "Продолжить"; the banner appears when main says so (also by the hotkey, with no click)', async () => {
    const f = fakeBridge();
    render(<App bridge={f.bridge} />);
    await stopAll();
    expect(screen.queryByRole('button', { name: /продолжить$/i })).toBeNull();
    await f.pushKill({ stopped: true, hotkey: 'registered', source: 'hotkey' });
    expect(await screen.findByText(/приложение остановлено/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: /^продолжить$/i })).toBeTruthy();
  });

  it('says that Write is off after the stop and that the interrupted task will not continue', async () => {
    const f = fakeBridge({ stopped: true, hotkey: 'registered', source: 'button' });
    render(<App bridge={f.bridge} />);
    const banner = await screen.findByTestId('stopped-banner');
    expect(banner.textContent).toMatch(/запись выключена/i);
    expect(banner.textContent).toMatch(/не продолжится|не возобновится/i);
  });

  it('Continue asks main to resume', async () => {
    const f = fakeBridge({ stopped: true, hotkey: 'registered' });
    render(<App bridge={f.bridge} />);
    fireEvent.click(await screen.findByRole('button', { name: /^продолжить$/i }));
    await waitFor(() => expect(f.bridge.resumeAfterKill).toHaveBeenCalledTimes(1));
  });

  it('after main reports "not stopped" the banner disappears', async () => {
    const f = fakeBridge({ stopped: true, hotkey: 'registered' });
    render(<App bridge={f.bridge} />);
    await screen.findByTestId('stopped-banner');
    await f.pushKill(OK_STATE);
    await waitFor(() => expect(screen.queryByTestId('stopped-banner')).toBeNull());
  });

  it('while stopped the message field cannot send', async () => {
    const f = fakeBridge({ stopped: true, hotkey: 'registered' }, { phase: 'stopped', private: false });
    render(<App bridge={f.bridge} />);
    await screen.findByTestId('stopped-banner');
    expect((screen.getByRole('button', { name: /отправить/i }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('the hotkey is not registered', () => {
  const BAD: KillState = { stopped: false, hotkey: 'unavailable' };
  it('a visible warning names the key, says Write is blocked, and offers Retry and "Continue without the key"', async () => {
    render(<App bridge={fakeBridge(BAD).bridge} />);
    const banner = await screen.findByTestId('hotkey-banner');
    expect(banner.textContent).toMatch(/Ctrl\+Alt\+Shift\+K/);
    expect(banner.textContent).toMatch(/запись.*(заблокирована|не включится|выключена)/i);
    expect(screen.getByRole('button', { name: /повторить/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /без клавиши/i })).toBeTruthy();
  });

  it('Retry and the explicit confirmation call main', async () => {
    const f = fakeBridge(BAD);
    render(<App bridge={f.bridge} />);
    fireEvent.click(await screen.findByRole('button', { name: /повторить/i }));
    fireEvent.click(screen.getByRole('button', { name: /без клавиши/i }));
    await waitFor(() => expect(f.bridge.retryKillHotkey).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(f.bridge.continueWithoutKillHotkey).toHaveBeenCalledTimes(1));
  });

  it('no warning when the key is registered or the owner waived it', async () => {
    for (const hotkey of ['registered', 'waived'] as const) {
      cleanup();
      const f = fakeBridge({ stopped: false, hotkey });
      render(<App bridge={f.bridge} />);
      await stopAll();
      expect(screen.queryByTestId('hotkey-banner')).toBeNull();
    }
  });

  it('the warning goes away when main reports the key as registered', async () => {
    const f = fakeBridge(BAD);
    render(<App bridge={f.bridge} />);
    await screen.findByTestId('hotkey-banner');
    await f.pushKill(OK_STATE);
    await waitFor(() => expect(screen.queryByTestId('hotkey-banner')).toBeNull());
  });
});
