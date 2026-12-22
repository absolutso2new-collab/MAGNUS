import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { APP_ORIGIN, resolveAppAsset } from '../src/app/main/app-protocol.js';

const ROOT = path.resolve('C:\\MAGNUS\\out\\renderer');
const inside = (p: string | null) => p !== null && path.relative(ROOT, p) !== '' && !path.relative(ROOT, p).startsWith('..') && !path.isAbsolute(path.relative(ROOT, p));

describe('resolveAppAsset (magnus://app/... -> file inside the renderer folder)', () => {
  it('maps normal paths', () => {
    expect(resolveAppAsset(`${APP_ORIGIN}/index.html`, ROOT)).toBe(path.join(ROOT, 'index.html'));
    expect(resolveAppAsset(`${APP_ORIGIN}/`, ROOT)).toBe(path.join(ROOT, 'index.html'));
    expect(resolveAppAsset(`${APP_ORIGIN}/assets/app-1a2b.js`, ROOT)).toBe(path.join(ROOT, 'assets', 'app-1a2b.js'));
  });

  it('ignores the query string and fragment', () => {
    expect(resolveAppAsset(`${APP_ORIGIN}/assets/a.css?v=1#x`, ROOT)).toBe(path.join(ROOT, 'assets', 'a.css'));
  });

  for (const bad of [
    `${APP_ORIGIN}/../secret.txt`,
    `${APP_ORIGIN}/%2e%2e/%2e%2e/secret.txt`,
    `${APP_ORIGIN}/%2E%2E%5C%2E%2E%5Csecret.txt`,
    `${APP_ORIGIN}/..%5Csecret.txt`,
    `${APP_ORIGIN}/assets/..%2f..%2fsecret.txt`,
    `${APP_ORIGIN}/assets\\..\\..\\secret.txt`,
    `${APP_ORIGIN}/C:/Windows/win.ini`,
    `${APP_ORIGIN}/C%3A%5CWindows%5Cwin.ini`,
    `${APP_ORIGIN}/%00.html`,
    `${APP_ORIGIN}/index.html%00.png`,
    `${APP_ORIGIN}//server/share/file`,
    'magnus://evil/index.html',
    'magnus://app.evil.com/index.html',
    'magnus://user@app/index.html',
    'http://app/index.html',
    'file:///C:/Windows/win.ini',
    'not a url',
  ]) {
    it(`rejects ${bad}`, () => {
      const r = resolveAppAsset(bad, ROOT);
      // either refused, or (for ".." that the URL parser already normalised away) still strictly inside the root
      if (r !== null) expect(inside(r)).toBe(true);
      else expect(r).toBeNull();
    });
  }

  it('never returns a path outside the root, whatever the input', () => {
    const attempts = ['/..', '/../..', '/%2e%2e', '/a/../../b', '/./../x', '/%2e%2e%2f%2e%2e%2fx', '/..%2f', '/..%5c..%5c'];
    for (const a of attempts) {
      const r = resolveAppAsset(`${APP_ORIGIN}${a}`, ROOT);
      if (r !== null) expect(inside(r), a).toBe(true);
    }
  });

  it('refuses encoded traversal outright (not just stays inside)', () => {
    expect(resolveAppAsset(`${APP_ORIGIN}/%2e%2e/%2e%2e/secret.txt`, ROOT)).toBeNull();
    expect(resolveAppAsset(`${APP_ORIGIN}/..%5Csecret.txt`, ROOT)).toBeNull();
    expect(resolveAppAsset(`${APP_ORIGIN}/C:/Windows/win.ini`, ROOT)).toBeNull();
    expect(resolveAppAsset(`${APP_ORIGIN}/%00.html`, ROOT)).toBeNull();
    expect(resolveAppAsset('magnus://evil/index.html', ROOT)).toBeNull();
  });
});
