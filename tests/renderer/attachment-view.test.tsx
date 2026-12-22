// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MessageCard } from '../../src/app/renderer/components/MessageCard.js';
import { parseAttachments } from '../../src/app/shared/attachment-view.js';

afterEach(cleanup);

const header = (name: string, size: string, file: string) => `[Вложение: ${name}, ${size}, сохранён: C:\\Users\\a\\AppData\\Roaming\\Magnus\\sandbox\\inbox\\${file}]`;

describe('parseAttachments', () => {
  it('splits the text of the owner from the attachments, with the picture, the size and what the vision model read', () => {
    const text = `тут кто\n\n${header('image.png', '3.2 МБ', '20261110211251-1-image.png')}\nЧто прочитала модель зрения: Описание изображения: серый кот`;
    const r = parseAttachments(text);
    expect(r.body).toBe('тут кто');
    expect(r.items).toEqual([{ name: 'image.png', size: '3.2 МБ', file: '20261110211251-1-image.png', seen: 'Описание изображения: серый кот', image: true }]);
  });

  it('several files, names with commas, and files that are not pictures', () => {
    const text = `смотри\n\n${header('a, b.txt', '12 КБ', '20261110211251-1-a, b.txt')}\n${header('pack.zip', '2.0 МБ', '20261110211251-2-pack.zip')}`;
    const r = parseAttachments(text);
    expect(r.items.map((i) => [i.name, i.image, i.seen])).toEqual([['a, b.txt', false, undefined], ['pack.zip', false, undefined]]);
  });

  it('a message with no attachments is returned as it is, and so is a line that only looks like one', () => {
    expect(parseAttachments('привет')).toEqual({ body: 'привет', items: [] });
    expect(parseAttachments('[Вложение: без размера]').items).toEqual([]);
  });
});

describe('a message with attachments in the chat', () => {
  it('shows the text, a chip with the name and size, the picture, and the reading of the vision model folded', () => {
    const text = `тут кто\n\n${header('image.png', '3.2 МБ', '20261110211251-1-image.png')}\nЧто прочитала модель зрения: серый кот`;
    const { container } = render(<MessageCard message={{ role: 'user', text, private: true, status: 'ok', id: 3 }} />);
    expect(screen.getByText('тут кто')).toBeTruthy();
    expect(screen.getByText('image.png')).toBeTruthy();
    expect(screen.getByText('3.2 МБ')).toBeTruthy();
    const img = container.querySelector('img');
    expect(img?.getAttribute('src')).toBe('magnus://app/attachment/20261110211251-1-image.png');
    expect(container.querySelector('details')?.textContent).toContain('серый кот');
    expect(container.textContent).not.toContain('AppData');
  });
});

