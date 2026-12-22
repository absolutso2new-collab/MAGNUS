import { describe, expect, it } from 'vitest';
import { redact } from '../src/core/redact.js';
import { proxySecrets } from '../src/core/proxy.js';

// Audit L1: the proxy host name (without the port) came out of Node error texts unchanged.

describe('proxy secrets include the host name without the port', () => {
  const raw = 'http://user:pw-secret-1@proxy.example.test:3128';
  it('a DNS error with only the host name is scrubbed', () => {
    const text = redact('getaddrinfo ENOTFOUND proxy.example.test', proxySecrets(raw));
    expect(text).not.toContain('proxy.example.test');
  });
  it('host:port is still scrubbed', () => {
    expect(redact('connect ECONNREFUSED proxy.example.test:3128', proxySecrets(raw))).not.toContain('proxy.example.test');
  });
  it('an IP address without the port is scrubbed too', () => {
    const text = redact('connect ECONNREFUSED 10.20.30.40', proxySecrets('http://10.20.30.40:3128'));
    expect(text).not.toContain('10.20.30.40');
  });
  it('the list contains the host name', () => {
    expect(proxySecrets(raw)).toContain('proxy.example.test');
  });
});
