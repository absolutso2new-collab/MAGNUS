import { describe, expect, it, vi } from 'vitest';
import { applyCsp, buildCsp } from '../src/app/main/csp.js';

const directives = (csp: string) => Object.fromEntries(csp.split(';').map((d) => d.trim()).filter(Boolean).map((d) => [d.split(/\s+/)[0]!, d.split(/\s+/).slice(1)]));

describe('production CSP', () => {
  const csp = buildCsp({ dev: false });
  const d = directives(csp);

  it('has no unsafe-inline, unsafe-eval, wildcards or http(s)/data sources', () => {
    expect(csp).not.toMatch(/unsafe-inline|unsafe-eval|unsafe-hashes|\*/);
    expect(csp).not.toMatch(/https?:|wss?:|data:|blob:|filesystem:/);
  });

  it('denies everything by default and only allows our own origin for scripts, styles, images, fonts', () => {
    expect(d['default-src']).toEqual(["'none'"]);
    for (const k of ['script-src', 'style-src', 'img-src', 'font-src']) expect(d[k]).toEqual(["'self'"]);
  });

  it('forbids network, plugins, framing, base and forms', () => {
    expect(d['connect-src']).toEqual(["'none'"]);
    expect(d['object-src']).toEqual(["'none'"]);
    expect(d['frame-src'] ?? d['default-src']).toEqual(["'none'"]);
    expect(d['frame-ancestors']).toEqual(["'none'"]);
    expect(d['base-uri']).toEqual(["'none'"]);
    expect(d['form-action']).toEqual(["'none'"]);
  });
});

describe('development CSP', () => {
  it('is different from production and is never produced by dev:false', () => {
    expect(buildCsp({ dev: true })).not.toBe(buildCsp({ dev: false }));
    expect(buildCsp({ dev: false })).not.toMatch(/localhost|127\.0\.0\.1/);
  });
});

describe('applyCsp', () => {
  it('sets the header on every response and replaces any CSP the response already had', () => {
    let listener: ((details: any, cb: (r: any) => void) => void) | undefined;
    const session = { webRequest: { onHeadersReceived: vi.fn((fn) => (listener = fn)) } };
    applyCsp(session as never, "default-src 'none'");
    const cb = vi.fn();
    listener!({ responseHeaders: { 'content-security-policy': ["default-src *"], 'X-Other': ['1'] } }, cb);
    const headers = cb.mock.calls[0]![0].responseHeaders;
    expect(headers['Content-Security-Policy']).toEqual(["default-src 'none'"]);
    expect(Object.keys(headers).filter((k) => k.toLowerCase() === 'content-security-policy')).toHaveLength(1);
    expect(headers['X-Other']).toEqual(['1']);
  });
});
