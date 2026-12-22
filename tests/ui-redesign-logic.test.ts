import { describe, expect, it } from 'vitest';
import { highlightCode, normalizeLang } from '../src/app/renderer/highlight.js';
import { splitMarkdownTables } from '../src/app/renderer/md-tables.js';
import { isNearBottom, clampComposerHeight } from '../src/app/renderer/scroll-logic.js';
import { voicePill, type VoicePillInput } from '../src/app/renderer/voice-pill.js';
import { DEFAULT_VOICE_SETTINGS } from '../src/app/shared/voice.js';

// UI redesign: the small pure pieces of the new interface (voice pill text, code colours, tables, scroll rules).

const state = (over: Partial<VoicePillInput['state']> = {}): VoicePillInput['state'] => ({
  ...DEFAULT_VOICE_SETTINGS,
  consent: 'granted',
  listening: true,
  muted: false,
  phase: 'waiting',
  localReady: true,
  groqKey: false,
  geminiKey: false,
  ttsKeys: { gemini: false, openai: false, elevenlabs: false, yandex: false },
  pausedUntil: null,
  ttsToday: { cloud: 0, fallback: 0 },
  ttsFallback: null,
  notice: null,
  awayPaused: false,
  migrationNotice: null,
  speakHint: false,
  alwaysListen: true,
  ...over,
});
const input = (over: Partial<VoicePillInput> = {}): VoicePillInput => ({ loaded: true, state: state(), phase: 'waiting', phaseText: 'Жду голос', appStopped: false, ...over });

describe('the voice pill: a short status, the long reason only in the tooltip', () => {
  it('nothing is shown before the state is loaded', () => {
    expect(voicePill(input({ loaded: false }))).toBeNull();
  });
  it('listening: "Слушаю", the action is to mute', () => {
    const p = voicePill(input())!;
    expect(p.label).toBe('Слушаю');
    expect(p.action).toBe('menu');
    expect(p.tone).toBe('ok');
  });
  it('the phases have one-word labels', () => {
    expect(voicePill(input({ phase: 'hearing', phaseText: 'Слышу' }))!.label).toBe('Слышу');
    expect(voicePill(input({ phase: 'speaking', phaseText: 'Говорю' }))!.label).toBe('Говорю');
    expect(voicePill(input({ phase: 'speaking', phaseText: 'Говорю' }))!.canStopSpeech).toBe(true);
    expect(voicePill(input({ phase: 'thinking', phaseText: 'Думаю' }))!.label).toBe('Думаю');
  });
  it('muted by the owner: "Микрофон выключен", the click opens the small menu (where "Продолжить слушать" is); a stopped app says so in the tooltip', () => {
    const muted = voicePill(input({ state: state({ listening: false, muted: true }) }))!;
    expect(muted.label).toBe('Микрофон выключен');
    expect(muted.action).toBe('menu');
    expect(muted.canResume).toBe(true);
    const stopped = voicePill(input({ state: state({ listening: false, muted: true }), appStopped: true }))!;
    expect(stopped.canResume).toBe(false);
    expect(stopped.title).toMatch(/Остановлено/);
  });
  it('"Слушать меня" switched off (consent given): the pill says "Микрофон выключен" and the click opens the menu', () => {
    const p = voicePill(input({ state: state({ alwaysListen: false, listening: false }) }))!;
    expect(p.label).toBe('Микрофон выключен');
    expect(p.action).toBe('menu');
    expect(p.canResume).toBe(false); // the switch, not the mute, closed it: "Продолжить слушать" is not the way back
  });
  it('no consent: "Голос выкл.", the click opens the voice settings (no switches before the consent)', () => {
    const off = voicePill(input({ state: state({ consent: 'unknown', listening: false }) }))!;
    expect(off.label).toBe('Голос выкл.');
    expect(off.action).toBe('settings');
    expect(voicePill(input({ state: state({ consent: 'declined', listening: false }) }))!.action).toBe('settings');
  });
  it('the sound switch off is shown as a small badge (text-only answers)', () => {
    expect(voicePill(input({ state: state({ speakAnswers: false }) }))!.silent).toBe(true);
    expect(voicePill(input({ state: state({ speakAnswers: true }) }))!.silent).toBe(false);
  });
  it('the fallback voice is a short badge; the full reason is in its tooltip only', () => {
    const reason = 'Gemini TTS: модель gemini-3.1-flash-tts-preview ответила 429 (лимит), запасной голос Windows';
    const p = voicePill(input({ state: state({ ttsFallback: reason, speakAnswers: true }) }))!;
    expect(p.fallback?.label).toBe('Запасной голос');
    expect(p.fallback?.title).toContain(reason);
    expect(p.label.length).toBeLessThan(20);
    expect(p.label).not.toContain(reason);
  });
  it('the notice of main goes to the tooltip, never to the label', () => {
    const p = voicePill(input({ state: state({ notice: 'Очень длинное пояснение о состоянии голоса и его причинах, которое не должно попасть на панель' }) }))!;
    expect(p.title).toMatch(/Очень длинное пояснение/);
    expect(p.label).toBe('Слушаю');
  });
  it('no label is longer than 17 characters, in any state', () => {
    for (const s of [state(), state({ muted: true, listening: false }), state({ consent: 'declined', listening: false })]) {
      for (const phase of ['waiting', 'hearing', 'recognizing', 'thinking', 'speaking'] as const) {
        expect(voicePill(input({ state: s, phase, phaseText: 'x' }))!.label.length).toBeLessThanOrEqual(17);
      }
    }
  });
});

describe('code colours (no library, no markup injection)', () => {
  const join = (code: string, lang?: string) => highlightCode(code, lang).map((t) => t.text).join('');
  it('the tokens put together give back exactly the code', () => {
    const code = 'const a = "x"; // hi\nif (a) { return 42 }\n/* c */';
    expect(join(code, 'ts')).toBe(code);
    expect(join('def f(x):\n    return "s" + str(1)  # c', 'python')).toBe('def f(x):\n    return "s" + str(1)  # c');
    expect(join('{"a": [1, true, null]}', 'json')).toBe('{"a": [1, true, null]}');
    expect(join('echo "hi" && ls -la # c', 'bash')).toBe('echo "hi" && ls -la # c');
    expect(join('anything <b>html</b> & "quotes"', undefined)).toBe('anything <b>html</b> & "quotes"');
  });
  it('keywords, strings, comments and numbers get their own kind', () => {
    const kinds = Object.fromEntries(highlightCode('const n = 42; // c\nlet s = "x";', 'ts').filter((t) => t.kind !== 'plain').map((t) => [t.text, t.kind]));
    expect(kinds['const']).toBe('keyword');
    expect(kinds['42']).toBe('number');
    expect(kinds['// c']).toBe('comment');
    expect(kinds['"x"']).toBe('string');
  });
  it('a word that only contains a keyword is not a keyword; text inside a string is not a keyword', () => {
    const t = highlightCode('constant = "const"', 'ts');
    expect(t.some((x) => x.kind === 'keyword')).toBe(false);
    expect(t.find((x) => x.text === '"const"')!.kind).toBe('string');
  });
  it('an unterminated string or comment does not hang or throw, and keeps the text', () => {
    expect(join('let s = "abc', 'js')).toBe('let s = "abc');
    expect(join('/* never closed', 'js')).toBe('/* never closed');
  });
  it('a very long line is handled in linear time', () => {
    const big = 'x '.repeat(100_000);
    const t0 = Date.now();
    expect(join(big, 'ts')).toBe(big);
    expect(Date.now() - t0).toBeLessThan(1500);
  });
  it('language names are normalised; an unknown language is plain text', () => {
    expect(normalizeLang('TypeScript')).toBe('js');
    expect(normalizeLang('tsx')).toBe('js');
    expect(normalizeLang('py')).toBe('python');
    expect(normalizeLang('sh')).toBe('bash');
    expect(normalizeLang('brainfuck')).toBe('text');
    expect(normalizeLang(undefined)).toBe('text');
  });
});

describe('tables of the answer (GFM tables are cut out and drawn by us)', () => {
  const md = 'До таблицы\n\n| А | Б |\n| --- | :-: |\n| 1 | **2** |\n| 3 | 4 |\n\nПосле';
  it('text without a table is one piece, unchanged', () => {
    expect(splitMarkdownTables('просто **текст**\n\n- список')).toEqual([{ kind: 'md', text: 'просто **текст**\n\n- список' }]);
  });
  it('a table is split into head and rows; the text around it stays', () => {
    const parts = splitMarkdownTables(md);
    expect(parts.map((p) => p.kind)).toEqual(['md', 'table', 'md']);
    const t = parts[1] as { kind: 'table'; head: string[]; rows: string[][]; align: Array<'left' | 'center' | 'right' | undefined> };
    expect(t.head).toEqual(['А', 'Б']);
    expect(t.rows).toEqual([['1', '**2**'], ['3', '4']]);
    expect(t.align).toEqual([undefined, 'center']);
    expect((parts[0] as { text: string }).text).toContain('До таблицы');
    expect((parts[2] as { text: string }).text).toContain('После');
  });
  it('a table inside a code block is not a table', () => {
    const code = '```\n| a | b |\n| - | - |\n| 1 | 2 |\n```';
    expect(splitMarkdownTables(code)).toEqual([{ kind: 'md', text: code }]);
  });
  it('a line with a pipe but no separator row is not a table', () => {
    expect(splitMarkdownTables('a | b\nc | d').map((p) => p.kind)).toEqual(['md']);
  });
  it('rows longer or shorter than the head are padded or cut to the head', () => {
    const t = splitMarkdownTables('| a | b |\n|---|---|\n| 1 |\n| 1 | 2 | 3 |')[0] as { rows: string[][] };
    expect(t.rows).toEqual([['1', ''], ['1', '2']]);
  });
});

describe('scroll rules of the chat', () => {
  it('near the bottom means within the threshold', () => {
    expect(isNearBottom({ scrollHeight: 1000, scrollTop: 500, clientHeight: 450 }, 80)).toBe(true);
    expect(isNearBottom({ scrollHeight: 1000, scrollTop: 400, clientHeight: 450 }, 80)).toBe(false);
    expect(isNearBottom({ scrollHeight: 300, scrollTop: 0, clientHeight: 450 }, 80)).toBe(true);
  });
  it('the input grows with the text up to the limit and no further', () => {
    expect(clampComposerHeight({ scrollHeight: 24, lineHeight: 24, maxLines: 6, minLines: 1 })).toBe(24);
    expect(clampComposerHeight({ scrollHeight: 72, lineHeight: 24, maxLines: 6, minLines: 1 })).toBe(72);
    expect(clampComposerHeight({ scrollHeight: 900, lineHeight: 24, maxLines: 6, minLines: 1 })).toBe(144);
    expect(clampComposerHeight({ scrollHeight: 10, lineHeight: 24, maxLines: 6, minLines: 2 })).toBe(48);
  });
});

describe('the one-line tool summary under an answer', () => {
  it('says what was used, what failed and what was only requested', async () => {
    const { toolSummaryText } = await import('../src/app/renderer/texts.js');
    expect(toolSummaryText([{ tool: 'read_file', status: 'ok' }, { tool: 'read_file', status: 'ok' }])).toBe('использован read_file');
    expect(toolSummaryText([{ tool: 'write_file', status: 'not_run' }])).toBe('запрошен write_file, не выполнен');
    expect(toolSummaryText([{ tool: 'list_dir', status: 'ok' }, { tool: 'read_file', status: 'error' }])).toBe('использован list_dir · ошибка: read_file');
  });
});
