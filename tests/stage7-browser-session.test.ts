import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { installBrowserSession, type GuardedSession } from '../src/app/main/browser/session-guard.js';
import type { DriverHooks } from '../src/app/main/browser/browser-service.js';

function fakeSession() {
  const h: Record<string, any> = {};
  const session: GuardedSession = {
    webRequest: {
      onBeforeRequest: (l) => void (h['before'] = l),
      onBeforeRedirect: (l) => void (h['redirect'] = l),
      onHeadersReceived: (l) => void (h['headers'] = l),
      onResponseStarted: (l) => void (h['started'] = l),
    },
    setPermissionRequestHandler: (l) => void (h['permRequest'] = l),
    setPermissionCheckHandler: (l) => void (h['permCheck'] = l),
    setDevicePermissionHandler: (l) => void (h['device'] = l),
    on: (e, l) => void (h[e] = l),
  };
  return { session, h };
}

function setup(refuse: (url: string) => string | undefined = () => undefined) {
  const { session, h } = fakeSession();
  const blocked: Array<[string, string]> = [];
  const violations: string[] = [];
  const hooks: DriverHooks = {
    checkRequest: vi.fn(async (url: string) => refuse(url)),
    checkConnection: vi.fn((ip: string | undefined) => (ip === '10.0.0.1' ? 'internal' : undefined)),
    onBlocked: (host, reason) => void blocked.push([host, reason]),
  };
  installBrowserSession(session, hooks, { maxPageBytes: 1000, onViolation: (r) => void violations.push(r) });
  const request = (url: string, resourceType = 'mainFrame') => new Promise<{ cancel?: boolean }>((resolve) => h['before']({ url, resourceType }, resolve));
  return { h, hooks, blocked, violations, request };
}

describe('the session of the browser of Magnus', () => {
  it('every permission is refused: camera, microphone, location, notifications, clipboard, devices', () => {
    const { h } = setup();
    for (const p of ['media', 'geolocation', 'notifications', 'clipboard-read', 'clipboard-sanitized-write', 'midi', 'usb', 'hid', 'serial', 'idle-detection', 'display-capture']) {
      const cb = vi.fn();
      h['permRequest']({}, p, cb);
      expect(cb, p).toHaveBeenCalledWith(false);
    }
    expect(h['permCheck']()).toBe(false);
    expect(h['device']()).toBe(false);
  });
  it('downloads are cancelled and the page is stopped', () => {
    const { h, violations, blocked } = setup();
    const e = { preventDefault: vi.fn() };
    const item = { cancel: vi.fn() };
    h['will-download'](e, item);
    expect(e.preventDefault).toHaveBeenCalled();
    expect(item.cancel).toHaveBeenCalled();
    expect(violations).toEqual(['download']);
    expect(blocked).toEqual([['', 'download']]);
  });
  it('the page itself is only http and https; file, chrome, devtools, ftp, extensions are cancelled without asking anybody', async () => {
    const { request, hooks } = setup();
    for (const u of ['file:///C:/x', 'chrome://settings', 'devtools://devtools/x', 'ftp://example.com/', 'chrome-extension://abc/x', 'about:blank', 'view-source:https://example.com', 'javascript:1']) expect(await request(u), u).toEqual({ cancel: true });
    expect(hooks.checkRequest).not.toHaveBeenCalled();
    expect(await request('https://example.com/')).toEqual({});
  });
  it('the parts of a page (images, scripts, frames) are judged by the same rule; data and blob never leave the page', async () => {
    const { request, hooks } = setup((u) => (u.includes('127.0.0.1') ? 'internal' : undefined));
    expect(await request('http://127.0.0.1:8080/api', 'xhr')).toEqual({ cancel: true });
    expect(await request('https://cdn.example.com/a.js', 'script')).toEqual({});
    expect(await request('data:image/png;base64,AAAA', 'image')).toEqual({});
    expect(await request('blob:https://example.com/1', 'image')).toEqual({});
    expect(await request('wss://example.com/socket', 'webSocket')).toEqual({});
    expect(await request('file:///C:/secret.txt', 'image')).toEqual({ cancel: true });
    expect(hooks.checkRequest).toHaveBeenCalledTimes(3);
  });
  it('a refusal by the rules cancels the request, and a failing check cancels it too', async () => {
    const { h } = setup(() => 'internal');
    expect(await new Promise((r) => h['before']({ url: 'http://192.168.0.1/', resourceType: 'mainFrame' }, r))).toEqual({ cancel: true });
    const bad = setup();
    (bad.hooks.checkRequest as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('boom'));
    expect(await bad.request('https://example.com/')).toEqual({ cancel: true });
  });
  it('the address a connection really used: an internal one stops the page', () => {
    const { h, violations } = setup();
    h['started']({ url: 'https://example.com/', ip: '93.184.216.34' });
    expect(violations).toEqual([]);
    h['started']({ url: 'https://example.com/', ip: '10.0.0.1' });
    expect(violations).toEqual(['connection']);
  });
  it('a redirect to a scheme a page may not use stops the page', () => {
    const { h, violations } = setup();
    h['redirect']({ url: 'https://example.com/', redirectURL: 'https://example.org/' });
    expect(violations).toEqual([]);
    h['redirect']({ url: 'https://example.com/', redirectURL: 'file:///C:/x' });
    expect(violations).toEqual(['redirect']);
  });
  it('a response above the size limit is cancelled', () => {
    const { h, violations } = setup();
    const ok = vi.fn();
    h['headers']({ url: 'https://example.com/', responseHeaders: { 'Content-Length': ['900'] } }, ok);
    expect(ok).toHaveBeenCalledWith({});
    const big = vi.fn();
    h['headers']({ url: 'https://example.com/', responseHeaders: { 'content-length': ['5000'] } }, big);
    expect(big).toHaveBeenCalledWith({ cancel: true });
    expect(violations).toEqual(['size']);
  });
});

describe('the window of the browser (source rules)', () => {
  const src = readFileSync('src/app/main/browser/electron-driver.ts', 'utf8');
  it('is isolated: sandbox, context isolation, no Node, no preload, no dialogs, no dev tools', () => {
    for (const needle of ['contextIsolation: true', 'nodeIntegration: false', 'sandbox: true', 'webSecurity: true', 'disableDialogs: true', 'devTools: false', 'nodeIntegrationInSubFrames: false', 'webviewTag: false']) expect(src).toContain(needle);
    expect(src).not.toMatch(/preload\s*:/);
    expect(src).not.toMatch(/nodeIntegration:\s*true|sandbox:\s*false|contextIsolation:\s*false|webSecurity:\s*false/);
  });
  it('its session lives in memory only: a new name without "persist:" every time, wiped at the end', () => {
    expect(src).not.toContain('persist:');
    expect(src).toMatch(/magnus-browser-\$\{randomUUID\(\)\}/);
    expect(src).toContain('clearStorageData');
    expect(src).toContain('clearCache');
  });
  it('never uses the default session of the application (the owner\'s data) and never shows a window', () => {
    expect(src).not.toMatch(/defaultSession/);
    expect(src).toContain('show: false');
    expect(src).toContain('installBrowserSession');
  });
  it('pop-up windows are denied and the scripts of Magnus run in an isolated world', () => {
    expect(src).toContain("setWindowOpenHandler(() => ({ action: 'deny' }))");
    expect(src).toContain('executeJavaScriptInIsolatedWorld');
  });
});

describe('main/index.ts wires it without a way around the rules', () => {
  const index = readFileSync('src/app/main/index.ts', 'utf8');
  it('does not pass the test-only replacements of the address check', () => {
    expect(index).not.toMatch(/urlCheck\s*:/);
    expect(index).not.toMatch(/connectionCheck\s*:/);
  });
});
