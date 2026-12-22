import { lookup } from 'node:dns/promises';
import type { Resolver } from '../../../security/web-guard.js';

/** Every address a name resolves to, from the system resolver (the guard judges all of them). */
export const systemResolver: Resolver = async (host) => {
  const all = await lookup(host, { all: true, verbatim: true });
  return all.map((a) => a.address);
};

/** The answers are kept for a short time (a page asks for the same names many times); the real connection is judged again by its address. */
export function cachingResolver(inner: Resolver, ttlMs: number, now: () => number = () => Date.now()): Resolver {
  const cache = new Map<string, { at: number; answer: Promise<readonly string[]> }>();
  return (host) => {
    const key = host.toLowerCase();
    const hit = cache.get(key);
    if (hit && now() - hit.at < ttlMs) return hit.answer;
    const answer = inner(host);
    cache.set(key, { at: now(), answer });
    answer.catch(() => cache.delete(key));
    if (cache.size > 500) cache.delete(cache.keys().next().value as string);
    return answer;
  };
}
