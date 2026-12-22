import { describe, expect, it } from 'vitest';
import { findForbiddenEntries } from '../scripts/verify-package/rules.mjs';

// The rules by which the content of the installed package (app.asar) is judged. Pure: a list of paths in, a list of problems out.

describe('findForbiddenEntries', () => {
  const good = ['/package.json', '/out', '/out/main', '/out/main/index.js', '/out/main/agent.js', '/out/preload/index.cjs', '/out/renderer/index.html', '/assets', '/assets/icon.ico', '/node_modules/zod/index.js', '/node_modules/ai/dist/index.js'];

  it('passes a clean package', () => {
    expect(findForbiddenEntries(good)).toEqual([]);
  });

  it('finds the folders of the development tree at the top', () => {
    for (const dir of ['tests', 'docs', '.git', 'src', 'scripts', 'data', 'logs', 'sandbox', 'ui-shots', 'release', 'test-zone', '.claude']) {
      expect(findForbiddenEntries([...good, `/${dir}/x.txt`]).length, dir).toBeGreaterThan(0);
    }
  });

  it('finds a top-level file that is not on the short list', () => {
    expect(findForbiddenEntries([...good, '/CLAUDE.md']).length).toBeGreaterThan(0);
    expect(findForbiddenEntries([...good, '/.env']).length).toBeGreaterThan(0);
    expect(findForbiddenEntries([...good, '/package-lock.json']).length).toBeGreaterThan(0);
  });

  it('finds keys, databases and git folders anywhere, node_modules included', () => {
    for (const bad of ['/out/main/.env', '/out/.env.local', '/node_modules/x/secret.key', '/node_modules/x/cert.pem', '/out/state.db', '/out/state.db-wal', '/out/state.db-shm', '/node_modules/x/.git/config', '/node_modules/x/data.sqlite']) {
      expect(findForbiddenEntries([...good, bad]).length, bad).toBeGreaterThan(0);
    }
  });

  it('does not take a harmless name for a problem (docs inside a dependency is its own business)', () => {
    expect(findForbiddenEntries([...good, '/node_modules/x/docs/readme.md', '/node_modules/x/environment.js'])).toEqual([]);
  });

  it('is case-insensitive and understands both kinds of slashes', () => {
    expect(findForbiddenEntries([...good, '\\Tests\\a.test.ts']).length).toBeGreaterThan(0);
    expect(findForbiddenEntries([...good, '/OUT/.ENV']).length).toBeGreaterThan(0);
  });

  it('wants the package to have the app, the preload, the renderer, the agent and the icons', () => {
    const missing = findForbiddenEntries(['/package.json', '/out/main/index.js']);
    expect(missing.some((m: string) => /agent\.js/.test(m))).toBe(true);
    expect(missing.some((m: string) => /preload/.test(m))).toBe(true);
    expect(missing.some((m: string) => /renderer/.test(m))).toBe(true);
    expect(missing.some((m: string) => /icon\.ico/.test(m))).toBe(true);
  });
});
