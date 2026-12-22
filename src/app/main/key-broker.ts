import { presetById } from '../../config/provider-presets.js';
import { createHostGuardFetch } from '../../core/host-guard.js';
import { redact } from '../../core/redact.js';
import { brokerPlaceholder, isBrokerPlaceholder, type NetReply, type NetRequest } from '../shared/key-broker.js';

const DROP_REQUEST = new Set(['host', 'content-length', 'connection', 'cookie']);
const DROP_RESPONSE = new Set(['set-cookie', 'set-cookie2', 'content-encoding', 'content-length', 'transfer-encoding', 'connection']);

export interface KeyBrokerDeps {
  /** The real keys, read at the moment of use (a key without the owner's consent is not there). */
  readSecrets: () => Readonly<Record<string, string>>;
  /** How this provider reaches the network (the proxy of Gemini lives here too). */
  fetchFor: (provider: string) => typeof fetch;
  /** Everything scrubbed from the text of an error. */
  known: () => readonly (string | undefined)[];
  log: { warn(msg: string, fields?: Record<string, unknown>): void };
}

/**
 * The only place where a request of a model meets its key. Each provider may call only its own host (over https, no redirects),
 * and only the placeholder of its own key is replaced, only in the headers. Everything else is refused before anything is sent.
 */
export function createKeyBroker(deps: KeyBrokerDeps) {
  const running = new Map<string, AbortController>();

  const clean = (text: string) => redact(text, deps.known()).slice(0, 400);

  async function run(m: NetRequest, reply: (r: NetReply) => void): Promise<void> {
    const preset = presetById(m.provider);
    if (!preset) return reply({ type: 'net_error', id: m.id, message: 'Unknown provider' });
    const key = deps.readSecrets()[preset.keyName];
    if (!key) return reply({ type: 'net_error', id: m.id, message: 'No key for this provider' });
    const own = brokerPlaceholder(preset.keyName);
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(m.headers)) {
      if (DROP_REQUEST.has(name.toLowerCase())) continue;
      const swapped = value.split(own).join(key);
      if (isBrokerPlaceholder(swapped.replace(/^Bearer\s+/i, ''))) return reply({ type: 'net_error', id: m.id, message: 'A header carries the key of another provider' });
      headers[name] = swapped;
    }
    const guarded = createHostGuardFetch({ allowedHosts: [preset.host], baseFetch: deps.fetchFor(m.provider), onDeny: (host) => deps.log.warn('a model request to a host that is not allowed was refused', { provider: m.provider, host }) });
    const controller = new AbortController();
    running.set(m.id, controller);
    try {
      const res = await guarded(m.url, { method: m.method, headers, ...(m.body !== undefined ? { body: m.body } : {}), signal: controller.signal });
      const out: Record<string, string> = {};
      res.headers.forEach((v, k) => {
        if (!DROP_RESPONSE.has(k.toLowerCase())) out[k] = v;
      });
      reply({ type: 'net_head', id: m.id, status: res.status, statusText: res.statusText.slice(0, 200), headers: out });
      if (res.body) {
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          reply({ type: 'net_chunk', id: m.id, data: Buffer.from(value).toString('base64') });
        }
      }
      reply({ type: 'net_end', id: m.id });
    } catch (e) {
      reply({ type: 'net_error', id: m.id, message: clean(e instanceof Error ? e.message : String(e)) });
    } finally {
      running.delete(m.id);
    }
  }

  return {
    handle(m: NetRequest | { type: 'net_abort'; id: string }, reply: (r: NetReply) => void): Promise<void> {
      if (m.type === 'net_abort') {
        running.get(m.id)?.abort();
        running.delete(m.id);
        return Promise.resolve();
      }
      return run(m, reply);
    },
    abortAll(): void {
      for (const c of running.values()) c.abort();
      running.clear();
    },
  };
}

export type KeyBroker = ReturnType<typeof createKeyBroker>;
