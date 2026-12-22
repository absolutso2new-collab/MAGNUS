// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CompactHint } from '../../src/app/renderer/components/CompactHint.js';
import { Composer } from '../../src/app/renderer/components/Composer.js';
import { buildGauge } from '../../src/app/shared/context-gauge.js';

afterEach(cleanup);

function Harness({ onSend }: { onSend: (text: string, isPrivate: boolean, files?: File[]) => Promise<boolean> }) {
  const [value, setValue] = useState('');
  return <Composer state={{ phase: 'idle', private: false }} privateMode={true} onPrivateChange={() => undefined} perms={null} permsError={null} onSetPerm={() => undefined} value={value} onChange={setValue} onSend={onSend} />;
}

describe('a long pasted text', () => {
  it('becomes a text attachment instead of filling the field', async () => {
    const onSend = vi.fn(async () => true);
    render(<Harness onSend={onSend} />);
    const long = 'строка про договор. '.repeat(400);
    const notPrevented = fireEvent.paste(screen.getByLabelText('Сообщение'), { clipboardData: { files: [], items: [], types: ['text/plain'], getData: () => long } });
    expect(notPrevented).toBe(false);
    expect(await screen.findByText('pasted-text.txt')).toBeTruthy();
    expect((screen.getByLabelText('Сообщение') as HTMLTextAreaElement).value).toBe('');
    fireEvent.click(screen.getByLabelText('Отправить'));
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    const files = (onSend.mock.calls[0] as unknown as [string, boolean, File[]])[2];
    expect(await files[0]!.text()).toBe(long);
  });

  it('a short paste stays in the field', () => {
    render(<Harness onSend={async () => true} />);
    const notPrevented = fireEvent.paste(screen.getByLabelText('Сообщение'), { clipboardData: { files: [], items: [], types: ['text/plain'], getData: () => 'коротко' } });
    expect(notPrevented).toBe(true);
  });
});

const gauge = (used: number, measured = true) => buildGauge({ messages: [], measured: measured ? { used, window: 8192 } : null });

describe('the hint to compress a full context', () => {
  it('appears at 80 % and offers the command', () => {
    const onCompact = vi.fn();
    render(<CompactHint gauge={gauge(6700)} canAct onCompact={onCompact} onDismiss={() => undefined} />);
    expect(screen.getByTestId('compact-hint').textContent).toContain('82 %');
    fireEvent.click(screen.getByRole('button', { name: /Сжать диалог/ }));
    expect(onCompact).toHaveBeenCalledTimes(1);
  });

  it('is silent below 80 %, with no measurement, or while the agent works', () => {
    render(<CompactHint gauge={gauge(4000)} canAct onCompact={() => undefined} onDismiss={() => undefined} />);
    expect(screen.queryByTestId('compact-hint')).toBeNull();
    cleanup();
    render(<CompactHint gauge={gauge(8000, false)} canAct onCompact={() => undefined} onDismiss={() => undefined} />);
    expect(screen.queryByTestId('compact-hint')).toBeNull();
    cleanup();
    render(<CompactHint gauge={gauge(7500)} canAct={false} onCompact={() => undefined} onDismiss={() => undefined} />);
    expect(screen.queryByTestId('compact-hint')).toBeNull();
  });

  it('can be dismissed', () => {
    const onDismiss = vi.fn();
    render(<CompactHint gauge={gauge(7500)} canAct onCompact={() => undefined} onDismiss={onDismiss} />);
    fireEvent.click(screen.getByRole('button', { name: 'Скрыть подсказку' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
