// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConnectionsBox } from '../../src/app/renderer/components/ConnectionsBox.js';
import { LimitsPanel } from '../../src/app/renderer/components/LimitsPanel.js';
import { LogsBox } from '../../src/app/renderer/components/LogsBox.js';
import { McpScreen } from '../../src/app/renderer/components/McpScreen.js';
import { MemoryScreen } from '../../src/app/renderer/components/MemoryScreen.js';
import { Dialog, Input, Segmented, Setting, Switch, useFieldCheck } from '../../src/app/renderer/components/ui/index.js';
import type { MagnusBridge } from '../../src/app/shared/chat.js';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const bridgeOf = (parts: Record<string, unknown>) => parts as unknown as MagnusBridge;
const never = () => new Promise<never>(() => undefined);

function Probe({ onSubmit }: { onSubmit?: (v: string) => void }) {
  const [value, setValue] = useState('');
  const field = useFieldCheck((v) => (v.length > 0 && v.length < 5 ? 'Слишком коротко. Впишите не меньше пяти знаков.' : undefined), 'Впишите значение.');
  return (
    <div>
      <Input
        label="Код"
        value={value}
        error={field.error}
        onFocus={field.onFocus}
        onBlur={field.onBlur}
        onChange={(e) => {
          setValue(e.target.value);
          field.onInput(e);
        }}
      />
      <button type="button" onClick={() => field.check(value) && onSubmit?.(value)}>Отправить код</button>
    </div>
  );
}

describe('forms: blur-first validation (the forms skill)', () => {
  it('nothing is shown while typing in a pristine field; the first leave shows the message with the fix', () => {
    render(<Probe />);
    const input = screen.getByLabelText('Код');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'ab' } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(input.getAttribute('aria-invalid')).toBeNull();
    fireEvent.blur(input);
    expect(screen.getByRole('alert').textContent).toMatch(/Впишите не меньше пяти/);
    expect(input.getAttribute('aria-invalid')).toBe('true');
  });

  it('the message goes away at once on focus and on the first corrective keystroke', () => {
    render(<Probe />);
    const input = screen.getByLabelText('Код');
    fireEvent.change(input, { target: { value: 'ab' } });
    fireEvent.blur(input);
    fireEvent.focus(input);
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.blur(input);
    expect(screen.getByRole('alert')).toBeTruthy();
    fireEvent.change(input, { target: { value: 'abc' } });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('the button is never disabled: an empty field says what to do and sends nothing; a good value goes out', () => {
    const onSubmit = vi.fn();
    render(<Probe onSubmit={onSubmit} />);
    const button = screen.getByRole('button', { name: 'Отправить код' }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect(screen.getByRole('alert').textContent).toBe('Впишите значение.');
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Код'), { target: { value: 'abcdef' } });
    fireEvent.click(button);
    expect(onSubmit).toHaveBeenCalledWith('abcdef');
  });

  it('a key typed in "Модели и ключи": checked on leaving the field, cleared on typing, Save on an empty field names the fix', async () => {
    const save = vi.fn();
    const bridge = bridgeOf({
      getConnections: async () => ({ ok: true, data: { apply: 'none', rows: [{ id: 'groq_key', label: 'Ключ Groq', set: false, source: 'none', mask: '', canReplace: true, canRemove: false, note: '' }] } }),
      onConnections: () => () => undefined,
      setConnection: save,
    });
    render(<ConnectionsBox bridge={bridge} />);
    const field = (await screen.findByLabelText('Ключ Groq: новое значение')) as HTMLInputElement;
    expect(screen.getByText('Новое значение')).toBeTruthy();
    expect(field.placeholder).toBe('');
    fireEvent.change(field, { target: { value: 'abc' } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.blur(field);
    expect(screen.getByRole('alert').textContent).toMatch(/слишком короткий.*Скопируйте/i);
    fireEvent.change(field, { target: { value: 'abcd' } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.change(field, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: /Сохранить/ }));
    expect(screen.getByRole('alert').textContent).toMatch(/Вставьте ключ/);
    expect(save).not.toHaveBeenCalled();
  });
});

describe('the library pieces of this round', () => {
  it('Switch: the label is bound, the state is written in words, the test id reaches the button', () => {
    const onChange = vi.fn();
    render(<Switch label="Режим наушников" hint="Подсказка" checked={false} onChange={onChange} testId="sw" />);
    const sw = screen.getByRole('switch', { name: 'Режим наушников' });
    expect(sw.getAttribute('data-testid')).toBe('sw');
    expect(screen.getByText('Выключено')).toBeTruthy();
    fireEvent.click(sw);
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it('Setting with htmlFor uses a real label; without it the row is a named group', () => {
    render(
      <>
        <Setting label="Размер" htmlFor="x"><input id="x" /></Setting>
        <Setting label="Тон"><Segmented label="Тон" value="a" options={[{ value: 'a', label: 'Тихий' }, { value: 'b', label: 'Обычный' }]} onChange={() => undefined} /></Setting>
      </>,
    );
    expect(screen.getByLabelText('Размер')).toBeTruthy();
    expect(screen.getAllByRole('group', { name: 'Тон' }).length).toBe(2);
    expect(screen.getByRole('button', { name: 'Тихий' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('Segmented as radios keeps one checked option', () => {
    render(<Segmented radio label="Размер" value="b" options={[{ value: 'a', label: 'Мелкий' }, { value: 'b', label: 'Крупный' }]} onChange={() => undefined} />);
    expect(screen.getByRole('radio', { name: 'Крупный' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('radio', { name: 'Мелкий' }).getAttribute('aria-checked')).toBe('false');
  });
});

describe('transitions and reduced motion', () => {
  const stubMotion = (reduce: boolean) => vi.stubGlobal('matchMedia', (q: string) => ({ matches: reduce && q.includes('reduce'), media: q, addEventListener: () => undefined, removeEventListener: () => undefined }));

  it('a dialog leaves with an exit animation (it stays one short moment, marked as closing) and Esc closes at once', () => {
    stubMotion(false);
    vi.useFakeTimers();
    const onClose = vi.fn();
    const { rerender } = render(<Dialog open title="Вопрос" onClose={onClose}><p>Текст</p></Dialog>);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    rerender(<Dialog open={false} title="Вопрос" onClose={onClose}><p>Текст</p></Dialog>);
    expect(document.querySelector('.ds-scrim')?.getAttribute('data-state')).toBe('closing');
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(document.querySelector('.ds-scrim')).toBeNull();
  });

  it('with reduced motion (system or the owner\'s switch) the dialog goes away at once', () => {
    stubMotion(true);
    const { rerender } = render(<Dialog open title="Вопрос" onClose={() => undefined}><p>Текст</p></Dialog>);
    rerender(<Dialog open={false} title="Вопрос" onClose={() => undefined}><p>Текст</p></Dialog>);
    expect(document.querySelector('.ds-scrim')).toBeNull();
    stubMotion(false);
    document.documentElement.dataset.motion = 'reduced';
    const second = render(<Dialog open title="Второй" onClose={() => undefined}><p>Текст</p></Dialog>);
    second.rerender(<Dialog open={false} title="Второй" onClose={() => undefined}><p>Текст</p></Dialog>);
    expect(document.querySelector('.ds-scrim')).toBeNull();
    delete document.documentElement.dataset.motion;
  });
});

describe('states of the screens: loading is a skeleton, an error is a reason and a fix, empty has an action', () => {
  it('Логи: loading, error with a fix and "Обновить список"', async () => {
    render(<LogsBox bridge={bridgeOf({ listLogs: never })} />);
    expect(screen.getByTestId('ds-skeleton')).toBeTruthy();
    cleanup();
    render(<LogsBox bridge={bridgeOf({ listLogs: async () => ({ ok: false, error: 'internal_error' }) })} />);
    const error = await screen.findByTestId('ds-error');
    expect(within(error).getByText(/Внутренняя ошибка/)).toBeTruthy();
    expect(within(error).getByText(/Закройте программу/)).toBeTruthy();
    expect(within(error).getByRole('button', { name: 'Обновить список' })).toBeTruthy();
  });

  it('Память: loading, error, and the empty state with its action', async () => {
    render(<MemoryScreen bridge={bridgeOf({ getMemory: never })} />);
    expect(screen.getByTestId('ds-skeleton')).toBeTruthy();
    cleanup();
    render(<MemoryScreen bridge={bridgeOf({ getMemory: async () => ({ ok: false, error: 'internal_error' }) })} />);
    expect((await screen.findByTestId('ds-error')).textContent).toMatch(/Не удалось открыть память/);
    cleanup();
    render(<MemoryScreen bridge={bridgeOf({ getMemory: async () => ({ ok: true, data: { entries: [], count: 0, maxEntries: 100, maxText: 500, chars: 0 } }) })} />);
    const empty = await screen.findByTestId('ds-empty');
    fireEvent.click(within(empty).getByRole('button', { name: 'Написать первую заметку' }));
    expect(document.activeElement?.getAttribute('data-testid')).toBe('memory-new');
  });

  it('Инструменты: loading, failure with a retry, empty with the preset as the action', async () => {
    render(<McpScreen bridge={bridgeOf({ getMcp: never })} />);
    expect(screen.getByTestId('ds-skeleton')).toBeTruthy();
    cleanup();
    render(<McpScreen bridge={bridgeOf({ getMcp: async () => ({ ok: false, error: 'internal_error' }) })} />);
    const error = await screen.findByTestId('ds-error');
    expect(within(error).getByRole('button', { name: 'Обновить список' })).toBeTruthy();
    cleanup();
    const add = vi.fn(async () => ({ ok: true, data: { servers: [], presets: [], blockedNow: '' } }));
    render(<McpScreen bridge={bridgeOf({ getMcp: async () => ({ ok: true, data: { servers: [], presets: [{ id: 'roblox-studio', title: 'Roblox Studio', available: true, note: 'x' }], blockedNow: '' } }), addMcpPreset: add })} />);
    fireEvent.click(await screen.findByRole('button', { name: /Добавить Roblox Studio/ }));
    expect(add).toHaveBeenCalledWith({ preset: 'roblox-studio' });
  });

  it('Ключи: loading and error', async () => {
    render(<ConnectionsBox bridge={bridgeOf({ getConnections: never, onConnections: () => () => undefined })} />);
    expect(screen.getByTestId('ds-skeleton')).toBeTruthy();
    cleanup();
    render(<ConnectionsBox bridge={bridgeOf({ getConnections: async () => ({ ok: false, error: 'internal_error' }), onConnections: () => () => undefined })} />);
    expect((await screen.findByTestId('ds-error')).textContent).toMatch(/Не удалось загрузить подключения/);
  });

  it('Лимиты запуска: loading and error', () => {
    render(<LimitsPanel panel={null} error={null} onSave={async () => true} />);
    expect(screen.getByTestId('ds-skeleton')).toBeTruthy();
    cleanup();
    render(<LimitsPanel panel={null} error="Внутренняя ошибка" onSave={async () => true} />);
    expect(screen.getByTestId('ds-error').textContent).toMatch(/Не удалось загрузить лимиты/);
  });
});

describe('words on buttons and labels of the rebuilt screens', () => {
  const BANNED = /^(ok|ок|submit|proceed|continue|да|нет)$/i;

  it('Память with a note: no empty verbs, every field has a visible label, a placeholder never stands in for it', async () => {
    const entry = { id: 1, created: 1, updated: 1, text: 'заметка', source: 'manual', cloudOk: false };
    render(<MemoryScreen bridge={bridgeOf({ getMemory: async () => ({ ok: true, data: { entries: [entry], count: 1, maxEntries: 100, maxText: 500, chars: 7 } }) })} />);
    await screen.findByText('заметка');
    for (const b of screen.getAllByRole('button')) expect(b.textContent?.trim() ?? '').not.toMatch(BANNED);
    for (const f of document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea, select')) {
      expect(f.labels?.length ?? 0, f.outerHTML).toBeGreaterThan(0);
      expect(f.placeholder ?? '').toBe('');
    }
  });

  it('Ключи и прокси: labels are visible, the proxy placeholder is only a format', async () => {
    const rows = [
      { id: 'groq_key', label: 'Ключ Groq', set: false, source: 'none', mask: '', canReplace: true, canRemove: false, note: '' },
      { id: 'gemini_proxy', label: 'Прокси для Gemini', set: false, source: 'none', mask: '', canReplace: true, canRemove: false, note: '' },
    ];
    render(<ConnectionsBox bridge={bridgeOf({ getConnections: async () => ({ ok: true, data: { apply: 'none', rows } }), onConnections: () => () => undefined })} />);
    await screen.findByText('Ключ Groq');
    for (const b of screen.getAllByRole('button')) expect(b.textContent?.trim() ?? '').not.toMatch(BANNED);
    for (const f of document.querySelectorAll<HTMLInputElement>('input')) {
      expect(f.labels?.length ?? 0).toBeGreaterThan(0);
      if (f.placeholder) expect(f.placeholder).toMatch(/:\/\//);
    }
  });
});
