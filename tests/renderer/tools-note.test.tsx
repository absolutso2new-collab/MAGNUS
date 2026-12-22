// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MessageCard } from '../../src/app/renderer/components/MessageCard.js';
import type { ChatMessage } from '../../src/app/shared/chat.js';

afterEach(cleanup);

const msg = (over: Partial<ChatMessage> = {}): ChatMessage => ({ id: 1, ts: 1, role: 'assistant', text: 'Готово, файл создан', private: false, status: 'ok', ...over });
const note = () => screen.queryByTestId('tools-note');

describe('the tools note under an answer', () => {
  it('no tools: "инструменты: не вызывались"', () => {
    render(<MessageCard message={msg({ tools: [] })} />);
    expect(note()!.textContent).toMatch(/не вызывались/i);
  });

  it('the text of the answer does not change the note', () => {
    render(<MessageCard message={msg({ text: 'Я вызвал write_file, файл создан', tools: [] })} />);
    expect(note()!.textContent).toMatch(/не вызывались/i);
    expect(note()!.textContent).not.toMatch(/write_file/);
  });

  it('called tools are listed with their outcome', () => {
    render(<MessageCard message={msg({ tools: [{ tool: 'read_file', status: 'ok' }, { tool: 'read_file', status: 'error' }, { tool: 'write_file', status: 'not_run' }] })} />);
    expect(screen.getByTestId('steps-summary').textContent).toBe('Прочитал 2 файла, ошибок: 1, не выполнено: 1');
    fireEvent.click(screen.getByRole('button', { name: /Прочитал 2 файла/ }));
    const t = note()!.textContent!;
    expect(t).toMatch(/Чтение файла/);
    expect(t).toMatch(/ошибка/i);
    expect(t).toMatch(/Запись файла.*не выполнено/i);
  });

  it('only requested, none executed: it does not say "вызваны" as if they worked', () => {
    render(<MessageCard message={msg({ tools: [{ tool: 'write_file', status: 'not_run' }] })} />);
    const t = note()!.textContent!;
    expect(t).toBe('Не выполнено: 1');
    expect(t).not.toMatch(/записал/i);
  });

  it('an old message without data says "нет данных", never "не вызывались"', () => {
    render(<MessageCard message={msg()} />);
    expect(note()!.textContent).toMatch(/нет данных/i);
    expect(note()!.textContent).not.toMatch(/не вызывались/i);
  });

  it('user messages and notices have no note', () => {
    render(<MessageCard message={msg({ role: 'user' })} />);
    expect(note()).toBeNull();
    cleanup();
    render(<MessageCard message={msg({ role: 'system' })} />);
    expect(note()).toBeNull();
  });

  it('an answer that is still being written has no note yet', () => {
    render(<MessageCard live message={msg()} />);
    expect(note()).toBeNull();
  });
});
