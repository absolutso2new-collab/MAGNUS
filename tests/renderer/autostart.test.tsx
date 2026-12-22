// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AutostartCard } from '../../src/app/renderer/components/AutostartCard.js';
import { BridgeContext } from '../../src/app/renderer/bridge-context.js';
import type { MagnusBridge } from '../../src/app/shared/chat.js';

// The switch "Запускать вместе с Windows" in the Settings: off by default, only in the installed app.

afterEach(cleanup);

function renderCard(state: { available: boolean; enabled: boolean }, setResult?: unknown) {
  const bridge = {
    getAutostart: vi.fn(async () => ({ ok: true, data: state })),
    setAutostart: vi.fn(async (input: { value: boolean }) => setResult ?? { ok: true, data: { available: true, enabled: input.value } }),
  };
  render(
    <BridgeContext.Provider value={bridge as unknown as MagnusBridge}>
      <AutostartCard />
    </BridgeContext.Provider>,
  );
  return bridge;
}

describe('AutostartCard', () => {
  it('shows a switch that is off by default', async () => {
    renderCard({ available: true, enabled: false });
    const sw = await screen.findByRole('switch', { name: /запускать вместе с windows/i });
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect((sw as HTMLButtonElement).disabled).toBe(false);
  });

  it('turns on through main and shows what main answered', async () => {
    const bridge = renderCard({ available: true, enabled: false });
    const sw = await screen.findByRole('switch', { name: /запускать вместе с windows/i });
    fireEvent.click(sw);
    await waitFor(() => expect(bridge.setAutostart).toHaveBeenCalledWith({ value: true }));
    await waitFor(() => expect(screen.getByRole('switch', { name: /запускать/i }).getAttribute('aria-checked')).toBe('true'));
  });

  it('in development the switch is disabled and says why', async () => {
    const bridge = renderCard({ available: false, enabled: false });
    const sw = await screen.findByRole('switch', { name: /запускать вместе с windows/i });
    expect((sw as HTMLButtonElement).disabled).toBe(true);
    expect(within(sw.closest('section')!).getByText(/только в установленной версии/i)).toBeTruthy();
    fireEvent.click(sw);
    expect(bridge.setAutostart).not.toHaveBeenCalled();
  });

  it('a refusal of main is shown in words and the switch stays as it was', async () => {
    renderCard({ available: true, enabled: false }, { ok: false, error: 'Всё остановлено' });
    const sw = await screen.findByRole('switch', { name: /запускать/i });
    fireEvent.click(sw);
    await screen.findByText(/остановлено/i);
    expect(screen.getByRole('switch', { name: /запускать/i }).getAttribute('aria-checked')).toBe('false');
  });
});
