// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MessageCard } from '../../src/app/renderer/components/MessageCard.js';
import { chatSendSchema } from '../../src/app/shared/chat.js';

afterEach(cleanup);

const answer = (text: string, tools?: { tool: string; status: 'ok' | 'error' | 'not_run' }[]) => ({ role: 'assistant' as const, text, private: true, status: 'ok' as const, id: 5, ...(tools ? { tools } : {}) });

describe('the answer that only promised', () => {
  it('warns when the model promised an action and called no tool, and offers the full set of tools', () => {
    const retry = vi.fn();
    render(<MessageCard message={answer('Хорошо! Я сейчас открою Telegram. Моментально!')} last onRetry={retry} />);
    expect(screen.getByTestId('empty-promise')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /полным набором инструментов/ }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('no warning for a plain answer, for an answer with tools, or while it is being written', () => {
    render(<MessageCard message={answer('Париж.')} last />);
    expect(screen.queryByTestId('empty-promise')).toBeNull();
    cleanup();
    render(<MessageCard message={answer('Открываю окно, готово.', [{ tool: 'open_app', status: 'ok' }])} last />);
    expect(screen.queryByTestId('empty-promise')).toBeNull();
    cleanup();
    render(<MessageCard live message={answer('Сейчас открою')} />);
    expect(screen.queryByTestId('empty-promise')).toBeNull();
  });

  it('an old answer shows the warning without a retry button', () => {
    render(<MessageCard message={answer('Открываю Aurogram')} />);
    expect(screen.getByTestId('empty-promise')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /полным набором/ })).toBeNull();
  });
});

describe('the flag of the retry', () => {
  it('the send request may ask for the full set of tools', () => {
    expect(chatSendSchema.safeParse({ text: 'открой', private: true, full: true }).success).toBe(true);
    expect(chatSendSchema.safeParse({ text: 'открой', private: true, full: 'yes' }).success).toBe(false);
  });
});
