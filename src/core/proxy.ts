/**
 * Proxy support for Gemini only (Groq goes direct, Ollama on localhost never uses a proxy).
 * The proxy address is a secret: it is never stored in config objects, logs or the table.
 */

export const PROXY_KEY_NAME = 'MAGNUS_GEMINI_PROXY';
/** The only provider that may use the proxy. */
const PROXIED_PROVIDERS = new Set(['gemini']);

export interface ParsedProxy {
  protocol: 'http:' | 'https:';
  /** host:port */
  host: string;
  hostname: string;
  username: string;
  password: string;
}

export function parseProxyUrl(raw: string): ParsedProxy {
  // the message is generic on purpose: the input may contain a password
  const invalid = () => new Error('Invalid proxy address (expected http://host:port or http://user:pass@host:port)');
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw invalid();
  }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.hostname === '') throw invalid();
  return {
    protocol: u.protocol,
    host: u.host,
    hostname: u.hostname,
    username: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
  };
}

/** Everything about the proxy that must be scrubbed from logs and error text. */
export function proxySecrets(raw: string | undefined): string[] {
  if (!raw) return [];
  const out = new Set<string>([raw, raw.replace(/\/+$/, '')]);
  try {
    const u = new URL(raw);
    const p = parseProxyUrl(raw);
    out.add(u.host);
    out.add(u.hostname); // Node error texts name the host without the port (getaddrinfo ENOTFOUND host)
    out.add(p.hostname);
    for (const v of [p.username, p.password, u.username, u.password]) if (v) out.add(v);
  } catch {
    // an unparsable value is still scrubbed as a whole
  }
  return [...out].filter(Boolean);
}

/**
 * Returns, per provider id, the fetch to use as the base (or undefined = the default direct fetch).
 * The proxy fetch is created lazily and once.
 */
export function createBaseFetchFor(opts: {
  proxyUrl: string | undefined;
  makeProxyFetch: (proxyUrl: string) => typeof fetch;
}): (providerId: string) => typeof fetch | undefined {
  let cached: typeof fetch | undefined;
  return (providerId) => {
    if (!opts.proxyUrl || !PROXIED_PROVIDERS.has(providerId)) return undefined;
    cached ??= opts.makeProxyFetch(opts.proxyUrl);
    return cached;
  };
}
