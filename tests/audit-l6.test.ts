import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { removeStaleRunStorage } from '../src/app/agent/run-storage.js';
import { loadConfig } from '../src/config/providers.js';
import { createFileTools } from '../src/mastra/tools.js';
import { buildSystemPrompt, type PromptFacts } from '../src/mastra/system-prompt.js';

// Audit L6: personal paths in cloud requests, a "local" model that is not local, leftovers of runs on disk.

const profile = join(tmpdir(), 'fake-profile-user');
const facts = (over: Partial<PromptFacts> = {}): PromptFacts => ({
  models: [{ provider: 'gemini', model: 'gemini-flash-lite-latest' }],
  permissions: { readFiles: true, writeFiles: true },
  access: { level: 1, folders: [], localOnly: false },
  sandboxDir: join(profile, 'MAGNUS', 'sandbox'),
  docsDir: join(profile, 'MAGNUS', 'docs'),
  nowMs: 1_000_000,
  profileDir: profile,
  ...over,
});

describe('L6: a cloud request does not carry paths inside the user profile', () => {
  it('cloud run, folders under the profile: the profile path (and the user name in it) is not in the prompt', () => {
    const t = buildSystemPrompt(facts());
    expect(t).not.toContain(profile);
    expect(t).not.toContain('fake-profile-user');
    expect(t).toMatch(/relative paths/i);
  });
  it('a local-only run still gets the real paths', () => {
    const t = buildSystemPrompt(facts({ access: { level: 1, folders: [], localOnly: true } }));
    expect(t).toContain(join(profile, 'MAGNUS', 'sandbox'));
  });
  it('folders outside the profile are shown in a cloud run, as before', () => {
    const t = buildSystemPrompt(facts({ sandboxDir: 'C:\\MAGNUS\\sandbox', docsDir: 'C:\\MAGNUS\\docs' }));
    expect(t).toContain('C:\\MAGNUS\\sandbox');
    expect(t).toContain('C:\\MAGNUS\\docs');
  });
  it('the read_file tool description (sent to the model) does not name folders under the profile either', () => {
    const home = homedir();
    const tools = createFileTools(
      { readRoots: [join(home, 'MAGNUS', 'sandbox'), join(home, 'MAGNUS', 'docs')], writeRoot: join(home, 'MAGNUS', 'sandbox'), backupDir: join(home, 'b'), flags: { readFiles: true, writeFiles: true }, now: () => new Date() },
      { append: () => undefined },
    );
    expect((tools.read_file as any).description).not.toContain(home);
  });
  it('...and names them when they are elsewhere', () => {
    const tools = createFileTools(
      { readRoots: ['C:\\MAGNUS\\sandbox', 'C:\\MAGNUS\\docs'], writeRoot: 'C:\\MAGNUS\\sandbox', backupDir: 'C:\\MAGNUS\\b', flags: { readFiles: true, writeFiles: true }, now: () => new Date() },
      { append: () => undefined },
    );
    expect((tools.read_file as any).description).toContain('C:\\MAGNUS\\docs');
  });
});

describe('L6: OLLAMA_HOST must be this computer', () => {
  const host = (h: string) => () => loadConfig({ OLLAMA_HOST: h }, 'C:\\MAGNUS');
  for (const ok of ['http://127.0.0.1:11434', 'http://localhost:11434', 'http://[::1]:11434', 'http://0.0.0.0:11434', '127.0.0.1:11434', 'http://127.0.0.2:11434']) {
    it(`accepts ${ok}`, () => expect(host(ok)).not.toThrow());
  }
  for (const bad of ['http://192.168.1.5:11434', 'http://example.com:11434', 'http://localhost.evil.example:11434', 'https://my-server.lan', 'http://127.0.0.1.evil.example', 'http://user@evil.example:11434']) {
    it(`refuses ${bad}`, () => expect(host(bad)).toThrow(/OLLAMA_HOST/));
  }
  it('the default is fine', () => expect(() => loadConfig({}, 'C:\\MAGNUS')).not.toThrow());
});

describe('L6: leftovers of runs in data\\agent-runs.db', () => {
  let dir: string;
  beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'magnus-runs-'))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  it('removes the run storage files (a run never survives a restart) and leaves the other files', () => {
    for (const f of ['agent-runs.db', 'agent-runs.db-wal', 'agent-runs.db-shm', 'agent-runs.db-journal', 'state.db']) writeFileSync(join(dir, f), 'x');
    mkdirSync(join(dir, 'agent-runs.db-dir'));
    expect(removeStaleRunStorage(dir)).toBe(4);
    for (const f of ['agent-runs.db', 'agent-runs.db-wal', 'agent-runs.db-shm', 'agent-runs.db-journal']) expect(existsSync(join(dir, f))).toBe(false);
    expect(existsSync(join(dir, 'state.db'))).toBe(true);
    expect(existsSync(join(dir, 'agent-runs.db-dir'))).toBe(true);
  });
  it('a missing folder is fine', () => {
    expect(removeStaleRunStorage(join(dir, 'nope'))).toBe(0);
  });
});
