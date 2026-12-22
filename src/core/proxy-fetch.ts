import { fetch as undiciFetch, ProxyAgent } from 'undici';
import { parseProxyUrl } from './proxy.js';

/**
 * A fetch that sends every request through the given HTTP(S) proxy (credentials in the URL are supported).
 * Used for Gemini only; see createBaseFetchFor. Errors never contain the proxy address.
 */
export function makeProxyFetch(proxyUrl: string): typeof fetch {
  parseProxyUrl(proxyUrl); // validates with a generic error message
  let agent: ProxyAgent;
  try {
    agent = new ProxyAgent(proxyUrl);
  } catch {
    throw new Error('Could not create the proxy agent (check the proxy address)');
  }
  return ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) =>
    undiciFetch(input as never, { ...(init as object), dispatcher: agent } as never)) as unknown as typeof fetch;
}
