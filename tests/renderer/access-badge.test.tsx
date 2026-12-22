// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/app/renderer/App.js';
import type { AccessState } from '../../src/app/shared/access.js';
import type { MagnusBridge } from '../../src/app/shared/chat.js';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const access = (level: 1 | 2 | 3, until: number | null = null, now = 1): AccessState => ({ level, folders: ['C:\\Work'], pending: null, until, now, maxFolders: 20, durationMinutes: 60, unlimited: false, systemWrite: false });

function fakeBridge(withAccess: boolean, initial: AccessState = access(1)) {
  let accessListener: (s: AccessState) => void = () => undefined;
  const bridge: Record<string, unknown> = {
    apiVersion: 9,
    sendMessage: vi.fn(),
    stop: vi.fn(),
    loadHistory: vi.fn(async () => ({ ok: true, data: { messages: [] } })),
    getState: vi.fn(async () => ({ ok: true, data: { phase: 'idle', private: false } })),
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
    getKillState: vi.fn(async () => ({ ok: true, data: { stopped: false, hotkey: 'registered' } })),
    killSwitch: vi.fn(),
    resumeAfterKill: vi.fn(),
    retryKillHotkey: vi.fn(),
    continueWithoutKillHotkey: vi.fn(),
    onKillState: () => () => undefined,
    onChatEvent: () => () => undefined,
    onState: () => () => undefined,
  };
  if (withAccess) {
    bridge['getAccess'] = vi.fn(async () => ({ ok: true, data: initial }));
    bridge['showAccess'] = vi.fn(async () => ({ ok: true, data: {} }));
    bridge['stopAccess'] = vi.fn(async () => ({ ok: true, data: access(1) }));
    bridge['onAccess'] = (l: (s: AccessState) => void) => {
      accessListener = l;
      return () => undefined;
    };
  }
  return { bridge: bridge as unknown as MagnusBridge & { showAccess: ReturnType<typeof vi.fn>; stopAccess: ReturnType<typeof vi.fn> }, push: (s: AccessState) => act(() => accessListener(s)) };
}

describe('the access badge in the header', () => {
  it('shows the level and opens the access window on click (the only thing it can do)', async () => {
    const f = fakeBridge(true);
    render(<App bridge={f.bridge} />);
    const badge = await screen.findByTestId('access-badge');
    expect(badge.textContent).toContain('уровень 1');
    fireEvent.click(badge);
    await waitFor(() => expect(f.bridge.showAccess).toHaveBeenCalledTimes(1));
  });

  it('follows the level when main changes it (also back to 1 after the kill switch)', async () => {
    const f = fakeBridge(true, access(2));
    render(<App bridge={f.bridge} />);
    expect((await screen.findByTestId('access-badge')).textContent).toContain('уровень 2');
    await f.push(access(1));
    expect(screen.getByTestId('access-badge').textContent).toContain('уровень 1');
  });

  it('a bridge without access functions shows no badge and does not break the chat', async () => {
    render(<App bridge={fakeBridge(false).bridge} />);
    await screen.findByRole('button', { name: /остановить всё/i });
    expect(screen.queryByTestId('access-badge')).toBeNull();
  });
});

describe('level 3 in the header: countdown and the Stop button', () => {
  const T = 5_000_000;
  const HOUR = 3_600_000;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(T);
  });
  const settle = () =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

  it('shows the time left, counted from the end main sent, and ticks every second', async () => {
    const f = fakeBridge(true, access(3, T + HOUR - 5_000, T));
    render(<App bridge={f.bridge} />);
    await settle();
    expect(screen.getByTestId('access-badge').textContent).toMatch(/уровень 3/);
    expect(screen.getByTestId('access-left').textContent).toContain('59:55');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(screen.getByTestId('access-left').textContent).toContain('59:53');
  });

  it('the page clock being wrong does not change the countdown: the offset to the main clock counts', async () => {
    const f = fakeBridge(true, access(3, 10_000 + HOUR, 10_000)); // main clock far from the page clock
    render(<App bridge={f.bridge} />);
    await settle();
    expect(screen.getByTestId('access-left').textContent).toContain('60:00');
  });

  it('there is a Stop button at levels 2 and 3 and none at level 1', async () => {
    const f = fakeBridge(true, access(1));
    render(<App bridge={f.bridge} />);
    await settle();
    expect(screen.queryByTestId('access-stop')).toBeNull();
    await f.push(access(3, T + HOUR, T));
    expect(screen.getByTestId('access-stop')).toBeTruthy();
    await f.push(access(2));
    expect(screen.getByTestId('access-stop')).toBeTruthy();
    expect(screen.queryByTestId('access-left')).toBeNull();
  });

  it('the Stop button asks main to go back to level 1 and does nothing else', async () => {
    const f = fakeBridge(true, access(3, T + HOUR, T));
    render(<App bridge={f.bridge} />);
    await settle();
    fireEvent.click(screen.getByTestId('access-stop'));
    await settle();
    expect(f.bridge.stopAccess).toHaveBeenCalledTimes(1);
    expect(f.bridge.stopAccess).toHaveBeenCalledWith();
    expect(f.bridge.showAccess).not.toHaveBeenCalled();
  });

  it('when main says the level is back to 1 (timer, kill) the countdown and the button disappear', async () => {
    const f = fakeBridge(true, access(3, T + HOUR, T));
    render(<App bridge={f.bridge} />);
    await settle();
    await f.push(access(1));
    expect(screen.queryByTestId('access-left')).toBeNull();
    expect(screen.queryByTestId('access-stop')).toBeNull();
  });
});
