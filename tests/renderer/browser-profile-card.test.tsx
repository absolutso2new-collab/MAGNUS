// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BrowserProfileCard } from '../../src/app/renderer/components/BrowserProfileCard.js';
import { PROFILE_WARNING } from '../../src/app/shared/browser.js';
import type { BrowserProfileInfo } from '../../src/app/shared/browser.js';

afterEach(cleanup);

const info = (over: Partial<BrowserProfileInfo> = {}): BrowserProfileInfo => ({ enabled: false, level3: true, hasData: false, encryption: true, ...over });
const setup = (i: BrowserProfileInfo | null, error: string | null = null) => {
  const actions = { setEnabled: vi.fn(async () => undefined), openLogin: vi.fn(async () => undefined), clear: vi.fn(async () => undefined) };
  render(<BrowserProfileCard info={i} error={error} {...actions} />);
  return actions;
};
const sw = () => screen.getByRole('switch', { name: /Запоминать мои входы в браузере Магнуса/ }) as HTMLButtonElement;

describe('"Запоминать мои входы в браузере Магнуса"', () => {
  it('is off by default and can be turned on only at level 3, with the reason said in words', () => {
    setup(info({ level3: false }));
    expect(sw().getAttribute('aria-checked')).toBe('false');
    expect(sw().disabled).toBe(true);
    expect(document.body.textContent).toMatch(/уровн\S* 3/);
  });

  it('turning it on asks first with the exact warning; Cancel changes nothing', async () => {
    const a = setup(info());
    fireEvent.click(sw());
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(PROFILE_WARNING)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: /^отмена$/i }));
    expect(a.setEnabled).not.toHaveBeenCalled();
  });

  it('is turned on only after the warning is accepted, and the acceptance is sent with it', async () => {
    const a = setup(info());
    fireEvent.click(sw());
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /включить и запоминать/i }));
    await waitFor(() => expect(a.setEnabled).toHaveBeenCalledWith(true, true));
  });

  it('turning it off needs no question', () => {
    const a = setup(info({ enabled: true }));
    fireEvent.click(sw());
    expect(a.setEnabled).toHaveBeenCalledWith(false, false);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('without the system encryption it cannot be turned on and says why', () => {
    setup(info({ encryption: false }));
    expect(sw().disabled).toBe(true);
    expect(document.body.textContent).toMatch(/шифрован/i);
  });

  it('explains that this is not the browser of the owner and that the agent never types passwords', () => {
    setup(info());
    const text = document.body.textContent ?? '';
    expect(text).toMatch(/не профиль Chrome или Edge/);
    expect(text).toMatch(/пароли.*сам.*не вводит|не вводит.*пароли/i);
  });
});

describe('the window to sign in', () => {
  it('is closed until the switch is on', () => {
    setup(info());
    expect((screen.getByRole('button', { name: 'Открыть браузер для входа' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('opens with the address the owner typed, and says that the agent does not work in it', async () => {
    const a = setup(info({ enabled: true }));
    fireEvent.change(screen.getByLabelText(/Адрес сайта для входа/), { target: { value: 'https://example.com/login' } });
    fireEvent.click(screen.getByRole('button', { name: 'Открыть браузер для входа' }));
    await waitFor(() => expect(a.openLogin).toHaveBeenCalledWith('https://example.com/login'));
    expect(document.body.textContent).toMatch(/вход.*вручную|вручную.*вход/i);
    expect(document.body.textContent).toMatch(/агент.*не работает|не работает.*агент/i);
  });

  it('refuses an address that is not https before asking anything', () => {
    const a = setup(info({ enabled: true }));
    fireEvent.change(screen.getByLabelText(/Адрес сайта для входа/), { target: { value: 'http://example.com' } });
    fireEvent.blur(screen.getByLabelText(/Адрес сайта для входа/));
    expect(screen.getByRole('alert').textContent).toMatch(/https/);
    fireEvent.click(screen.getByRole('button', { name: 'Открыть браузер для входа' }));
    expect(a.openLogin).not.toHaveBeenCalled();
  });
});

describe('leaving all the services', () => {
  it('"Выйти из всех сервисов (очистить профиль)" names what it does and asks first', async () => {
    const a = setup(info({ enabled: true, hasData: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Выйти из всех сервисов (очистить профиль)' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toMatch(/все.*входы|входы.*все/i);
    fireEvent.click(within(dialog).getByRole('button', { name: /^очистить профиль$/i }));
    await waitFor(() => expect(a.clear).toHaveBeenCalledTimes(1));
  });

  it('can be used even when the switch is off, if a file of sign-ins remains', () => {
    setup(info({ enabled: false, hasData: true }));
    expect((screen.getByRole('button', { name: 'Выйти из всех сервисов (очистить профиль)' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('has nothing to clear and says so when there is no file', () => {
    setup(info({ hasData: false }));
    expect((screen.getByRole('button', { name: 'Выйти из всех сервисов (очистить профиль)' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('states', () => {
  it('shows nothing while the state is not loaded', () => {
    setup(null);
    expect(screen.queryByRole('switch')).toBeNull();
  });
  it('shows the refusal of main as a message', () => {
    setup(info(), 'Запоминать входы можно только при включённом уровне 3.');
    expect(screen.getByRole('alert').textContent).toContain('уровне 3');
  });
});
