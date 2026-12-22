import { presetById } from '../config/provider-presets.js';

/** The request was refused before anything was sent. The text never carries the address (a key can be in it). */
export class HostGuardError extends Error {
  constructor() {
    super('The request goes to a host that is not allowed for this provider');
    this.name = 'HostGuardError';
  }
}

const HOST_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

const addressOf = (input: Parameters<typeof fetch>[0]): string => {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  const url = (input as { url?: unknown }).url;
  return typeof url === 'string' ? url : '';
};

export interface HostGuardOptions {
  /** Bare lower-case host names, for example "api.groq.com". No scheme, path, port or wildcard. */
  allowedHosts: readonly string[];
  baseFetch?: typeof fetch;
  /** Told the host (and nothing else) of a refused request. A failing notice never lets the request through. */
  onDeny?: (host: string) => void;
}

/**
 * A fetch that goes only to the listed hosts, over https, on the default port, with no login in the address, and that
 * never follows a redirect. Everything else is refused before it is sent. This guards the calls of the models; it is not
 * a filter for the whole process.
 */
export function createHostGuardFetch(opts: HostGuardOptions): typeof fetch {
  for (const h of opts.allowedHosts) if (!HOST_RE.test(h)) throw new Error('Invalid allowed host (expected a bare lower-case host name)');
  const allowed = new Set(opts.allowedHosts);
  const base = opts.baseFetch ?? ((input, init) => fetch(input, init));

  const refuse = (host: string): never => {
    try {
      opts.onDeny?.(host);
    } catch {
      // the notice failed: the request is still refused
    }
    throw new HostGuardError();
  };

  return (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    let url: URL;
    try {
      url = new URL(addressOf(input));
    } catch {
      return refuse('');
    }
    const ok = url.protocol === 'https:' && url.port === '' && url.username === '' && url.password === '' && allowed.has(url.hostname);
    if (!ok) return refuse(url.hostname);
    return base(input, { ...init, redirect: 'error' });
  }) as typeof fetch;
}

/**
 * The fetch of every cloud provider of the registry, each limited to its own host. Providers that are not in the
 * registry (the local one) are returned as they are.
 */
export function guardProviderFetches(opts: {
  baseFetchFor: (providerId: string) => typeof fetch | undefined;
  onDeny?: (providerId: string, host: string) => void;
}): (providerId: string) => typeof fetch | undefined {
  return (id) => {
    const preset = presetById(id);
    const base = opts.baseFetchFor(id);
    if (!preset) return base;
    return createHostGuardFetch({ allowedHosts: [preset.host], ...(base ? { baseFetch: base } : {}), onDeny: (host) => opts.onDeny?.(id, host) });
  };
}

const LOOPBACK_HOST = /^(localhost|\[::1\]|127(\.\d{1,3}){3})$/;

/**
 * A fetch for the local model: only this computer (localhost, 127.x.x.x, ::1), over http or https, no login in the address, no
 * redirects. A second lock behind the check of OLLAMA_HOST at start: whatever address ends up in a request, a private request
 * cannot leave the machine through the local model.
 */
export function createLoopbackGuardFetch(opts: { baseFetch?: typeof fetch; onDeny?: (host: string) => void } = {}): typeof fetch {
  const base = opts.baseFetch ?? ((input, init) => fetch(input, init));
  return (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    let url: URL | undefined;
    try {
      url = new URL(addressOf(input));
    } catch {
      url = undefined;
    }
    const ok = url !== undefined && (url.protocol === 'http:' || url.protocol === 'https:') && url.username === '' && url.password === '' && LOOPBACK_HOST.test(url.hostname);
    if (!ok) {
      try {
        opts.onDeny?.(url?.hostname ?? '');
      } catch {
        // the notice failed: the request is still refused
      }
      throw new HostGuardError();
    }
    return base(input, { ...init, redirect: 'error' });
  }) as typeof fetch;
}
