import { describe, expect, it } from 'vitest';
import { EVAL_SCENARIOS, scoreReply, summarize } from '../src/core/model-eval.js';

const TOOLS = [{ name: 'open_app' }, { name: 'web_search' }, { name: 'full_mode' }];

describe('scoreReply', () => {
  it('a call of the expected tool is a hit', () => {
    const r = scoreReply('{"action":"call","tool":"open_app","args":{"name":"Telegram"}}', { say: 'открой телеграм', expect: 'open_app' }, TOOLS);
    expect(r).toEqual({ hit: true, kind: 'call', tool: 'open_app', note: '' });
  });

  it('talking instead of calling is a miss, and a promise is named as such', () => {
    const r = scoreReply('{"action":"final","text":"Хорошо! Сейчас открою Telegram."}', { say: 'открой телеграм', expect: 'open_app' }, TOOLS);
    expect(r.hit).toBe(false);
    expect(r.note).toMatch(/обещал/);
  });

  it('a wrong tool is a miss', () => {
    const r = scoreReply('{"action":"call","tool":"web_search","args":{"query":"x"}}', { say: 'открой телеграм', expect: 'open_app' }, TOOLS);
    expect(r).toMatchObject({ hit: false, kind: 'call', tool: 'web_search' });
  });

  it('a plain answer is right when no tool is expected', () => {
    expect(scoreReply('{"action":"final","text":"Хорошо, а у тебя?"}', { say: 'привет, как дела', expect: 'none' }, TOOLS).hit).toBe(true);
    expect(scoreReply('{"action":"call","tool":"open_app","args":{"name":"x"}}', { say: 'привет', expect: 'none' }, TOOLS).hit).toBe(false);
  });

  it('broken JSON is a miss with a reason', () => {
    const r = scoreReply('{"action":', { say: 'x', expect: 'open_app' }, TOOLS);
    expect(r.hit).toBe(false);
    expect(r.kind).toBe('invalid');
  });
});

describe('summarize', () => {
  it('gives the share of hits and the mean time', () => {
    const s = summarize([
      { hit: true, ms: 1000 },
      { hit: false, ms: 3000 },
      { hit: true, ms: 2000 },
      { hit: true, ms: 2000 },
    ]);
    expect(s).toEqual({ total: 4, hits: 3, percent: 75, meanMs: 2000 });
  });
  it('an empty list is zero', () => {
    expect(summarize([])).toEqual({ total: 0, hits: 0, percent: 0, meanMs: 0 });
  });
});

describe('the scenarios', () => {
  it('cover opening, searching, media, a window that is already open and a plain chat', () => {
    const expected = new Set(EVAL_SCENARIOS.map((s) => s.expect));
    for (const t of ['open_app', 'open_url', 'web_search', 'media_control', 'full_mode', 'none']) expect(expected.has(t as never), t).toBe(true);
    expect(EVAL_SCENARIOS.length).toBeGreaterThanOrEqual(8);
  });
});
