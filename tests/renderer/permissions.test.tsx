// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/app/renderer/App.js';
import type { PermissionsState } from '../../src/security/permission-settings.js';
import type { MagnusBridge } from '../../src/app/shared/chat.js';

afterEach(cleanup);

const STATE: PermissionsState = { read: { value: true, locked: false }, write: { value: false, locked: false }, cloud: { value: true, locked: false } };

function fakeBridge(initial: PermissionsState = STATE, setResult: { ok: boolean; error?: string } = { ok: true }) {
  let listener: (s: PermissionsState) => void = () => undefined;
  const bridge = {
    apiVersion: 5,
    sendMessage: vi.fn(),
    stop: vi.fn(async () => ({ ok: true, data: {} })),
    loadHistory: vi.fn(async () => ({ ok: true, data: { messages: [] } })),
    getState: vi.fn(async () => ({ ok: true, data: { phase: 'idle', private: false } })),
    openExternal: vi.fn(),
    showApprovals: vi.fn(),
    getPrivateMode: vi.fn(async () => ({ ok: true, data: { value: false } })),
    setPrivateMode: vi.fn(async () => ({ ok: true, data: {} })),
    getPermissions: vi.fn(async () => ({ ok: true, data: initial })),
    setPermission: vi.fn(async () => (setResult.ok ? { ok: true, data: {} } : { ok: false, error: setResult.error })),
    getLimits: vi.fn(async () => ({ ok: true, data: { ceiling: {}, current: {}, providers: [] } }) as never),
    setLimits: vi.fn(async () => ({ ok: true, data: {} }) as const),
    onLimits: () => () => undefined,
    getKillState: vi.fn(async () => ({ ok: true, data: { stopped: false, hotkey: 'registered' } }) as const),
    killSwitch: vi.fn(async () => ({ ok: true, data: {} }) as const),
    resumeAfterKill: vi.fn(async () => ({ ok: true, data: {} }) as const),
    retryKillHotkey: vi.fn(async () => ({ ok: true, data: {} }) as const),
    continueWithoutKillHotkey: vi.fn(async () => ({ ok: true, data: {} }) as const),
    onKillState: () => () => undefined,
    onPermissions: (l: (s: PermissionsState) => void) => {
      listener = l;
      return () => undefined;
    },
    onChatEvent: () => () => undefined,
    onState: () => () => undefined,
  };
  return { bridge: bridge as unknown as MagnusBridge & typeof bridge, push: (s: PermissionsState) => listener(s) };
}
const sw = (name: RegExp) => screen.findByRole('switch', { name });

describe('permission switches', () => {
  it('shows Read on, Write off, Cloud on', async () => {
    const f = fakeBridge();
    render(<App bridge={f.bridge} />);
    expect((await sw(/чтение/i)).getAttribute('aria-checked')).toBe('true');
    expect((await sw(/запись/i)).getAttribute('aria-checked')).toBe('false');
    expect((await sw(/облако/i)).getAttribute('aria-checked')).toBe('true');
  });

  it('a click asks main to flip exactly that switch; the screen changes only when main confirms', async () => {
    const f = fakeBridge();
    render(<App bridge={f.bridge} />);
    fireEvent.click(await sw(/запись/i));
    await waitFor(() => expect(f.bridge.setPermission).toHaveBeenCalledWith({ key: 'write', value: true }));
    expect((await sw(/запись/i)).getAttribute('aria-checked')).toBe('false');
    f.push({ ...STATE, write: { value: true, locked: false } });
    await waitFor(async () => expect((await sw(/запись/i)).getAttribute('aria-checked')).toBe('true'));
  });

  it('a locked switch is disabled, off, shows a lock and the reason, and a click does nothing', async () => {
    const f = fakeBridge({ ...STATE, write: { value: false, locked: true, reason: 'Запрещено переменной окружения MAGNUS_ALLOW_WRITE' } });
    render(<App bridge={f.bridge} />);
    const write = await sw(/запись/i);
    expect((write as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/MAGNUS_ALLOW_WRITE/)).toBeTruthy();
    expect(write.classList.contains('chip--locked')).toBe(true); // a lock icon instead of the switch dot
    expect(write.querySelector('svg')).not.toBeNull();
    fireEvent.click(write);
    expect(f.bridge.setPermission).not.toHaveBeenCalled();
  });

  it('a refused change shows the reason', async () => {
    const f = fakeBridge(STATE, { ok: false, error: 'Запрещено переменной окружения MAGNUS_CLOUD' });
    render(<App bridge={f.bridge} />);
    fireEvent.click(await sw(/облако/i));
    expect(await screen.findByText(/MAGNUS_CLOUD/)).toBeTruthy();
  });

  it('until the state is loaded, the switches cannot be used', async () => {
    const f = fakeBridge();
    f.bridge.getPermissions.mockImplementation(() => new Promise(() => undefined) as never);
    render(<App bridge={f.bridge} />);
    const write = await sw(/запись/i);
    expect((write as HTMLButtonElement).disabled).toBe(true);
  });
});
