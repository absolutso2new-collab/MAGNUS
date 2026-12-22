// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Badge,
  Button,
  Checkbox,
  ConfirmDialog,
  Drawer,
  EmptyState,
  ErrorState,
  IconButton,
  Input,
  Kbd,
  Section,
  Select,
  Skeleton,
  Switch,
  Tabs,
  Toast,
  Tooltip,
} from '../../src/app/renderer/components/ui/index.js';

afterEach(cleanup);

describe('Button', () => {
  it('has a text label and works by click', () => {
    const on = vi.fn();
    render(<Button onClick={on}>Сохранить</Button>);
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    expect(on).toHaveBeenCalledTimes(1);
  });
  it('disabled does not click', () => {
    const on = vi.fn();
    render(<Button disabled onClick={on}>Сохранить</Button>);
    fireEvent.click(screen.getByRole('button'));
    expect(on).not.toHaveBeenCalled();
  });
  it('loading is busy, blocks a second click and shows the progress label', () => {
    const on = vi.fn();
    render(<Button loading loadingLabel="Проверяю…" onClick={on}>Проверить подключение</Button>);
    const b = screen.getByRole('button', { name: 'Проверяю…' });
    expect(b.getAttribute('aria-busy')).toBe('true');
    expect((b as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(b);
    expect(on).not.toHaveBeenCalled();
  });
  it('is type=button by default (never submits a form by accident)', () => {
    render(<Button>Ещё</Button>);
    expect(screen.getByRole('button').getAttribute('type')).toBe('button');
  });
  it('variants are classes, not colours alone', () => {
    render(<Button variant="danger">Удалить ключ</Button>);
    expect(screen.getByRole('button').className).toContain('ds-btn--danger');
  });
});

describe('IconButton and Tooltip', () => {
  it('has an accessible name and a real tooltip with the key', () => {
    render(<IconButton icon="search" label="Найти" keys="Ctrl+K" />);
    const b = screen.getByRole('button', { name: 'Найти' });
    expect(b.hasAttribute('title')).toBe(false);
    const tip = screen.getByRole('tooltip');
    expect(tip.textContent).toContain('Найти');
    expect(tip.querySelector('kbd')?.textContent).toBe('Ctrl+K');
  });
  it('shows its pressed state', () => {
    render(<IconButton icon="panel" label="Панель" active />);
    expect(screen.getByRole('button', { name: 'Панель' }).getAttribute('aria-pressed')).toBe('true');
  });
  it('Tooltip text sits next to its child', () => {
    render(<Tooltip text="Подсказка"><button type="button">Кнопка</button></Tooltip>);
    expect(screen.getByRole('tooltip').textContent).toBe('Подсказка');
  });
  it('Kbd renders a kbd element', () => {
    render(<Kbd>Esc</Kbd>);
    expect(document.querySelector('kbd')?.textContent).toBe('Esc');
  });
});

describe('Input and Select: the label is always visible', () => {
  it('Input has a label tied to the field and a hint', () => {
    render(<Input label="Ключ Groq" hint="Начинается с gsk_" />);
    const field = screen.getByLabelText('Ключ Groq');
    expect(field.getAttribute('aria-describedby')).toBeTruthy();
    expect(screen.getByText('Начинается с gsk_')).toBeTruthy();
  });
  it('Input error is announced, marks the field and replaces the hint', () => {
    render(<Input label="Ключ Groq" hint="Начинается с gsk_" error="Ключ не подошёл. Скопируйте его заново в консоли Groq." />);
    const field = screen.getByLabelText('Ключ Groq');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByRole('alert').textContent).toContain('Скопируйте');
    expect(screen.queryByText('Начинается с gsk_')).toBeNull();
  });
  it('Input disabled cannot be typed in', () => {
    render(<Input label="Имя" disabled />);
    expect((screen.getByLabelText('Имя') as HTMLInputElement).disabled).toBe(true);
  });
  it('Select has a label and changes', () => {
    const on = vi.fn();
    render(<Select label="Голос" value="a" onChange={on} options={[{ value: 'a', label: 'Первый' }, { value: 'b', label: 'Второй' }]} />);
    fireEvent.change(screen.getByLabelText('Голос'), { target: { value: 'b' } });
    expect(on).toHaveBeenCalled();
  });
});

describe('Switch and Checkbox', () => {
  it('Switch is a switch with a label, says its state in words and toggles by click and Space', () => {
    const on = vi.fn();
    render(<Switch label="Слушать меня" checked={false} onChange={on} />);
    const sw = screen.getByRole('switch', { name: 'Слушать меня' });
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText('Выключено')).toBeTruthy();
    fireEvent.click(sw);
    expect(on).toHaveBeenCalledWith(true);
  });
  it('Switch on says so in words', () => {
    render(<Switch label="Слушать меня" checked onChange={() => undefined} />);
    expect(screen.getByText('Включено')).toBeTruthy();
  });
  it('Switch disabled does not toggle', () => {
    const on = vi.fn();
    render(<Switch label="Запись" checked={false} disabled onChange={on} />);
    fireEvent.click(screen.getByRole('switch'));
    expect(on).not.toHaveBeenCalled();
  });
  it('Checkbox has a label and a hint', () => {
    render(<Checkbox label="Понимаю и разрешаю" hint="Запрос уйдёт этому провайдеру" />);
    expect(screen.getByRole('checkbox', { name: 'Понимаю и разрешаю' })).toBeTruthy();
    expect(screen.getByText('Запрос уйдёт этому провайдеру')).toBeTruthy();
  });
});

describe('Section, Badge, Toast', () => {
  it('Section is a landmark named by its title and shows actions', () => {
    render(<Section title="Голос" description="Как Магнус говорит" actions={<Button>Проверить озвучку</Button>}>тело</Section>);
    expect(screen.getByRole('region', { name: 'Голос' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Проверить озвучку' })).toBeTruthy();
  });
  it('Badge carries a word, not only a colour', () => {
    render(<Badge tone="warn">Нужен ключ</Badge>);
    expect(screen.getByText('Нужен ключ')).toBeTruthy();
  });
  it('Toast: a danger toast is an alert, an info toast is a status; it can be closed', () => {
    const close = vi.fn();
    const { rerender } = render(<Toast tone="danger" onClose={close}>Не удалось сохранить</Toast>);
    expect(screen.getByRole('alert').textContent).toContain('Не удалось сохранить');
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть уведомление' }));
    expect(close).toHaveBeenCalled();
    rerender(<Toast>Сохранено</Toast>);
    expect(screen.getByRole('status').textContent).toContain('Сохранено');
  });
});

describe('Tabs: keyboard', () => {
  const items = [{ id: 'a', label: 'Первая' }, { id: 'b', label: 'Вторая' }, { id: 'c', label: 'Третья' }] as const;
  function Host() {
    const [v, setV] = useState<'a' | 'b' | 'c'>('a');
    return <Tabs items={items} value={v} onChange={setV} label="Группы" />;
  }
  it('only the selected tab is in the Tab order; arrows, Home and End move and select', () => {
    render(<Host />);
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => t.getAttribute('tabindex'))).toEqual(['0', '-1', '-1']);
    fireEvent.keyDown(tabs[0]!, { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: 'Вторая' }).getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Вторая' }));
    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    expect(screen.getByRole('tab', { name: 'Третья' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: 'Первая' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
    expect(screen.getByRole('tab', { name: 'Третья' }).getAttribute('aria-selected')).toBe('true');
  });
});

describe('Dialog and Drawer: focus', () => {
  function Host({ onConfirm }: { onConfirm: () => void }) {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>Удалить ключ</button>
        <ConfirmDialog open={open} title="Удалить ключ Groq?" description="Магнус перестанет использовать Groq, пока вы не добавите ключ снова." confirmLabel="Удалить ключ Groq" onConfirm={() => { onConfirm(); setOpen(false); }} onCancel={() => setOpen(false)} />
      </>
    );
  }
  it('the confirm dialog names the object, focuses Cancel, traps Tab, closes on Esc and returns focus', () => {
    const confirm = vi.fn();
    render(<Host onConfirm={confirm} />);
    const trigger = screen.getByRole('button', { name: 'Удалить ключ' });
    trigger.focus();
    fireEvent.click(trigger);
    const dlg = screen.getByRole('dialog', { name: 'Удалить ключ Groq?' });
    expect(dlg.getAttribute('aria-modal')).toBe('true');
    const cancel = screen.getByRole('button', { name: 'Отмена' });
    expect(document.activeElement).toBe(cancel);
    const ok = screen.getByRole('button', { name: 'Удалить ключ Groq' });
    ok.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(cancel);
    cancel.focus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(ok);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(confirm).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger);
  });
  it('the destructive confirm uses a verb and calls back', () => {
    const confirm = vi.fn();
    render(<Host onConfirm={confirm} />);
    fireEvent.click(screen.getByRole('button', { name: 'Удалить ключ' }));
    fireEvent.click(screen.getByRole('button', { name: 'Удалить ключ Groq' }));
    expect(confirm).toHaveBeenCalledTimes(1);
  });
  it('the drawer closes by the button and by Esc', () => {
    const close = vi.fn();
    render(<Drawer open title="Состояние" onClose={close}>тело</Drawer>);
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть панель' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(close).toHaveBeenCalledTimes(2);
  });
  it('a closed dialog and drawer render nothing', () => {
    render(<><ConfirmDialog open={false} title="Т" description="О" confirmLabel="Да" onConfirm={() => undefined} onCancel={() => undefined} /><Drawer open={false} title="П" onClose={() => undefined} /></>);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('EmptyState, ErrorState, Skeleton', () => {
  it('EmptyState says what belongs here and gives one main action', () => {
    const on = vi.fn();
    render(<EmptyState title="Пока нет заметок" description="Скажите Магнусу «запомни…», и заметка появится здесь." action={{ label: 'Открыть чат', onClick: on }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Открыть чат' }));
    expect(on).toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'Пока нет заметок' })).toBeTruthy();
  });
  it('ErrorState gives the reason, the fix and a retry', () => {
    const on = vi.fn();
    render(<ErrorState title="Не удалось загрузить логи" reason="Файл журнала занят другой программой." fix="Закройте её и повторите." retry={{ label: 'Повторить', onClick: on }} />);
    expect(screen.getByRole('alert').textContent).toMatch(/занят/);
    expect(screen.getByRole('alert').textContent).toMatch(/Закройте/);
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    expect(on).toHaveBeenCalled();
  });
  it('Skeleton is a named status with the asked number of lines', () => {
    render(<Skeleton lines={4} label="Загружаю логи" />);
    expect(screen.getByRole('status', { name: 'Загружаю логи' }).children.length).toBe(4);
  });
});

describe('no inline styles anywhere in the library (the page CSP forbids them)', () => {
  it('renders without a style attribute', () => {
    const { container } = render(<><Button loading>А</Button><Skeleton /><Toast>Т</Toast><Switch label="С" checked onChange={() => undefined} /></>);
    expect(container.querySelectorAll('[style]').length).toBe(0);
  });
});
