import { existsSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { writeAtomic } from '../../../security/atomic-write.js';

/** One cookie as it is kept. Nothing else about a page is stored. */
export interface CookieRecord {
  name: string;
  value: string;
  domain: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  /** Seconds since 1970. Missing = a session cookie. */
  expirationDate?: number;
  sameSite?: 'unspecified' | 'no_restriction' | 'lax' | 'strict';
}

/** The encryption of the system (Electron safeStorage: DPAPI on Windows). Made up in tests. */
export interface ProfileCrypto {
  isAvailable(): boolean;
  encrypt(text: string): Buffer;
  decrypt(data: Buffer): string;
}

const FILE = 'browser-profile.bin';
const MAX_COOKIES = 2000;
const MAX_VALUE = 4096;
const DOMAIN = /^\.?[A-Za-z0-9.-]{1,253}$/;
const SESSION_COOKIE_DAYS = 30;

const valid = (c: unknown, nowSec: number): c is CookieRecord => {
  if (c === null || typeof c !== 'object') return false;
  const o = c as Record<string, unknown>;
  if (typeof o['name'] !== 'string' || o['name'] === '' || o['name'].length > 200 || /[\u0000-\u001f\s;=]/.test(o['name'])) return false;
  if (typeof o['value'] !== 'string' || o['value'].length > MAX_VALUE) return false;
  if (typeof o['domain'] !== 'string' || !DOMAIN.test(o['domain'])) return false;
  if (typeof o['path'] !== 'string' || !o['path'].startsWith('/') || o['path'].length > 512) return false;
  if (typeof o['secure'] !== 'boolean' || typeof o['httpOnly'] !== 'boolean') return false;
  if (o['expirationDate'] !== undefined && (typeof o['expirationDate'] !== 'number' || !Number.isFinite(o['expirationDate']) || o['expirationDate'] <= nowSec)) return false;
  return true;
};

/**
 * The sign-ins of the browser of Magnus: the cookies the owner got by signing in by hand, encrypted with the system key
 * (DPAPI) and kept in one file in the data folder of the app. No encryption available = nothing is written. A damaged or
 * foreign file reads as empty. Nothing here is ever logged; the cookies are not copied from any browser of the owner.
 */
export function createProfileStore(deps: { dir: string; crypto: ProfileCrypto; now?: () => number }) {
  const file = path.join(deps.dir, FILE);
  const nowSec = () => Math.floor((deps.now ?? Date.now)() / 1000);
  return {
    exists: (): boolean => existsSync(file),
    /** The system encryption is there. Without it nothing is stored. */
    available: (): boolean => deps.crypto.isAvailable(),
    save(cookies: readonly CookieRecord[]): void {
      if (!deps.crypto.isAvailable()) throw new Error('Системное шифрование (DPAPI) недоступно: входы не сохраняются.');
      const keep = cookies
        .filter((c) => valid(c, nowSec()))
        .slice(0, MAX_COOKIES)
        .map((c) => ({ name: c.name, value: c.value, domain: c.domain, path: c.path, secure: c.secure, httpOnly: c.httpOnly, ...(c.expirationDate !== undefined ? { expirationDate: c.expirationDate } : {}), ...(c.sameSite !== undefined ? { sameSite: c.sameSite } : {}) }));
      writeAtomic(file, deps.crypto.encrypt(JSON.stringify({ v: 1, cookies: keep })).toString('base64'));
    },
    load(): CookieRecord[] {
      if (!existsSync(file) || !deps.crypto.isAvailable()) return [];
      try {
        const data = JSON.parse(deps.crypto.decrypt(Buffer.from(readFileSync(file, 'utf8'), 'base64'))) as { v?: unknown; cookies?: unknown };
        if (data.v !== 1 || !Array.isArray(data.cookies)) return [];
        return data.cookies.filter((c) => valid(c, nowSec())).slice(0, MAX_COOKIES) as CookieRecord[];
      } catch {
        return [];
      }
    },
    /** Overwrites the file with zeros and removes it. */
    clear(): void {
      if (!existsSync(file)) return;
      try {
        writeFileSync(file, Buffer.alloc(Math.max(1, statSync(file).size)));
      } catch {
        // removing below is what counts
      }
      unlinkSync(file);
    },
  };
}

export const sessionCookieExpiry = (nowMs: number): number => Math.floor(nowMs / 1000) + SESSION_COOKIE_DAYS * 86_400;
export type ProfileStore = ReturnType<typeof createProfileStore>;
