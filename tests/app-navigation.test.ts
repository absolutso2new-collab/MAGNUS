import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { hardenSession, hardenWebContents, isSafeExternalUrl } from '../src/app/main/navigation.js';

describe('isSafeExternalUrl: only plain https links', () => {
  it('accepts https', () => {
    expect(isSafeExternalUrl('https://example.com/page?q=1')).toBe(true);
  });
  for (const bad of [
    'http://example.com',
    'file:///C:/Windows/win.ini',
    'javascript:alert(1)',
    'data:text/html,<script>1</script>',
    'ftp://example.com',
    'magnus://app/index.html',
    'https://user:pass@example.com',
    'https://',
    'not a url',
    '',
    'https://example.com/' + 'a'.repeat(3000),
  ]) {
    it(`rejects ${bad.slice(0, 40)}`, () => expect(isSafeExternalUrl(bad)).toBe(false));
  }
});

function fakeContents() {
  const ee = new EventEmitter() as EventEmitter & { setWindowOpenHandler: (fn: (d: { url: string }) => unknown) => void; openHandler?: (d: { url: string }) => any };
  ee.setWindowOpenHandler = (fn) => {
    ee.openHandler = fn;
  };
  return ee;
}

describe('hardenWebContents', () => {
  it('blocks every in-window navigation, including to our own app and including redirects', () => {
    const c = fakeContents();
    hardenWebContents(c as never, { onExternalLink: vi.fn() });
    for (const event of ['will-navigate', 'will-redirect', 'will-frame-navigate']) {
      const e = { preventDefault: vi.fn(), url: 'magnus://app/index.html' };
      c.emit(event, e, 'magnus://app/index.html');
      expect(e.preventDefault, event).toHaveBeenCalledTimes(1);
    }
  });

  it('window.open is always denied; safe https links are only forwarded for confirmation', () => {
    const c = fakeContents();
    const onExternalLink = vi.fn();
    hardenWebContents(c as never, { onExternalLink });
    expect(c.openHandler!({ url: 'https://example.com/' })).toEqual({ action: 'deny' });
    expect(onExternalLink).toHaveBeenCalledWith('https://example.com/');
    onExternalLink.mockClear();
    for (const url of ['http://example.com', 'file:///C:/x', 'javascript:1', 'https://u:p@example.com']) {
      expect(c.openHandler!({ url })).toEqual({ action: 'deny' });
    }
    expect(onExternalLink).not.toHaveBeenCalled();
  });

  it('webview attachment is prevented', () => {
    const c = fakeContents();
    hardenWebContents(c as never, { onExternalLink: vi.fn() });
    const e = { preventDefault: vi.fn() };
    c.emit('will-attach-webview', e, {}, {});
    expect(e.preventDefault).toHaveBeenCalled();
  });
});

describe('hardenSession', () => {
  it('denies every permission request and check', () => {
    let request: ((wc: unknown, perm: string, cb: (ok: boolean) => void) => void) | undefined;
    let check: (() => boolean) | undefined;
    const session = {
      setPermissionRequestHandler: (fn: typeof request) => (request = fn),
      setPermissionCheckHandler: (fn: typeof check) => (check = fn),
    };
    hardenSession(session as never);
    const cb = vi.fn();
    for (const perm of ['media', 'geolocation', 'notifications', 'clipboard-read', 'openExternal']) request!(null, perm, cb);
    expect(cb.mock.calls.every((c) => c[0] === false)).toBe(true);
    expect(check!()).toBe(false);
  });
});
