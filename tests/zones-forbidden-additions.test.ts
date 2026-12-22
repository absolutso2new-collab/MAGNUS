import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultZoneConfig, judgePath, type ZoneConfig } from '../src/security/zones.js';
import { makeTmpProject, type TmpProject } from './helpers.js';

// Audit 2, list of the docs: the forbidden list also names "Login Data For Account" (Chrome), Telegram "tdata"
// and the gcloud configuration (tokens), inside the profile and outside it.

let p: TmpProject;
let other: string;
let profile: string;
beforeEach(() => {
  p = makeTmpProject();
  other = realpathSync(mkdtempSync(join(tmpdir(), 'magnus-other-')));
  profile = join(p.root, 'home', 'user');
  mkdirSync(profile, { recursive: true });
});
afterEach(() => {
  p.cleanup();
  rmSync(other, { recursive: true, force: true });
});

const cfg = (): ZoneConfig => ({ ...defaultZoneConfig(p.root, { USERPROFILE: profile }), sandbox: p.sandbox });
const refused = (input: string, mode: 'read' | 'write') => {
  try {
    judgePath(input, mode, cfg());
  } catch {
    return true;
  }
  return false;
};

describe('forbidden for reading and writing, inside and outside the profile', () => {
  const places: [string, () => string][] = [
    ['outside the profile', () => other],
    ['inside the profile', () => join(profile, 'AppData', 'Local')],
  ];
  const secrets: string[][] = [
    ['Google', 'Chrome', 'User Data', 'Default', 'Login Data For Account'],
    ['Login Data For Account'],
    ['login data for account'], // letter case does not matter
    ['Telegram Desktop', 'tdata', 'D877F783D5D3EF8C', 'map0'],
    ['tdata'],
    ['TDATA', 'key_datas'],
    ['.config', 'gcloud', 'credentials.db'],
    ['.config', 'gcloud', 'application_default_credentials.json'],
    ['.config', 'gcloud'],
    ['gcloud', 'access_tokens.db'], // the Windows place: %APPDATA%\gcloud
  ];
  for (const mode of ['read', 'write'] as const) {
    for (const [where, baseOf] of places) {
      it.each(secrets)(`${mode} ${where}: %s`, (...parts) => {
        const base = baseOf();
        // the Windows place of gcloud sits under Roaming; the others are tested as they are
        const full = parts[0] === 'gcloud' ? join(base, 'Roaming', ...parts) : join(base, ...parts);
        expect(refused(full, mode)).toBe(true);
      });
    }
  }
  it('the gcloud config in the root of the profile (.config) is refused as before', () => {
    expect(refused(join(profile, '.config', 'gcloud', 'credentials.db'), 'read')).toBe(true);
  });
  it('the Windows place %APPDATA%\\gcloud in the profile is refused', () => {
    expect(refused(join(profile, 'AppData', 'Roaming', 'gcloud', 'credentials.db'), 'read')).toBe(true);
  });
});

describe('ordinary neighbours are not refused', () => {
  it('a folder "gcloud-notes" and a file "tdata.txt" are fine outside the profile', () => {
    expect(refused(join(other, 'gcloud-notes', 'a.txt'), 'read')).toBe(false);
    expect(refused(join(other, 'tdata.txt'), 'read')).toBe(false);
  });
  it('a plain "Login Data" is still refused and "Login" is not', () => {
    expect(refused(join(other, 'Login Data'), 'read')).toBe(true);
    expect(refused(join(other, 'Login'), 'read')).toBe(false);
  });
});
