import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HOST_TOOLS } from '../src/app/shared/browser.js';
import { browserLoginSchema, browserProfileSetSchema } from '../src/app/shared/browser.js';
import { toAgentSchema } from '../src/app/shared/agent-protocol.js';

const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)]));
const sources = walk('src').filter((f) => /\.(ts|tsx)$/.test(f));
const read = (f: string) => readFileSync(f, 'utf8');

describe('the sign-ins of the owner: the agent has no way to them', () => {
  it('the window to sign in is made by main only, and only index.ts imports it', () => {
    const importers = sources.filter((f) => /login-window/.test(read(f)) && !f.endsWith('login-window.ts'));
    expect(importers.map((f) => f.replace(/\\/g, '/'))).toEqual(['src/app/main/index.ts']);
  });

  it('nothing of the agent process or of the tools of the model knows the profile, the sign-in window or the cookie store', () => {
    for (const f of sources.filter((x) => /src[\\/](mastra|app[\\/]agent|core)[\\/]/.test(x))) {
      expect(read(f), f).not.toMatch(/profile-store|profile-service|login-window|browser-profile|magnus-profile|safeStorage/);
    }
  });

  it('the agent can call no tool that opens the window, switches the profile or clears it', () => {
    expect([...HOST_TOOLS].sort()).toEqual(['browser_back', 'browser_click', 'browser_links', 'browser_open', 'browser_read', 'browser_scroll', 'browser_screenshot', 'browser_search', 'browser_type', 'memory_propose'].sort());
    const proto = read('src/app/shared/agent-protocol.ts');
    expect(proto).not.toMatch(/profile|login|cookie/i);
    expect(toAgentSchema.safeParse({ type: 'browser_profile', enabled: true }).success).toBe(false);
  });

  it('the cookies are never in the journal text, the environment or an error: the code that handles them logs nothing', () => {
    for (const f of ['src/app/main/browser/profile-store.ts', 'src/app/main/browser/profile-service.ts', 'src/app/main/browser/login-window.ts']) {
      const code = read(f);
      expect(code, f).not.toMatch(/console\.|process\.env|\.log\.(info|warn|error)|log\(/);
    }
    const service = read('src/app/main/browser/profile-service.ts');
    const appends = service.match(/actionLog\.append\(\{[^}]*\}[^)]*\)/g) ?? [];
    expect(appends.length).toBeGreaterThan(0);
    for (const a of appends) expect(a).not.toMatch(/cookie|session|password|secret/i);
  });

  it('the page may only ask with exact fields: no address of a file, no extra property', () => {
    expect(browserProfileSetSchema.safeParse({ enabled: true, accepted: true }).success).toBe(true);
    expect(browserProfileSetSchema.safeParse({ enabled: true }).success).toBe(false);
    expect(browserProfileSetSchema.safeParse({ enabled: true, accepted: true, cookies: [] }).success).toBe(false);
    expect(browserLoginSchema.safeParse({ url: 'https://example.com' }).success).toBe(true);
    expect(browserLoginSchema.safeParse({ url: 'https://example.com', extra: 1 }).success).toBe(false);
    expect(browserLoginSchema.safeParse({ url: '' }).success).toBe(false);
  });

  it('the window to sign in has no preload and no Node, and is sandboxed', () => {
    const code = read('src/app/main/browser/login-window.ts');
    expect(code).toMatch(/nodeIntegration: false/);
    expect(code).toMatch(/sandbox: true/);
    expect(code).toMatch(/contextIsolation: true/);
    expect(code).not.toMatch(/preload:/);
    expect(code).toMatch(/setWindowOpenHandler\(\(\) => \(\{ action: 'deny' \}\)\)/);
  });

  it('the profile is a memory session saved by our code: no "persist:" partition anywhere', () => {
    for (const f of sources) expect(read(f), f).not.toMatch(/persist:/);
  });
});
