import type { NetReply, NetRequest } from '../shared/key-broker.js';

type Post = (message: NetRequest | { type: 'net_abort'; id: string }) => void;

interface Waiting {
  head: (r: Response) => void;
  fail: (e: Error) => void;
  stream?: ReadableStreamDefaultController<Uint8Array>;
}

const bodyText = async (input: Parameters<typeof fetch>[0], init: Parameters<typeof fetch>[1]): Promise<string | undefined> => {
  const body = init?.body ?? (input instanceof Request ? await input.clone().text() : undefined);
  if (body === undefined || body === null) return undefined;
  if (typeof body === 'string') return body;
  if (body instanceof Uint8Array) return Buffer.from(body).toString('utf8');
  throw new Error('The body of a model request must be text');
};

const addressOf = (input: Parameters<typeof fetch>[0]): string => (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);

/** The fetch of the models in the agent process: every request goes to main as a message. No key and no network here. */
export function createBrokerFetch(post: Post) {
  const waiting = new Map<string, Waiting>();
  let seq = 0;
  return {
    fetchFor(provider: string): typeof fetch {
      return (async (input, init) => {
        const id = `n${++seq}`;
        const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        const headers: Record<string, string> = {};
        new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)).forEach((v, k) => {
          headers[k] = v;
        });
        const body = await bodyText(input, init);
        return new Promise<Response>((resolve, reject) => {
          const onAbort = () => {
            const w = waiting.get(id);
            waiting.delete(id);
            post({ type: 'net_abort', id });
            const err = new DOMException('Aborted', 'AbortError');
            w?.fail(err);
            try {
              w?.stream?.error(err);
            } catch {
              // the stream is already closed
            }
          };
          signal?.addEventListener('abort', onAbort, { once: true });
          waiting.set(id, { head: resolve, fail: reject });
          post({ type: 'net_request', id, provider, url: addressOf(input), method: init?.method ?? (input instanceof Request ? input.method : 'GET'), headers, ...(body !== undefined ? { body } : {}) });
        });
      }) as typeof fetch;
    },
    /** A reply of main for one request. */
    deliver(reply: NetReply): void {
      const w = waiting.get(reply.id);
      if (!w) return;
      if (reply.type === 'net_head') {
        const stream = new ReadableStream<Uint8Array>({ start: (c) => void (w.stream = c) });
        const noBody = reply.status === 204 || reply.status === 205 || reply.status === 304 || reply.status < 200;
        w.head(new Response(noBody ? null : stream, { status: reply.status, statusText: reply.statusText, headers: reply.headers }));
      } else if (reply.type === 'net_chunk') {
        w.stream?.enqueue(new Uint8Array(Buffer.from(reply.data, 'base64')));
      } else if (reply.type === 'net_end') {
        waiting.delete(reply.id);
        w.stream?.close();
      } else {
        waiting.delete(reply.id);
        const err = new Error(reply.message);
        w.fail(err);
        try {
          w.stream?.error(err);
        } catch {
          // the stream is already closed
        }
      }
    },
    /** The process is being stopped: nobody will answer. */
    failAll(message: string): void {
      for (const [id] of [...waiting]) this.deliver({ type: 'net_error', id, message });
    },
  };
}
