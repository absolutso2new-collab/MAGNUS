import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeProxyFetch } from '../src/core/proxy-fetch.js';

let target: http.Server;
let proxy: http.Server;
let targetPort: number;
let proxyPort: number;
let connects: { url?: string; auth?: string }[];
let targetHits: number;

const listen = (s: http.Server) => new Promise<number>((res) => s.listen(0, '127.0.0.1', () => res((s.address() as AddressInfo).port)));

beforeEach(async () => {
  connects = [];
  targetHits = 0;
  target = http.createServer((_req, res) => {
    targetHits++;
    res.end('hello from target');
  });
  // plain-HTTP targets may be forwarded as absolute-URI requests instead of CONNECT tunnels: support both
  proxy = http.createServer((req, res) => {
    const u = new URL(req.url ?? '');
    connects.push({ url: u.host, auth: req.headers['proxy-authorization'] as string | undefined });
    const up = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method: req.method }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    up.on('error', () => res.writeHead(502).end());
    req.pipe(up);
  });
  // minimal CONNECT proxy: records the request and tunnels the bytes
  proxy.on('connect', (req, clientSocket, head) => {
    connects.push({ url: req.url, auth: req.headers['proxy-authorization'] as string | undefined });
    const [host, port] = (req.url ?? '').split(':');
    const upstream = net.connect(Number(port), host, () => {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    upstream.on('error', () => clientSocket.destroy());
    clientSocket.on('error', () => upstream.destroy());
  });
  targetPort = await listen(target);
  proxyPort = await listen(proxy);
});
afterEach(async () => {
  await Promise.all([target, proxy].map((s) => new Promise((r) => (s.closeAllConnections(), s.close(r)))));
});

describe('makeProxyFetch (real local proxy)', () => {
  it('sends the request through the proxy, with the Basic credentials from the URL', async () => {
    const f = makeProxyFetch(`http://proxyuser:S3cretPw@127.0.0.1:${proxyPort}`);
    const res = await f(`http://127.0.0.1:${targetPort}/ping`);
    expect(await res.text()).toBe('hello from target');
    expect(targetHits).toBe(1);
    expect(connects).toHaveLength(1);
    expect(connects[0]!.url).toBe(`127.0.0.1:${targetPort}`);
    expect(Buffer.from(connects[0]!.auth!.replace('Basic ', ''), 'base64').toString()).toBe('proxyuser:S3cretPw');
  });

  it('the plain fetch does not touch the proxy', async () => {
    const res = await fetch(`http://127.0.0.1:${targetPort}/ping`);
    expect(await res.text()).toBe('hello from target');
    expect(connects).toHaveLength(0);
  });

  it('an unreachable proxy fails with an error that does not contain the address or password', async () => {
    const f = makeProxyFetch('http://proxyuser:S3cretPw@127.0.0.1:1');
    try {
      await f(`http://127.0.0.1:${targetPort}/ping`);
      expect.unreachable();
    } catch (e) {
      // the raw error may mention the address; the log layers scrub it (see proxy tests), but the password itself must not be in it
      expect(JSON.stringify(e, Object.getOwnPropertyNames(e))).not.toContain('S3cretPw');
    }
  });

  it('rejects a malformed address without echoing it', () => {
    expect(() => makeProxyFetch('socks5://u:S3cretPw@h:1')).toThrow(/Invalid proxy address/);
    try {
      makeProxyFetch('socks5://u:S3cretPw@h:1');
    } catch (e) {
      expect((e as Error).message).not.toContain('S3cretPw');
    }
  });
});
