// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConnectionsBox } from '../../src/app/renderer/components/ConnectionsBox.js';
import type { ConnectionsPanel, ProbeResult } from '../../src/app/shared/connections.js';
import type { MagnusBridge } from '../../src/app/shared/chat.js';

afterEach(cleanup);

const KEY = 'AIzaSyFAKEKEYFORTESTS1234567890';

const PANEL: ConnectionsPanel = {
  apply: 'none',
  rows: [
    { id: 'gemini_key', label: 'Ключ Gemini', set: true, source: 'keyring', inKeyring: true, canReplace: true, canRemove: true },
    { id: 'groq_key', label: 'Ключ Groq', set: false, source: 'none', inKeyring: false, canReplace: true, canRemove: false },
    { id: 'gemini_proxy', label: 'Прокси для Gemini', set: true, source: 'env', inKeyring: false, canReplace: false, canRemove: false, note: 'Значение задано переменной окружения MAGNUS_GEMINI_PROXY. Окружение главнее связки ключей, поэтому правка здесь не подействует.' },
  ],
};

function fakeBridge(panel: ConnectionsPanel = PANEL, over: Record<string, unknown> = {}) {
  let listener: (p: ConnectionsPanel) => void = () => undefined;
  const bridge = {
    getConnections: vi.fn(async () => ({ ok: true, data: panel }) as const),
    setConnection: vi.fn(async () => ({ ok: true, data: panel }) as const),
    removeConnection: vi.fn(async () => ({ ok: true, data: panel }) as const),
    probeConnection: vi.fn(async () => ({ ok: true, data: { target: 'gemini', verdict: 'ok', ms: 1900, reason: 'Ответ получен', viaProxy: true } as ProbeResult }) as const),
    onConnections: (l: (p: ConnectionsPanel) => void) => {
      listener = l;
      return () => undefined;
    },
    ...over,
  };
  return { bridge: bridge as unknown as MagnusBridge, mocks: bridge, push: (p: ConnectionsPanel) => act(() => listener(p)) };
}

const rowOf = (label: string) => screen.getByText(label).closest('li') as HTMLElement;

describe('ConnectionsBox: what the window shows', () => {
  it('shows only set / not set and the source, never a value', async () => {
    const { bridge } = fakeBridge();
    render(<ConnectionsBox bridge={bridge} />);
    await screen.findByText('Ключ Gemini');
    expect(rowOf('Ключ Gemini').textContent).toMatch(/задан/);
    expect(rowOf('Ключ Gemini').textContent).toMatch(/связка ключей/);
    expect(rowOf('Ключ Groq').textContent).toMatch(/не задан/);
    expect(rowOf('Прокси для Gemini').textContent).toMatch(/окружение/);
  });

  it('every field is a password field with autocomplete off and a length limit', async () => {
    const { bridge } = fakeBridge();
    render(<ConnectionsBox bridge={bridge} />);
    await screen.findByText('Ключ Gemini');
    const inputs = document.querySelectorAll('input');
    expect(inputs.length).toBe(3);
    for (const input of inputs) {
      expect(input.getAttribute('type')).toBe('password');
      expect(input.getAttribute('autocomplete')).toBe('off');
      expect(input.getAttribute('maxlength')).toBe('2000');
      expect(input.getAttribute('spellcheck')).toBe('false');
      expect(input.value).toBe('');
    }
  });

  it('an environment value cannot be changed: the field and buttons are off and the reason is shown', async () => {
    const { bridge } = fakeBridge();
    render(<ConnectionsBox bridge={bridge} />);
    await screen.findByText('Ключ Gemini');
    const row = rowOf('Прокси для Gemini');
    expect((within(row).getByLabelText(/Прокси для Gemini/) as HTMLButtonElement).disabled).toBe(true);
    for (const b of within(row).getAllByRole('button')) expect((b as HTMLButtonElement).disabled).toBe(true);
    expect(row.textContent).toMatch(/Окружение главнее/);
  });

  it('Delete is only possible for a value in the keyring, and needs a second click', async () => {
    const { bridge, mocks } = fakeBridge();
    render(<ConnectionsBox bridge={bridge} />);
    await screen.findByText('Ключ Gemini');
    expect((within(rowOf('Ключ Groq')).getByRole('button', { name: /Удалить/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(rowOf('Ключ Gemini')).getByRole('button', { name: /Удалить/ }));
    expect(mocks.removeConnection).not.toHaveBeenCalled();
    fireEvent.click(within(rowOf('Ключ Gemini')).getByRole('button', { name: /Точно удалить/ }));
    await waitFor(() => expect(mocks.removeConnection).toHaveBeenCalledWith({ id: 'gemini_key' }));
  });

  it('says when the change reaches the agent', async () => {
    const { bridge, push } = fakeBridge();
    render(<ConnectionsBox bridge={bridge} />);
    await screen.findByText('Ключ Gemini');
    expect(document.body.textContent).not.toMatch(/применится после/);
    push({ ...PANEL, apply: 'after_request' });
    expect(document.body.textContent).toMatch(/применится после текущего запроса/);
    push({ ...PANEL, apply: 'after_continue' });
    expect(document.body.textContent).toMatch(/применится после «Продолжить»/);
  });
});

describe('ConnectionsBox: the typed value', () => {
  it('goes to main once, the field is empty right after the click (before the answer), and the value is nowhere on the page', async () => {
    let finish: (v: unknown) => void = () => undefined;
    const { bridge, mocks } = fakeBridge(PANEL, { setConnection: vi.fn(() => new Promise((r) => void (finish = r))) });
    render(<ConnectionsBox bridge={bridge} />);
    await screen.findByText('Ключ Groq');
    const row = rowOf('Ключ Groq');
    const field = within(row).getByLabelText(/Ключ Groq/) as HTMLInputElement;
    fireEvent.change(field, { target: { value: KEY } });
    expect(field.value).toBe(KEY);
    fireEvent.click(within(row).getByRole('button', { name: /Сохранить/ }));
    expect(mocks.setConnection).toHaveBeenCalledTimes(1);
    expect(mocks.setConnection).toHaveBeenCalledWith({ id: 'groq_key', value: KEY });
    expect(field.value).toBe(''); // cleared at once, the answer has not arrived
    await act(async () => finish({ ok: true, data: PANEL }));
    expect(field.value).toBe('');
    expect(document.documentElement.outerHTML).not.toContain(KEY);
  });

  it('a refusal from main clears the field too, shows the message and never the value', async () => {
    const { bridge } = fakeBridge(PANEL, { setConnection: vi.fn(async () => ({ ok: false, error: 'Слишком короткий ключ' })) });
    render(<ConnectionsBox bridge={bridge} />);
    await screen.findByText('Ключ Groq');
    const row = rowOf('Ключ Groq');
    const field = within(row).getByLabelText(/Ключ Groq/) as HTMLInputElement;
    fireEvent.change(field, { target: { value: KEY } });
    fireEvent.click(within(row).getByRole('button', { name: /Сохранить/ }));
    await screen.findByText('Слишком короткий ключ');
    expect(field.value).toBe('');
    expect(document.documentElement.outerHTML).not.toContain(KEY);
  });

  it('the same format rules as main: a value with a space, an invisible character or too short is not even sent', async () => {
    const { bridge, mocks } = fakeBridge();
    render(<ConnectionsBox bridge={bridge} />);
    await screen.findByText('Ключ Groq');
    const row = rowOf('Ключ Groq');
    const field = within(row).getByLabelText(/Ключ Groq/) as HTMLInputElement;
    // a line break cannot be typed or pasted into a password field (the browser strips it); main refuses it anyway
    for (const bad of ['AIza SyFAKE12345', 'AIzaSyFAKE​12345', 'abc']) {
      fireEvent.change(field, { target: { value: bad } });
      fireEvent.blur(field);
      expect(within(row).getByRole('alert').textContent).toMatch(/Скопируйте/);
      fireEvent.change(field, { target: { value: bad + 'x' } });
      expect(within(row).queryByRole('alert')).toBeNull();
      fireEvent.change(field, { target: { value: bad } });
      fireEvent.click(within(row).getByRole('button', { name: /Сохранить/ }));
      expect(within(row).getByRole('alert')).toBeTruthy();
    }
    expect(mocks.setConnection).not.toHaveBeenCalled();
  });

  it('Save stays clickable for an empty field: it sends nothing and says what to do', async () => {
    const { bridge, mocks } = fakeBridge();
    render(<ConnectionsBox bridge={bridge} />);
    await screen.findByText('Ключ Groq');
    const save = within(rowOf('Ключ Groq')).getByRole('button', { name: /Сохранить/ }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    expect(within(rowOf('Ключ Groq')).getByRole('alert').textContent).toMatch(/Вставьте ключ/);
    expect(mocks.setConnection).not.toHaveBeenCalled();
  });

  it('a new panel from main does not bring any value back into a field', async () => {
    const { bridge, push } = fakeBridge();
    render(<ConnectionsBox bridge={bridge} />);
    await screen.findByText('Ключ Groq');
    push({ ...PANEL, apply: 'after_request' });
    for (const input of document.querySelectorAll('input')) expect((input as HTMLInputElement).value).toBe('');
  });
});

describe('ConnectionsBox: live check', () => {
  it('opening the window sends nothing out; the note says the request goes out, and only the button starts it', async () => {
    const { bridge, mocks } = fakeBridge();
    render(<ConnectionsBox bridge={bridge} />);
    await screen.findByText('Ключ Gemini');
    expect(mocks.probeConnection).not.toHaveBeenCalled();
    expect(document.body.textContent).toMatch(/запрос уйдёт наружу/i);
    fireEvent.click(screen.getByRole('button', { name: /Проверить Gemini/ }));
    await waitFor(() => expect(mocks.probeConnection).toHaveBeenCalledWith({ target: 'gemini' }));
    await screen.findByText(/работает/);
    expect(document.body.textContent).toMatch(/1[  ]?900 мс|1,9 с|1900/);
  });

  it.each([
    ['slow', 'медленно'],
    ['fail', 'не работает'],
  ] as const)('shows "%s" as "%s" with the reason', async (verdict, word) => {
    const { bridge } = fakeBridge(PANEL, { probeConnection: vi.fn(async () => ({ ok: true, data: { target: 'gemini', verdict, ms: 6000, reason: 'Прокси недоступен или не отвечает', viaProxy: true } })) });
    render(<ConnectionsBox bridge={bridge} />);
    await screen.findByText('Ключ Gemini');
    fireEvent.click(screen.getByRole('button', { name: /Проверить Gemini/ }));
    await screen.findByText(new RegExp(word));
    expect(document.body.textContent).toMatch(/Прокси недоступен/);
  });

  it('a refusal (stopped app, no key) is shown as text', async () => {
    const { bridge } = fakeBridge(PANEL, { probeConnection: vi.fn(async () => ({ ok: false, error: 'Сначала задайте ключ Groq' })) });
    render(<ConnectionsBox bridge={bridge} />);
    await screen.findByText('Ключ Gemini');
    fireEvent.click(screen.getByRole('button', { name: /Проверить Groq/ }));
    await screen.findByText('Сначала задайте ключ Groq');
  });
});
