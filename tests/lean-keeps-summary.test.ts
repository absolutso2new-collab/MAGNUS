import { describe, expect, it } from 'vitest';
import { sliceLeanMessages } from '../src/app/agent/runner.js';
import { COMPACT_MARK, summaryForModel } from '../src/app/shared/compact.js';

const m = (role: 'user' | 'assistant', content: string) => ({ role, content });

describe('the short first step keeps the summary of a compressed dialog', () => {
  it('the summary stays first, then the last messages, the current request last', () => {
    const summary = m('user', summaryForModel(`${COMPACT_MARK}\nВладелец открыл ютуб.`));
    const many = Array.from({ length: 10 }, (_, i) => m(i % 2 === 0 ? 'user' : 'assistant', `сообщение ${i}`));
    const out = sliceLeanMessages([summary, ...many, m('user', 'текущий запрос')]);
    expect(out[0]).toEqual(summary);
    expect(out.at(-1)!.content).toBe('текущий запрос');
    expect(out.length).toBeLessThanOrEqual(6);
    expect(out[1]!.role).toBe('user');
  });

  it('without a summary the old rule holds: the last five, starting with the owner', () => {
    const many = Array.from({ length: 9 }, (_, i) => m(i % 2 === 0 ? 'user' : 'assistant', `m${i}`));
    const out = sliceLeanMessages(many);
    expect(out.length).toBeLessThanOrEqual(5);
    expect(out[0]!.role).toBe('user');
  });
});
