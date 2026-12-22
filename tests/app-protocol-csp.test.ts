import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installAppProtocol } from '../src/app/main/app-protocol.js';
import { buildCsp } from '../src/app/main/csp.js';

// Audit M4: webRequest.onHeadersReceived may not see the answers of a custom scheme, so the protocol handler
// puts the Content-Security-Policy on its own responses.

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'magnus-proto-'));
  mkdirSync(join(root, 'assets'));
  writeFileSync(join(root, 'index.html'), '<html></html>');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function setup(csp?: string) {
  let handler: (r: { url: string }) => Response | Promise<Response>;
  const net = { fetch: async () => new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html', 'content-security-policy': "default-src *" } }) };
  installAppProtocol({ protocol: { handle: (_s, h) => void (handler = h) }, net }, root, csp);
  return (url: string) => handler({ url });
}

describe('magnus://app answers carry the CSP themselves', () => {
  const csp = buildCsp({ dev: false });

  it('a file response has the production CSP (a CSP brought by the file itself is replaced), keeps type and body', async () => {
    const res = await setup(csp)('magnus://app/index.html');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toBe(csp);
    expect(res.headers.get('content-type')).toBe('text/html');
    expect(await res.text()).toBe('<html></html>');
  });

  it('refusals and not-found answers have it too', async () => {
    const call = setup(csp);
    const forbidden = await call('magnus://app/%2e%2e/x');
    expect(forbidden.status).toBe(403);
    expect(forbidden.headers.get('content-security-policy')).toBe(csp);
    const missing = await call('magnus://app/nope.html');
    expect(missing.status).toBe(404);
    expect(missing.headers.get('content-security-policy')).toBe(csp);
  });

  it('the production policy forbids the network and inline scripts', () => {
    expect(csp).toContain("connect-src 'none'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain('unsafe-inline');
  });

  it('without a CSP given the responses are left as before', async () => {
    const res = await setup()('magnus://app/index.html');
    expect(res.headers.get('content-security-policy')).toBe('default-src *');
  });
});

describe('the main process hands the production policy to the protocol', () => {
  it('index.ts passes buildCsp({ dev: false }) to installAppProtocol', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(join(__dirname, '..', 'src', 'app', 'main', 'index.ts'), 'utf8');
    expect(src).toMatch(/installAppProtocol\(\{ protocol, net \}, paths\.renderer, buildCsp\(\{ dev: false \}\)[,)]/);
  });
});
