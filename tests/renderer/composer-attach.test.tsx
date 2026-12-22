// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Composer } from '../../src/app/renderer/components/Composer.js';
import { ContextMeter } from '../../src/app/renderer/components/ContextMeter.js';
import { buildGauge } from '../../src/app/shared/context-gauge.js';

afterEach(cleanup);

function Harness({ onSend }: { onSend: (text: string, isPrivate: boolean, files?: File[]) => Promise<boolean> }) {
  const [value, setValue] = useState('');
  return <Composer state={{ phase: 'idle', private: false }} privateMode={true} onPrivateChange={() => undefined} perms={null} permsError={null} onSetPerm={() => undefined} value={value} onChange={setValue} onSend={onSend} />;
}

const png = () => new File([new Uint8Array([1, 2, 3])], 'shot.png', { type: 'image/png' });

describe('attachments in the input', () => {
  it('a picture pasted from the clipboard becomes a chip and goes with the message', async () => {
    const onSend = vi.fn(async () => true);
    render(<Harness onSend={onSend} />);
    const field = screen.getByLabelText('Сообщение');
    fireEvent.paste(field, { clipboardData: { files: [png()], items: [], types: ['Files'] } });
    expect(await screen.findByText('shot.png')).toBeTruthy();
    fireEvent.change(field, { target: { value: 'что тут?' } });
    fireEvent.click(screen.getByLabelText('Отправить'));
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    const call = onSend.mock.calls[0] as unknown as [string, boolean, File[]];
    expect(call[0]).toBe('что тут?');
    expect(call[2]).toHaveLength(1);
    expect(call[2][0]!.name).toBe('shot.png');
    expect(screen.queryByText('shot.png')).toBeNull();
  });

  it('a file alone is enough to send, and it can be removed before sending', async () => {
    const onSend = vi.fn(async () => true);
    render(<Harness onSend={onSend} />);
    const input = screen.getByTestId('composer-file-input') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(['a'], 'notes.txt', { type: 'text/plain' }), png()] } });
    expect(await screen.findByText('notes.txt')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Убрать вложение notes.txt'));
    expect(screen.queryByText('notes.txt')).toBeNull();
    fireEvent.click(screen.getByLabelText('Отправить'));
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
  });

  it('a dropped file is taken, a plain text paste is left to the field', async () => {
    render(<Harness onSend={async () => true} />);
    const box = screen.getByTestId('composer');
    fireEvent.drop(box, { dataTransfer: { files: [new File(['z'], 'pack.zip', { type: 'application/zip' })], items: [], types: ['Files'] } });
    expect(await screen.findByText('pack.zip')).toBeTruthy();
    const field = screen.getByLabelText('Сообщение');
    const notPrevented = fireEvent.paste(field, { clipboardData: { files: [], items: [], types: ['text/plain'] } });
    expect(notPrevented).toBe(true);
  });

  it('a message that did not go keeps its text and its files', async () => {
    const onSend = vi.fn(async () => false);
    render(<Harness onSend={onSend} />);
    const field = screen.getByLabelText('Сообщение') as HTMLTextAreaElement;
    fireEvent.paste(field, { clipboardData: { files: [png()], items: [], types: ['Files'] } });
    fireEvent.change(field, { target: { value: 'смотри' } });
    fireEvent.click(await screen.findByLabelText('Отправить'));
    await waitFor(() => expect(field.value).toBe('смотри'));
    expect(screen.getByText('shot.png')).toBeTruthy();
  });

  it('offers the commands when the line starts with a slash', () => {
    render(<Harness onSend={async () => true} />);
    fireEvent.change(screen.getByLabelText('Сообщение'), { target: { value: '/c' } });
    expect(screen.getByText('/compact')).toBeTruthy();
    expect(screen.getByText('/clear')).toBeTruthy();
  });
});

describe('the context meter', () => {
  it('shows the share and opens the breakdown', () => {
    render(<ContextMeter gauge={buildGauge({ messages: [{ role: 'user', text: 'x'.repeat(300), status: 'ok' }], measured: { used: 2048, window: 8192 } })} />);
    expect(screen.getByText('25 %')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Контекст/ }));
    expect(screen.getByText('Использовано: 25 %')).toBeTruthy();
    expect(screen.getByText('2k / 8.2k')).toBeTruthy();
    expect(screen.getByText('Системный запрос и инструменты')).toBeTruthy();
    expect(screen.getByText('Свободно')).toBeTruthy();
  });

  it('without a measurement it says it is an estimate', () => {
    render(<ContextMeter gauge={buildGauge({ messages: [], measured: null })} />);
    expect(screen.getByText('≈ 0 %')).toBeTruthy();
  });
});
