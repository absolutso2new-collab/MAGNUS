/**
 * A minimal JSON-RPC 2.0 client for MCP over stdio (one JSON message per line).
 * Written here instead of the official SDK: the SDK is not a dependency and nothing new may be installed.
 * It only does what MCP needs for tools: initialize, tools/list, tools/call. Every request the SERVER sends to us
 * (sampling, roots, elicitation, anything else) is refused, except "ping".
 */

export class RpcError extends Error {
  constructor(
    readonly kind: 'timeout' | 'too_large' | 'closed' | 'server_error' | 'bad_message',
    message: string,
    readonly code?: number,
  ) {
    super(message);
    this.name = 'RpcError';
  }
}

export interface RpcOptions {
  /** Writes one line (without the newline) to the server's stdin. */
  send: (line: string) => void;
  /** A line longer than this is not parsed: the connection is closed (default 1 MiB). */
  maxLineBytes?: number;
  defaultTimeoutMs?: number;
  /** A server -> client request that we refused (for the journal: method name only). */
  onRefused?: (method: string) => void;
}

const SERVER_REQUESTS_ALLOWED = new Set(['ping']);

export function createRpcClient(opts: RpcOptions) {
  const maxLine = opts.maxLineBytes ?? 1024 * 1024;
  const defaultTimeout = opts.defaultTimeoutMs ?? 30_000;
  let nextId = 1;
  let buffer = '';
  let closed: RpcError | undefined;
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: RpcError) => void; timer: ReturnType<typeof setTimeout> }>();

  function failAll(err: RpcError): void {
    closed ??= err;
    for (const [id, p] of pending) {
      clearTimeout(p.timer);
      pending.delete(id);
      p.reject(err);
    }
  }

  function reply(id: unknown, body: Record<string, unknown>): void {
    try {
      opts.send(JSON.stringify({ jsonrpc: '2.0', id, ...body }));
    } catch {
      // the pipe is gone: the exit handler closes the client
    }
  }

  function handleLine(line: string): void {
    if (Buffer.byteLength(line, 'utf8') > maxLine) {
      failAll(new RpcError('too_large', 'The server sent a message that is too large'));
      return;
    }
    if (line.trim() === '') return;
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      return; // not JSON (a log line on stdout): ignored
    }
    if (msg === null || typeof msg !== 'object' || Array.isArray(msg)) return;
    const m = msg as Record<string, unknown>;
    if (typeof m['method'] === 'string') {
      if (m['id'] === undefined || m['id'] === null) return; // a notification from the server: ignored
      if (m['method'] === 'ping' && SERVER_REQUESTS_ALLOWED.has('ping')) {
        reply(m['id'], { result: {} });
        return;
      }
      opts.onRefused?.(String(m['method']).slice(0, 80));
      reply(m['id'], { error: { code: -32601, message: 'Method not supported by this client' } });
      return;
    }
    const id = m['id'];
    if (typeof id !== 'number') return;
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    clearTimeout(p.timer);
    if (m['error'] !== undefined) {
      const e = m['error'] as { code?: unknown; message?: unknown } | null;
      p.reject(new RpcError('server_error', typeof e?.message === 'string' ? e.message.slice(0, 300) : 'The server returned an error', typeof e?.code === 'number' ? e.code : undefined));
    } else {
      p.resolve(m['result']);
    }
  }

  return {
    /** Feed what the server wrote to stdout. */
    feed(chunk: string): void {
      if (closed) return;
      buffer += chunk;
      for (;;) {
        const nl = buffer.indexOf('\n');
        if (nl < 0) break;
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        handleLine(line);
        if (closed) return;
      }
      if (buffer.length > maxLine) {
        buffer = '';
        failAll(new RpcError('too_large', 'The server sent a message that is too large'));
      }
    },
    request(method: string, params?: unknown, timeoutMs = defaultTimeout): Promise<unknown> {
      if (closed) return Promise.reject(closed);
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new RpcError('timeout', `No answer to ${method} in ${Math.round(timeoutMs / 1000)} s`));
        }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        try {
          opts.send(JSON.stringify({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) }));
        } catch {
          clearTimeout(timer);
          pending.delete(id);
          reject(new RpcError('closed', 'The server is not running'));
        }
      });
    },
    notify(method: string, params?: unknown): void {
      if (closed) return;
      try {
        opts.send(JSON.stringify({ jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) }));
      } catch {
        // see reply()
      }
    },
    /** The process ended or was stopped: every waiting request fails. */
    close(reason = 'The server stopped'): void {
      failAll(new RpcError('closed', reason));
    },
    isClosed: () => closed !== undefined,
    pendingCount: () => pending.size,
  };
}

export type RpcClient = ReturnType<typeof createRpcClient>;
