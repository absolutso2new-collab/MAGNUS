import { realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const APP_SCHEME = 'magnus';
export const APP_ORIGIN = `${APP_SCHEME}://app`;

const FORBIDDEN_CHARS = /[\\\0:<>"|?*]/;

/**
 * Maps magnus://app/<path> to a file inside `root`, or null when the request must be refused.
 * Strict on purpose: encoded traversal, backslashes, drive letters, NUL and empty segments are all refused.
 */
export function resolveAppAsset(requestUrl: string, root: string): string | null {
  // checked on the raw string: the URL parser would quietly turn "%2e%2e" into a normal path
  if (/%2e|%2f|%5c|%00|\.\./i.test(requestUrl)) return null;
  let url: URL;
  try {
    url = new URL(requestUrl);
  } catch {
    return null;
  }
  if (url.protocol !== `${APP_SCHEME}:` || url.hostname !== 'app' || url.username !== '' || url.password !== '' || url.port !== '') return null;

  let decoded: string;
  try {
    decoded = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  if (decoded === '/' || decoded === '') decoded = '/index.html';
  if (FORBIDDEN_CHARS.test(decoded)) return null;
  const segments = decoded.slice(1).split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) return null;

  const resolved = path.resolve(root, ...segments);
  const rel = path.relative(root, resolved);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return resolved;
}

interface ProtocolLike {
  handle(scheme: string, handler: (request: { url: string }) => Response | Promise<Response>): void;
}
interface NetLike {
  fetch(url: string): Promise<Response>;
}

/** The same response with the Content-Security-Policy set by us (a response from `net.fetch` has read-only headers). */
function withCsp(res: Response, csp: string | undefined): Response {
  if (csp === undefined) return res;
  const headers = new Headers(res.headers);
  headers.set('Content-Security-Policy', csp);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

/**
 * Serves the built renderer from `root` under magnus://app. Symlinks that lead out of the folder are refused.
 * With `csp` every answer carries the policy itself: Electron may not pass the answers of its own schemes
 * through `webRequest`, so the header cannot depend on it.
 */
export function installAppProtocol(deps: { protocol: ProtocolLike; net: NetLike }, root: string, csp?: string, dynamic?: (pathname: string) => Response | undefined): void {
  const realRoot = realpathSync(root);
  deps.protocol.handle(APP_SCHEME, async (request) => {
    // answers that are made in memory (the picture of the browser page): matched by exact path, never read from a file
    if (dynamic) {
      try {
        const u = new URL(request.url);
        if (u.protocol === `${APP_SCHEME}:` && u.hostname === 'app') {
          const own = dynamic(u.pathname);
          if (own) return withCsp(own, csp);
        }
      } catch {
        // not an address: the file rules below refuse it
      }
    }
    return withCsp(await serve(request), csp);
  });
  async function serve(request: { url: string }): Promise<Response> {
    const file = resolveAppAsset(request.url, realRoot);
    if (file === null) return new Response('Forbidden', { status: 403 });
    try {
      const real = realpathSync(file);
      const rel = path.relative(realRoot, real);
      if (rel.startsWith('..') || path.isAbsolute(rel) || !statSync(real).isFile()) return new Response('Not found', { status: 404 });
      return await deps.net.fetch(pathToFileURL(real).href);
    } catch {
      return new Response('Not found', { status: 404 });
    }
  }
}
