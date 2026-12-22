import { describe, expect, it } from 'vitest';
import { assertPublicConnection, assertPublicUrl, hostOf, isInternalName, isPrivateAddress, parseWebUrl, WebDeniedError, type Resolver } from '../src/security/web-guard.js';

const publicDns: Resolver = async () => ['93.184.216.34'];
const denied = async (raw: string, resolve: Resolver = publicDns): Promise<string> => {
  try {
    await assertPublicUrl(raw, resolve);
  } catch (e) {
    if (e instanceof WebDeniedError) return e.reason;
    throw e;
  }
  return 'allowed';
};

describe('addresses that are not public internet addresses', () => {
  const PRIVATE = ['0.0.0.0', '10.1.2.3', '100.64.0.1', '127.0.0.1', '127.255.255.254', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.168.1.1', '192.0.0.1', '198.18.0.1', '224.0.0.1', '240.0.0.1', '255.255.255.255', '::', '::1', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'fe80::1%eth0', 'fec0::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.0.0.1', '::ffff:c0a8:0101', '64:ff9b::7f00:1', '2002:7f00:1::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2', '2001:db8::1', '::127.0.0.1', '[::1]'];
  for (const ip of PRIVATE) it(`${ip} is private`, () => expect(isPrivateAddress(ip)).toBe(true));
  const PUBLIC = ['93.184.216.34', '8.8.8.8', '1.1.1.1', '172.15.0.1', '172.32.0.1', '100.63.255.255', '192.169.0.1', '2606:4700:4700::1111', '2a00:1450:4001:81b::200e', '::ffff:8.8.8.8'];
  for (const ip of PUBLIC) it(`${ip} is public`, () => expect(isPrivateAddress(ip)).toBe(false));
  it('text that is not an address is refused', () => {
    for (const t of ['', 'abc', '999.1.1.1', '1.2.3', 'gggg::1']) expect(isPrivateAddress(t)).toBe(true);
  });
});

describe('internal names', () => {
  for (const h of ['localhost', 'LOCALHOST.', 'app.localhost', 'printer.local', 'router', 'nas.lan', 'x.internal', 'metadata.google.internal', 'host.home.arpa', 'intranet', 'a.corp']) it(`${h} is internal`, () => expect(isInternalName(h)).toBe(true));
  for (const h of ['example.com', 'ru.wikipedia.org', 'duckduckgo.com', 'localhost.example.com']) it(`${h} is not`, () => expect(isInternalName(h)).toBe(false));
});

describe('the checkpoint for web addresses', () => {
  it('opens an ordinary public site', async () => {
    expect(await denied('https://example.com/page?q=1')).toBe('allowed');
    expect(await denied('http://example.com')).toBe('allowed');
  });
  it('only http and https', async () => {
    for (const u of ['file:///C:/Windows/win.ini', 'chrome://settings', 'devtools://devtools/bundled/inspector.html', 'javascript:alert(1)', 'data:text/html,<b>x</b>', 'ftp://example.com', 'about:blank', 'view-source:https://example.com', 'blob:https://example.com/x']) expect(await denied(u), u).toBe('scheme');
  });
  it('nothing that is not an address, nothing empty, nothing huge', async () => {
    expect(await denied('')).toBe('invalid');
    expect(await denied('not a url')).toBe('invalid');
    expect(await denied('https://example.com/' + 'a'.repeat(3000))).toBe('too-long');
  });
  it('no name and password inside the address', async () => {
    expect(await denied('https://user:pass@example.com/')).toBe('credentials');
    expect(await denied('https://user@example.com/')).toBe('credentials');
  });
  it('localhost, the loopback, the local network and the cloud metadata address', async () => {
    for (const u of ['http://localhost/', 'http://localhost:11434/api/tags', 'http://127.0.0.1:8080', 'http://[::1]/', 'http://10.0.0.5/', 'http://192.168.0.1/admin', 'http://169.254.169.254/latest/meta-data/', 'http://172.20.0.1', 'http://printer/', 'http://nas.local/', 'http://app.localhost:3000']) expect(await denied(u), u).not.toBe('allowed');
  });
  it('the other spellings of the same loopback address (the address parser normalises them)', async () => {
    for (const u of ['http://2130706433/', 'http://0x7f000001/', 'http://0177.0.0.1/', 'http://127.1/', 'http://0/', 'http://[::ffff:127.0.0.1]/', 'http://[::ffff:7f00:1]/', 'http://127.0.0.1.:80/']) expect(await denied(u), u).not.toBe('allowed');
  });
  it('DNS rebinding: a public-looking name that resolves to an internal address is refused after the lookup', async () => {
    expect(await denied('https://evil.example.org/', async () => ['127.0.0.1'])).toBe('private-ip');
    expect(await denied('https://evil.example.org/', async () => ['93.184.216.34', '10.0.0.8'])).toBe('private-ip');
    expect(await denied('https://evil.example.org/', async () => ['::1'])).toBe('private-ip');
    expect(await denied('https://evil.example.org/', async () => ['::ffff:192.168.1.1'])).toBe('private-ip');
  });
  it('a name that does not resolve is refused', async () => {
    expect(await denied('https://nothing.example.org/', async () => [])).toBe('dns');
    expect(await denied('https://nothing.example.org/', async () => { throw new Error('ENOTFOUND'); })).toBe('dns');
  });
  it('an address typed as a number is judged without any lookup', async () => {
    let asked = 0;
    const counting: Resolver = async () => (asked++, ['93.184.216.34']);
    await denied('http://8.8.8.8/', counting);
    await denied('http://127.0.0.1/', counting);
    expect(asked).toBe(0);
  });
  it('the address a connection really used is judged too (rebinding between the lookup and the connection)', () => {
    expect(() => assertPublicConnection('93.184.216.34')).not.toThrow();
    expect(() => assertPublicConnection(undefined)).not.toThrow();
    expect(() => assertPublicConnection('127.0.0.1')).toThrow(WebDeniedError);
    expect(() => assertPublicConnection('::1')).toThrow(WebDeniedError);
    expect(() => assertPublicConnection('192.168.1.5')).toThrow(WebDeniedError);
  });
  it('the refusal text says nothing about the network', async () => {
    try {
      parseWebUrl('http://192.168.1.1/');
    } catch (e) {
      expect((e as Error).message).not.toMatch(/192\.168/);
    }
  });
  it('the host for the journal is the name only, never the path or the query', () => {
    expect(hostOf('https://Example.com/secret/path?token=abc')).toBe('example.com');
    expect(hostOf('nonsense')).toBe('');
  });
});
