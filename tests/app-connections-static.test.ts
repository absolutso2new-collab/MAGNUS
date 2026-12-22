import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('the connections window code', () => {
  it('keeps no value anywhere but in the local state of one field: no storage, no globals, no console', () => {
    for (const f of ['src/app/renderer/components/ConnectionsBox.tsx', 'src/app/renderer/useConnections.ts']) {
      const src = readFileSync(f, 'utf8');
      expect(src, f).not.toMatch(/localStorage|sessionStorage|indexedDB|window\.\w+\s*=|console\./);
    }
  });

  it('the shared panel types have no field for a value', () => {
    const src = readFileSync('src/app/shared/connections.ts', 'utf8');
    const row = src.slice(src.indexOf('export interface ConnectionRow'), src.indexOf('export type ApplyState'));
    expect(row).not.toMatch(/\bvalue\b\s*[?:]/);
    const probe = src.slice(src.indexOf('export interface ProbeResult'));
    expect(probe).not.toMatch(/\b(value|key|proxy|url|address)\b\s*[?:]/i);
  });
});
