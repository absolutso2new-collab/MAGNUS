// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Level3Settings } from '../../src/app/renderer/components/Level3Settings.js';
import { LEVEL3_UNLIMITED_WARNING, SYSTEM_WRITE_WARNING, type AccessState } from '../../src/app/shared/access.js';

afterEach(cleanup);

const state = (over: Partial<AccessState> = {}): AccessState => ({ level: 1, folders: [], pending: null, until: null, now: 1, maxFolders: 20, durationMinutes: 60, unlimited: false, systemWrite: false, ...over });

describe('settings of level 3', () => {
  it('shows the saved duration and saves a chosen one at once', () => {
    const save = vi.fn();
    render(<Level3Settings state={state({ durationMinutes: 120 })} onSave={save} />);
    const select = screen.getByLabelText(/На какое время включать/) as HTMLSelectElement;
    expect(select.value).toBe('120');
    fireEvent.change(select, { target: { value: '30' } });
    expect(save).toHaveBeenCalledWith({ durationMinutes: 30 });
  });

  it('"no limit" asks first, with its own warning; Cancel changes nothing', () => {
    const save = vi.fn();
    render(<Level3Settings state={state()} onSave={save} />);
    fireEvent.change(screen.getByLabelText(/На какое время включать/), { target: { value: 'unlimited' } });
    expect(save).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(LEVEL3_UNLIMITED_WARNING)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: /^отмена$/i }));
    expect(save).not.toHaveBeenCalled();
    expect((screen.getByLabelText(/На какое время включать/) as HTMLSelectElement).value).toBe('60');
  });

  it('"no limit" is saved after the confirmation', async () => {
    const save = vi.fn();
    render(<Level3Settings state={state()} onSave={save} />);
    fireEvent.change(screen.getByLabelText(/На какое время включать/), { target: { value: 'unlimited' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /без лимита/i }));
    await waitFor(() => expect(save).toHaveBeenCalledWith({ durationMinutes: 'unlimited' }));
  });

  it('the tick for system folders is off, disabled below level 3 and says why', () => {
    render(<Level3Settings state={state({ level: 2 })} onSave={vi.fn()} />);
    const box = screen.getByLabelText(/Разрешить запись в системные папки/) as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(box.disabled).toBe(true);
    expect(screen.getByText(/только при включённом уровне 3/i)).toBeTruthy();
  });

  it('at level 3 the tick asks with its own warning before it turns on', async () => {
    const save = vi.fn();
    render(<Level3Settings state={state({ level: 3, until: 10 })} onSave={save} />);
    const box = screen.getByLabelText(/Разрешить запись в системные папки/) as HTMLInputElement;
    expect(box.disabled).toBe(false);
    fireEvent.click(box);
    expect(save).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(SYSTEM_WRITE_WARNING)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: /^разрешить запись$/i }));
    await waitFor(() => expect(save).toHaveBeenCalledWith({ systemWrite: true }));
  });

  it('turning the tick off needs no question', () => {
    const save = vi.fn();
    render(<Level3Settings state={state({ level: 3, until: 10, systemWrite: true })} onSave={save} />);
    const box = screen.getByLabelText(/Разрешить запись в системные папки/) as HTMLInputElement;
    expect(box.checked).toBe(true);
    fireEvent.click(box);
    expect(save).toHaveBeenCalledWith({ systemWrite: false });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says that the reading of system folders is allowed and that the app folder and the keys never are', () => {
    render(<Level3Settings state={state()} onSave={vi.fn()} />);
    const text = document.body.textContent ?? '';
    expect(text).toMatch(/чтение.*разрешено/i);
    expect(text).toMatch(/папка Магнуса.*хранилище ключей|хранилище ключей.*папка Магнуса/i);
  });
});
