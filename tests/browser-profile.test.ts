import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBrowserProfileService, LOGIN_URL_REFUSED } from '../src/app/main/browser/profile-service.js';
import { createProfileStore, type CookieRecord } from '../src/app/main/browser/profile-store.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'magnus-profile-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A made-up safeStorage: XOR with a byte, so a plain read of the file shows nothing readable. */
const crypto = (available = true) => ({
  isAvailable: () => available,
  encrypt: (s: string) => Buffer.from(Buffer.from(s, 'utf8').map((b) => b ^ 0x5a)),
  decrypt: (b: Buffer) => Buffer.from(b.map((x) => x ^ 0x5a)).toString('utf8'),
});
const cookie = (over: Partial<CookieRecord> = {}): CookieRecord => ({ name: 'sid', value: 'SECRET-COOKIE-VALUE', domain: '.example.com', path: '/', secure: true, httpOnly: true, expirationDate: Math.floor(Date.now() / 1000) + 3600, ...over });

describe('the encrypted store of the sign-ins', () => {
  it('nothing is on the disk until something is saved', () => {
    const store = createProfileStore({ dir, crypto: crypto() });
    expect(store.exists()).toBe(false);
    expect(store.load()).toEqual([]);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('saves encrypted: the file shows no cookie value, no domain and no name; it loads back', () => {
    const store = createProfileStore({ dir, crypto: crypto() });
    store.save([cookie(), cookie({ name: 'token', value: 'ANOTHER-SECRET', domain: 'chat.example.org' })]);
    expect(store.exists()).toBe(true);
    const raw = readFileSync(join(dir, 'browser-profile.bin'));
    for (const word of ['SECRET-COOKIE-VALUE', 'ANOTHER-SECRET', 'example.com', 'sid', 'token']) expect(raw.includes(Buffer.from(word)), word).toBe(false);
    expect(store.load().map((c) => c.value)).toEqual(['SECRET-COOKIE-VALUE', 'ANOTHER-SECRET']);
  });

  it('without the system encryption nothing is written at all', () => {
    const store = createProfileStore({ dir, crypto: crypto(false) });
    expect(() => store.save([cookie()])).toThrow(/шифров/i);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('a damaged or foreign file is ignored, not trusted', () => {
    writeFileSync(join(dir, 'browser-profile.bin'), Buffer.from('not encrypted at all'));
    expect(createProfileStore({ dir, crypto: crypto() }).load()).toEqual([]);
    writeFileSync(join(dir, 'browser-profile.bin'), crypto().encrypt('{"cookies": "no"}'));
    expect(createProfileStore({ dir, crypto: crypto() }).load()).toEqual([]);
  });

  it('keeps only valid, unexpired cookies of reasonable size and number', () => {
    const store = createProfileStore({ dir, crypto: crypto() });
    store.save([
      cookie(),
      cookie({ name: 'old', expirationDate: 1 }),
      cookie({ name: 'huge', value: 'x'.repeat(10_000) }),
      { name: '', value: 'x', domain: 'a.com', path: '/', secure: true, httpOnly: false } as CookieRecord,
      { name: 'weird', value: 'x', domain: 'bad domain!', path: '/', secure: true, httpOnly: false } as CookieRecord,
      ...Array.from({ length: 3000 }, (_, i) => cookie({ name: `c${i}`, value: 'v' })),
    ]);
    const loaded = store.load();
    expect(loaded.some((c) => c.name === 'old' || c.name === 'huge' || c.name === '' || c.name === 'weird')).toBe(false);
    expect(loaded.length).toBeLessThanOrEqual(2000);
  });

  it('clear removes the file for good, and nothing else in the folder is touched', () => {
    mkdirSync(join(dir, 'keep'));
    writeFileSync(join(dir, 'other.txt'), 'x');
    const store = createProfileStore({ dir, crypto: crypto() });
    store.save([cookie()]);
    store.clear();
    expect(store.exists()).toBe(false);
    expect(existsSync(join(dir, 'other.txt'))).toBe(true);
    expect(existsSync(join(dir, 'keep'))).toBe(true);
    expect(readdirSync(dir).filter((f) => f.includes('profile'))).toEqual([]);
  });
});

describe('the service of the sign-ins', () => {
  let level: 1 | 2 | 3;
  let stopped: boolean;
  let saved: Map<string, string>;
  let journal: Array<{ tool: string; args: any }>;
  let jar: CookieRecord[];
  let opened: string[];
  const ses = () => ({
    cookies: {
      get: async () => [...jar],
      set: async (c: CookieRecord) => void jar.push(c),
    },
    clearStorageData: vi.fn(async () => {
      jar.length = 0;
    }),
  });
  const make = (over: { crypto?: ReturnType<typeof crypto> } = {}) => {
    const session = ses();
    const store = createProfileStore({ dir, crypto: over.crypto ?? crypto() });
    const svc = createBrowserProfileService({
      settings: { getRaw: async (k) => saved.get(k), setRaw: async (k, v) => void saved.set(k, v) },
      actionLog: { append: (e) => void journal.push(e as never) },
      store,
      session: () => session as never,
      level: () => level,
      isStopped: () => stopped,
      openLoginWindow: async (url) => void opened.push(url),
      resolve: async () => ['93.184.216.34'],
      onChange: vi.fn(),
    });
    return { svc, store, session };
  };
  beforeEach(() => {
    level = 3;
    stopped = false;
    saved = new Map();
    journal = [];
    jar = [];
    opened = [];
  });

  it('is OFF by default, and while it is off no profile exists and the agent gets the ordinary session', async () => {
    const { svc, store } = make();
    await svc.load();
    expect(await svc.state()).toMatchObject({ enabled: false, hasData: false });
    expect(svc.useProfile()).toBe(false);
    await svc.beginUse();
    await svc.endUse();
    expect(store.exists()).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('cannot be turned on without level 3, without the warning accepted, or while stopped', async () => {
    const { svc } = make();
    await svc.load();
    level = 2;
    await expect(svc.setEnabled(true, true)).rejects.toThrow(/уровн/i);
    level = 3;
    await expect(svc.setEnabled(true, false)).rejects.toThrow(/предупрежд/i);
    stopped = true;
    await expect(svc.setEnabled(true, true)).rejects.toThrow(/остановлено/i);
    expect((await svc.state()).enabled).toBe(false);
  });

  it('cannot be turned on when the system encryption is missing', async () => {
    const { svc } = make({ crypto: crypto(false) });
    await svc.load();
    await expect(svc.setEnabled(true, true)).rejects.toThrow(/шифров/i);
  });

  it('turned on at level 3 with the warning accepted; saved, journaled without anything secret', async () => {
    const { svc } = make();
    await svc.load();
    await svc.setEnabled(true, true);
    expect((await svc.state()).enabled).toBe(true);
    expect(saved.get('browser_remember_logins')).toBe('true');
    expect(journal.at(-1)).toMatchObject({ tool: 'setting:browser_remember_logins', args: { value: true } });
    expect(JSON.stringify(journal)).not.toMatch(/cookie|SECRET/i);
  });

  it('the profile is used only while level 3 is on; below it the agent gets the ordinary session', async () => {
    const { svc } = make();
    await svc.load();
    await svc.setEnabled(true, true);
    expect(svc.useProfile()).toBe(true);
    level = 2;
    expect(svc.useProfile()).toBe(false);
    level = 1;
    expect(svc.useProfile()).toBe(false);
  });

  it('what the owner signed in with is saved encrypted at the end of use and comes back at the next start', async () => {
    const { svc, store } = make();
    await svc.load();
    await svc.setEnabled(true, true);
    await svc.beginUse();
    jar.push(cookie());
    await svc.endUse();
    expect(store.exists()).toBe(true);
    jar.length = 0;
    const second = make();
    await second.svc.load();
    await second.svc.beginUse();
    expect(jar.map((c) => c.value)).toEqual(['SECRET-COOKIE-VALUE']);
  });

  it('"Выйти из всех сервисов" wipes the file and the session, and the file is really gone', async () => {
    const { svc, store, session } = make();
    await svc.load();
    await svc.setEnabled(true, true);
    jar.push(cookie());
    await svc.endUse();
    expect(store.exists()).toBe(true);
    await svc.clear();
    expect(store.exists()).toBe(false);
    expect(jar).toEqual([]);
    expect(session.clearStorageData).toHaveBeenCalled();
    expect((await svc.state()).hasData).toBe(false);
    expect(journal.at(-1)).toMatchObject({ tool: 'browser_profile:clear' });
  });

  it('turning it off stops using it; the signed-in data stays encrypted until cleared and is not loaded', async () => {
    const { svc } = make();
    await svc.load();
    await svc.setEnabled(true, true);
    jar.push(cookie());
    await svc.endUse();
    await svc.setEnabled(false, false);
    expect(svc.useProfile()).toBe(false);
    jar.length = 0;
    await svc.beginUse();
    expect(jar).toEqual([]);
  });

  it('the sign-in window: only when on, at level 3, for a public https address, nothing typed by the agent', async () => {
    const { svc } = make();
    await svc.load();
    await expect(svc.openLogin('https://example.com/login')).rejects.toThrow(/включит/i);
    await svc.setEnabled(true, true);
    await svc.openLogin('https://example.com/login');
    expect(opened).toEqual(['https://example.com/login']);
    expect(journal.at(-1)).toMatchObject({ tool: 'browser_profile:login_window', args: { host: 'example.com' } });
    expect(JSON.stringify(journal.at(-1))).not.toContain('/login');
    level = 2;
    await expect(svc.openLogin('https://example.com/login')).rejects.toThrow(/уровн/i);
  });

  it.each(['http://example.com', 'ftp://example.com', 'file:///C:/x', 'https://user:pw@example.com', 'https://localhost/', 'https://192.168.1.1/', 'javascript:alert(1)', 'example.com', ''])('refuses the address %s', async (url) => {
    const { svc } = make();
    await svc.load();
    await svc.setEnabled(true, true);
    await expect(svc.openLogin(url)).rejects.toThrow(LOGIN_URL_REFUSED);
    expect(opened).toEqual([]);
  });

  it('an address that resolves to an internal one is refused', async () => {
    const session = ses();
    const svc = createBrowserProfileService({
      settings: { getRaw: async (k) => saved.get(k), setRaw: async (k, v) => void saved.set(k, v) },
      actionLog: { append: (e) => void journal.push(e as never) },
      store: createProfileStore({ dir, crypto: crypto() }),
      session: () => session as never,
      level: () => level,
      isStopped: () => stopped,
      openLoginWindow: async (url) => void opened.push(url),
      resolve: async () => ['10.0.0.5'],
      onChange: vi.fn(),
    });
    await svc.load();
    await svc.setEnabled(true, true);
    await expect(svc.openLogin('https://intranet.example.com/')).rejects.toThrow(LOGIN_URL_REFUSED);
  });

  it('the level dropping, the kill switch and a restart end the use and drop the session from memory', async () => {
    const { svc, session } = make();
    await svc.load();
    await svc.setEnabled(true, true);
    jar.push(cookie());
    await svc.endUse();
    await svc.levelDropped();
    level = 1; // a restart always starts at level 1
    expect(session.clearStorageData).toHaveBeenCalled();
    expect(jar).toEqual([]);
    const restarted = make();
    await restarted.svc.load();
    expect(restarted.svc.useProfile()).toBe(false);
  });
});
