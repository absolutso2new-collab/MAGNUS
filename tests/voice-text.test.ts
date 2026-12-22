import { describe, expect, it } from 'vitest';
import { isMeaningful, isStopWord, splitSentences, toSpokenText } from '../src/app/shared/voice-text.js';

describe('isMeaningful', () => {
  it('drops empty, punctuation, a single filler', () => {
    for (const t of ['', '   ', '...', '?', 'э', 'Ммм.', 'а']) expect(isMeaningful(t)).toBe(false);
  });
  it('drops invented phrases of the recogniser', () => {
    for (const t of ['Продолжение следует...', 'Субтитры сделал DimaTorzok', 'Редактор субтитров А.Семкин', 'Спасибо за просмотр!', 'Thanks for watching']) expect(isMeaningful(t)).toBe(false);
  });
  it('drops one word said over and over', () => {
    expect(isMeaningful('да да да да да да')).toBe(false);
    expect(isMeaningful('Спасибо. Спасибо. Спасибо. Спасибо. Спасибо.')).toBe(false);
  });
  it('keeps a real command', () => {
    expect(isMeaningful('Открой папку sandbox и покажи файлы')).toBe(true);
    expect(isMeaningful('Который час?')).toBe(true);
  });
});

describe('isStopWord', () => {
  it('only the whole phrase counts', () => {
    expect(isStopWord('Стоп.')).toBe(true);
    expect(isStopWord('стоп!')).toBe(true);
    expect(isStopWord('остановись на минуту')).toBe(false);
    expect(isStopWord('не стоп а продолжай')).toBe(false);
  });
});

describe('toSpokenText / splitSentences', () => {
  it('removes code, links and markup', () => {
    const t = toSpokenText('# Итог\n- **готово** `x`\n```js\nconsole.log(1)\n```\nСм. [сайт](https://a.b/c) и https://x.y');
    expect(t).not.toMatch(/console|https|\*|#|`/);
    expect(t).toContain('готово');
    expect(t).toContain('Код опущен');
  });
  it('splits into sentences and cuts long ones', () => {
    expect(splitSentences('Раз. Два! Три?')).toEqual(['Раз.', 'Два!', 'Три?']);
    const long = splitSentences(('слово, ').repeat(120), 100);
    expect(long.length).toBeGreaterThan(5);
    expect(long.every((s) => s.length <= 101)).toBe(true);
  });
  it('limits the whole text', () => {
    expect(toSpokenText('Предложение номер один. '.repeat(200)).length).toBeLessThanOrEqual(1500);
  });
});

import { createSentenceStream, tempoPhrase } from '../src/app/shared/voice-text.js';

describe('createSentenceStream (streamed answer)', () => {
  const feed = (parts: string[], final = true) => {
    const s = createSentenceStream();
    const out: string[] = [];
    for (const p of parts) out.push(...s.push(p));
    if (final) out.push(...s.flush());
    return out;
  };
  it('gives a sentence as soon as it is complete, not at the end', () => {
    const s = createSentenceStream();
    expect(s.push('Сейчас пят')).toEqual([]);
    expect(s.push('ь часов. Погода')).toEqual(['Сейчас пять часов.']);
    expect(s.push(' хорошая.')).toEqual([]); // the end of the sentence is known only with what follows
    expect(s.flush()).toEqual(['Погода хорошая.']);
  });
  it('the first fragment may end at a comma when the sentence is long; later ones wait for the end', () => {
    const long = 'Если коротко, то файл лежит в папке песочница и в нём нет ничего лишнего, кроме одной строки с заметкой, которую вы оставили вчера. Дальше.';
    const out = feed([long]);
    expect(out[0]).toBe('Если коротко, то файл лежит в папке песочница и в нём нет ничего лишнего,');
    expect(out.length).toBe(3);
    const twice = feed([long.repeat(2)]);
    expect(twice.filter((x) => x.endsWith(',')).length).toBe(1);
  });
  it('a short first sentence is not cut at a comma', () => {
    expect(feed(['Да, конечно, сейчас сделаю. Готово.'])).toEqual(['Да, конечно, сейчас сделаю.', 'Готово.']);
  });
  it('code is held back until it closes and is not read', () => {
    const out = feed(['Вот код:\n```js\nconsole.log(1);\n', 'x()\n```\nГотово.']);
    expect(out.join(' ')).not.toMatch(/console|x\(\)/);
    expect(out.join(' ')).toContain('Готово');
  });
  it('an unclosed code block at the end is not read; lists split by line', () => {
    expect(feed(['Смотри.\n```js\nfoo()']).join(' ')).not.toContain('foo');
    expect(feed(['- первое\n- второе\n'])).toEqual(['первое', 'второе']);
  });
  it('is capped like a whole spoken text', () => {
    const out = feed(['Предложение номер один. '.repeat(200)]);
    expect(out.join(' ').length).toBeLessThanOrEqual(1600);
  });
});

describe('tempoPhrase', () => {
  it('says nothing at the normal speed and something otherwise', () => {
    expect(tempoPhrase(1)).toBe('');
    expect(tempoPhrase(1.1)).toBe('говори чуть быстрее обычного, чётко и уверенно');
    expect(tempoPhrase(0.8)).toMatch(/медленнее/);
    expect(tempoPhrase(1.4)).toMatch(/заметно быстрее/);
  });
});
