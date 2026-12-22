import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AccessDeniedError, applyDeadline, authorizePath, taintKey, type AccessPolicy, type RunAccess } from '../src/security/access-policy.js';
import { defaultZoneConfig } from '../src/security/zones.js';
import { filterSecrets, hashSecret, isSecretFile, SECRET_HIDDEN } from '../src/security/secret-filter.js';
import { LEVEL3_CONSENT_TEXT } from '../src/app/shared/access.js';
import { createFileTools } from '../src/mastra/tools.js';
import type { FileOpsContext } from '../src/security/file-ops.js';
import { createAccessHolder } from '../src/app/agent/run-access.js';

let dir: string;
let project: string;
let outside: string;
beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'magnus-a0-'));
  project = path.join(dir, 'app');
  outside = path.join(dir, 'home');
  mkdirSync(path.join(project, 'sandbox'), { recursive: true });
  mkdirSync(path.join(project, 'data'), { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(path.join(outside, 'note.txt'), 'hello');
  writeFileSync(path.join(outside, 'creds.txt'), 'api_key=abcdefgh12345678 and text');
  writeFileSync(path.join(outside, 'credentials'), 'whatever');
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const policy = (a: Partial<RunAccess>): AccessPolicy => ({ level: 3, folders: [], localOnly: false, unlimited: true, ...a, zones: defaultZoneConfig(project, {}), docsRoots: [] });

describe('A0: what a cloud run may read', () => {
  it('below level 3 the cloud sees no file outside the sandbox, even with the flag', () => {
    const p = policy({ level: 2, folders: [outside], cloudFiles: true });
    expect(() => authorizePath(path.join(outside, 'note.txt'), 'read', p)).toThrow(AccessDeniedError);
    try {
      authorizePath(path.join(outside, 'note.txt'), 'read', p);
    } catch (e) {
      expect((e as AccessDeniedError).category).toBe('cloud_run');
    }
  });
  it('at level 3 without the flag the cloud is refused', () => {
    expect(() => authorizePath(path.join(outside, 'note.txt'), 'read', policy({}))).toThrow(AccessDeniedError);
  });
  it('at level 3 with the flag the cloud reads', () => {
    expect(authorizePath(path.join(outside, 'note.txt'), 'read', policy({ cloudFiles: true })).zone).toBe('outside');
  });
  it('the hard boundaries stay closed for the cloud at level 3', () => {
    expect(() => authorizePath(path.join(project, 'data', 'state.db'), 'read', policy({ cloudFiles: true }))).toThrow(AccessDeniedError);
    expect(() => authorizePath(path.join(outside, 'AppData', 'Roaming', 'Microsoft', 'Credentials', 'x'), 'read', policy({ cloudFiles: true }))).toThrow(AccessDeniedError);
    expect(() => authorizePath(`${outside}\\..\\app\\data\\state.db`, 'read', policy({ cloudFiles: true }))).toThrow(AccessDeniedError);
  });
  it('a file marked «только Приватно» stays closed to the cloud', () => {
    const real = path.join(outside, 'note.txt');
    const p = policy({ cloudFiles: true, tainted: [taintKey(real)] });
    try {
      authorizePath(real, 'read', p);
      expect.unreachable();
    } catch (e) {
      expect((e as AccessDeniedError).category).toBe('tainted');
    }
  });
  it('dropping the level removes the flag: the deadline check and the holder', () => {
    expect(applyDeadline({ level: 2, folders: [], localOnly: false, cloudFiles: true }, 1).cloudFiles).toBeUndefined();
    expect(applyDeadline({ level: 3, folders: [], localOnly: false, until: 5, cloudFiles: true }, 10).cloudFiles).toBeUndefined();
    const holder = createAccessHolder();
    holder.begin({ level: 3, folders: [], unlimited: true, cloudFiles: true }, { private: false }, { available: () => [{ kind: 'cloud' }] });
    expect(holder.get().cloudFiles).toBe(true);
    holder.update({ level: 1, folders: [] });
    expect(holder.get().cloudFiles).toBeUndefined();
  });
  it('a level below 3 in the message never brings the flag in', () => {
    const holder = createAccessHolder();
    holder.begin({ level: 2, folders: [], cloudFiles: true }, { private: false }, { available: () => [{ kind: 'cloud' }] });
    expect(holder.get().cloudFiles).toBeUndefined();
  });
  it('the consent text of level 3 says that the cloud models see the files', () => {
    expect(LEVEL3_CONSENT_TEXT).toContain('содержимое файлов и результаты инструментов отправляются облачным моделям (Gemini, Groq и др.)');
  });
});

describe('A0: the filter of secrets', () => {
  it.each([
    ['api_key=abcdefgh12345678', 'abcdefgh12345678'],
    ['password: hunter2hunter2', 'hunter2hunter2'],
    ['пароль = супер-секрет-1', 'супер-секрет-1'],
    ['Authorization: Bearer abcdefghij0123456789', 'abcdefghij0123456789'],
    ['AIzaSyA1234567890abcdefghijklmnopqrstuv', 'AIzaSyA1234567890'],
    ['gsk_abcdefghijklmnopqrstuvwxyz0123', 'gsk_abcdefghij'],
    ['sk-abcdefghijklmnopqrstuvwxyz0123', 'sk-abcdefghij'],
    ['ghp_abcdefghijklmnopqrstuvwxyz012345', 'ghp_abcdefghij'],
    ['https://user:p4ssw0rd@proxy.example:8080', 'p4ssw0rd'],
    ['-----BEGIN RSA PRIVATE KEY-----\nMIIEabc\n-----END RSA PRIVATE KEY-----', 'MIIEabc'],
    ['eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop', 'eyJzdWIi'],
    ['GITHUB_TOKEN=abc123def456', 'abc123def456'],
  ])('cuts %s', (text, leak) => {
    const out = filterSecrets(text);
    expect(out).not.toContain(leak);
    expect(out).toContain(SECRET_HIDDEN);
  });
  it('leaves ordinary text, paths and hashes of commits alone', () => {
    const plain = 'Сборка прошла: C:\\MAGNUS-WORK\\mod\\build.gradle, commit 3f2a9c1d8e7b6a5f4c3d2e1f0a9b8c7d6e5f4a3b, token count 12.';
    expect(filterSecrets(plain)).toBe(plain);
  });
  it('cuts a value the app knows only by its hash (the agent process has no real keys)', () => {
    const key = 'Zx9-unusualValue_77';
    const out = filterSecrets(`the key is ${key} here`, { knownHashes: new Set([hashSecret(key)]) });
    expect(out).not.toContain(key);
    expect(out).toContain(SECRET_HIDDEN);
  });
  it.each(['.env', '.env.local', 'id_rsa', 'id_ed25519.pub', 'server.pem', 'my.key', 'credentials', 'credentials.json', 'secrets.yaml', 'wallet.dat', 'wallet.json', 'seed.txt', 'Login Data', 'logins.json', 'x.kdbx'])('%s is a secret file', (name) => {
    expect(isSecretFile(`C:\\work\\${name}`)).toBe(true);
  });
  it.each(['readme.md', 'seed.ts', 'build.gradle', 'keyboard.txt', 'walletless.md', '.gitignore'])('%s is not', (name) => {
    expect(isSecretFile(`C:\\work\\${name}`)).toBe(false);
  });
});

describe('A0: read_file for a cloud run', () => {
  const ctxOf = (access: RunAccess): FileOpsContext => ({ readRoots: [path.join(project, 'sandbox')], writeRoot: path.join(project, 'sandbox'), backupDir: path.join(project, 'logs'), flags: { readFiles: true, writeFiles: true }, zones: defaultZoneConfig(project, {}), access: () => access, now: () => new Date() });
  const read = (access: RunAccess, p: string) => (createFileTools(ctxOf(access), { append: () => undefined }).read_file as unknown as { execute: (i: { path: string }, c: unknown) => Promise<{ content: string }> }).execute({ path: p }, {});

  it('the content goes out with the secrets cut', async () => {
    const out = await read({ level: 3, folders: [], localOnly: false, unlimited: true, cloudFiles: true }, path.join(outside, 'creds.txt'));
    expect(out.content).not.toContain('abcdefgh12345678');
    expect(out.content).toContain(SECRET_HIDDEN);
  });
  it('a secret file is not given to the cloud at all', async () => {
    await expect(read({ level: 3, folders: [], localOnly: false, unlimited: true, cloudFiles: true }, path.join(outside, 'credentials'))).rejects.toThrow(/секрет скрыт/);
  });
  it('a local-only run keeps the plain content', async () => {
    const out = await read({ level: 3, folders: [], localOnly: true, unlimited: true }, path.join(outside, 'creds.txt'));
    expect(out.content).toContain('abcdefgh12345678');
  });
});
