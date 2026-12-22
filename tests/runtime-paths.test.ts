import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { protectCodeRoot, resolveRuntimeRoots } from '../src/app/main/runtime-paths.js';
import { defaultZoneConfig } from '../src/security/zones.js';

// Stage 5 / installer: in the installed app the code lives in a read-only archive (resources\app.asar) under the install folder,
// and everything that is written (sandbox, logs, data, the history) lives in the userData folder of the owner.
// In development both are the project folder, as before.

describe('resolveRuntimeRoots', () => {
  it('development: the code and the data are one folder (the project)', () => {
    const r = resolveRuntimeRoots({ isPackaged: false, appPath: 'C:\\MAGNUS', userData: 'C:\\Users\\a\\AppData\\Roaming\\magnus' });
    expect(r).toEqual({ codeRoot: 'C:\\MAGNUS', dataRoot: 'C:\\MAGNUS', packaged: false });
  });

  it('installed: the code is the archive, the data is userData', () => {
    const r = resolveRuntimeRoots({ isPackaged: true, appPath: 'C:\\Users\\a\\AppData\\Local\\Programs\\Magnus\\resources\\app.asar', userData: 'C:\\Users\\a\\AppData\\Roaming\\Magnus' });
    expect(r.packaged).toBe(true);
    expect(r.codeRoot).toBe('C:\\Users\\a\\AppData\\Local\\Programs\\Magnus\\resources\\app.asar');
    expect(r.dataRoot).toBe('C:\\Users\\a\\AppData\\Roaming\\Magnus');
  });

  it('installed: the data folder is never inside the code folder (nothing is written into the archive)', () => {
    expect(() => resolveRuntimeRoots({ isPackaged: true, appPath: 'C:\\x\\app.asar', userData: 'C:\\x\\app.asar\\data' })).toThrow();
    expect(() => resolveRuntimeRoots({ isPackaged: true, appPath: 'C:\\x\\app.asar', userData: 'C:\\x\\app.asar' })).toThrow();
  });

  it('installed: an empty or relative userData is refused', () => {
    expect(() => resolveRuntimeRoots({ isPackaged: true, appPath: 'C:\\x\\app.asar', userData: '' })).toThrow();
    expect(() => resolveRuntimeRoots({ isPackaged: true, appPath: 'C:\\x\\app.asar', userData: 'data' })).toThrow();
  });
});

describe('protectCodeRoot', () => {
  const env = { SystemDrive: 'C:', SystemRoot: 'C:\\Windows', USERPROFILE: 'C:\\Users\\a' };

  it('adds the install folder to the forbidden list when the app is installed', () => {
    const base = defaultZoneConfig('C:\\Users\\a\\AppData\\Roaming\\Magnus', env);
    const zones = protectCodeRoot(base, { codeRoot: 'C:\\Users\\a\\AppData\\Local\\Programs\\Magnus\\resources\\app.asar', packaged: true });
    expect(zones.protectedPaths).toContain(path.resolve('C:\\Users\\a\\AppData\\Local\\Programs\\Magnus'));
    // everything that was forbidden stays forbidden
    for (const p of base.protectedPaths) expect(zones.protectedPaths).toContain(p);
    expect(zones.sandbox).toBe(base.sandbox);
    expect(zones.systemDirs).toEqual(base.systemDirs);
  });

  it('does not change anything in development (the project root rules already cover the code)', () => {
    const base = defaultZoneConfig('C:\\MAGNUS', env);
    expect(protectCodeRoot(base, { codeRoot: 'C:\\MAGNUS', packaged: false })).toEqual(base);
  });

  it('does not mutate its input', () => {
    const base = defaultZoneConfig('C:\\Users\\a\\AppData\\Roaming\\Magnus', env);
    const before = [...base.protectedPaths];
    protectCodeRoot(base, { codeRoot: 'C:\\Users\\a\\AppData\\Local\\Programs\\Magnus\\resources\\app.asar', packaged: true });
    expect([...base.protectedPaths]).toEqual(before);
  });
});
