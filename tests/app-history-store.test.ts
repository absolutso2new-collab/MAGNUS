import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openHistoryStore, type HistoryStore } from '../src/app/main/history-store.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

let p: TmpProject;
let store: HistoryStore;
const url = () => `file:${join(p.root, 'data', 'state.db').replace(/\\/g, '/')}`;
const SECRET = 'AIzaSyD-FAKE-gemini-key-1234567890abcdef';

beforeEach(async () => {
  p = makeTmpProject();
  store = await openHistoryStore({ url: url(), secrets: () => [SECRET, 'proxyuser:S3cretPw@10.0.0.5:8080'] });
});
afterEach(async () => {
  await store.close();
  try {
    p.cleanup();
  } catch {
    // libsql keeps the file handle until garbage collection on Windows: a leftover temp folder is harmless
  }
});

describe('history store', () => {
  it('saves and returns messages with every field', async () => {
    const m = await store.add({
      role: 'assistant',
      text: 'привет',
      private: true,
      status: 'ok',
      provider: 'ollama',
      model: 'qwen',
      fallbacks: [{ provider: 'gemini', reason: 'location' }],
    });
    expect(m.id).toBeGreaterThan(0);
    const [back] = await store.list({ limit: 10 });
    expect(back).toMatchObject({ role: 'assistant', text: 'привет', private: true, status: 'ok', provider: 'ollama', model: 'qwen', fallbacks: [{ provider: 'gemini', reason: 'location' }] });
  });

  it('lists oldest-first within a page, and pages backwards with "before"', async () => {
    for (let i = 1; i <= 5; i++) await store.add({ role: 'user', text: `m${i}`, private: false, status: 'ok' });
    const last2 = await store.list({ limit: 2 });
    expect(last2.map((m) => m.text)).toEqual(['m4', 'm5']);
    const prev = await store.list({ limit: 2, before: last2[0]!.id });
    expect(prev.map((m) => m.text)).toEqual(['m2', 'm3']);
  });

  it('survives a reopen (history is on disk)', async () => {
    await store.add({ role: 'user', text: 'останусь', private: false, status: 'ok' });
    await store.close();
    store = await openHistoryStore({ url: url(), secrets: () => [] });
    expect((await store.list({ limit: 5 })).map((m) => m.text)).toEqual(['останусь']);
  });

  it('never writes secrets: keys and the proxy address are scrubbed from text, model names and notes', async () => {
    await store.add({
      role: 'user',
      text: `мой ключ ${SECRET} и прокси http://proxyuser:S3cretPw@10.0.0.5:8080`,
      private: false,
      status: 'error',
      provider: 'gemini',
      fallbacks: [{ provider: 'gemini', reason: `failed with ${SECRET}` }],
    });
    const [m] = await store.list({ limit: 1 });
    const dump = JSON.stringify(m);
    expect(dump).not.toContain(SECRET);
    expect(dump).not.toContain('S3cretPw');
    expect(dump).not.toContain('10.0.0.5');
  });

  it('keeps the private flag exactly', async () => {
    await store.add({ role: 'user', text: 'a', private: true, status: 'ok' });
    await store.add({ role: 'user', text: 'b', private: false, status: 'ok' });
    expect((await store.list({ limit: 5 })).map((m) => m.private)).toEqual([true, false]);
  });
});
