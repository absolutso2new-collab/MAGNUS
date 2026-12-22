import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const src = (name: string) => readFileSync(path.resolve('src/app/renderer', name), 'utf8');

describe('UI v2 stage 3: the chat screen', () => {
  it('the example texts ask only for what the tools can do (files in the sandbox, code in the answer), not for a search or a download', () => {
    expect(src('components/EmptyChat.tsx')).not.toMatch(/интернет|поиск|скачай|web|http/i);
  });
  it('the examples never call the bridge: they only hand text to the input', () => {
    const q = src('components/EmptyChat.tsx');
    expect(q).not.toMatch(/bridge|sendMessage|send\(/);
  });
  it('the model badge comes from the saved answers, not from a constant', () => {
    expect(src('App.tsx')).toMatch(/m\.provider/);
    expect(src('App.tsx')).not.toMatch(/GPT-4o/);
  });
});
