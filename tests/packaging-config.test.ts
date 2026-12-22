import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The installer is configured in one file. These checks are about what the package may and may not contain, and how it installs.

const config = JSON.parse(readFileSync('electron-builder.json', 'utf8')) as Record<string, any>;
const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as Record<string, any>;

describe('fuses of the build (stage 8)', () => {
  it('RunAsNode is off, the integrity of the archive is checked, only the archive is loaded', () => {
    expect(config.electronFuses).toMatchObject({ runAsNode: false, enableEmbeddedAsarIntegrityValidation: true, onlyLoadAppFromAsar: true });
  });
  it("the marker for the warning is set by the build config", () => {
    expect(config.extraMetadata).toEqual({ magnusFuses: true });
  });
  it('the per-machine config extends it and does not switch a fuse back', () => {
    const machine = JSON.parse(readFileSync('electron-builder.machine.json', 'utf8')) as Record<string, any>;
    expect(machine.extends).toBe('./electron-builder.json');
    expect(machine.electronFuses).toBeUndefined();
  });
  it('the app does not need RunAsNode: nothing starts the executable as plain Node', () => {
    const files = ['src/app/main/index.ts', 'src/app/main/agent-client.ts', 'src/app/main/mcp/process.ts'];
    for (const f of files) expect(readFileSync(f, 'utf8')).not.toMatch(/ELECTRON_RUN_AS_NODE\s*[:=]\s*['"]?1/);
  });
});

describe('electron-builder.json', () => {
  it('names the app Magnus, with the icon from assets, output in release\\', () => {
    expect(config.productName).toBe('Magnus');
    expect(config.directories.output).toBe('release');
    expect(config.win.icon).toBe('assets/icon.ico');
    expect(existsSync('assets/icon.ico')).toBe(true);
    expect(config.asar).toBe(true);
  });

  it('installs for one user without administrator rights, with both shortcuts', () => {
    expect(config.win.target).toEqual([{ target: 'nsis', arch: ['x64'] }]);
    expect(config.win.requestedExecutionLevel).toBe('asInvoker');
    expect(config.nsis.perMachine).toBe(false);
    expect(config.nsis.allowElevation).toBe(false);
    expect(config.nsis.createDesktopShortcut).toBe(true);
    expect(config.nsis.createStartMenuShortcut).toBe(true);
    expect(config.nsis.shortcutName).toBe('Magnus');
  });

  it('does not sign the code (there is no certificate) and does not publish anything', () => {
    expect(config.win.certificateFile).toBeUndefined();
    expect(config.win.certificateSubjectName).toBeUndefined();
    expect(config.publish).toBeNull();
  });

  it('packs only the built app, the assets and the production dependencies', () => {
    const files: string[] = config.files;
    expect(files).toContain('out/**/*');
    expect(files).toContain('assets/**/*');
    expect(files).toContain('package.json');
    // nothing of the development tree is allowed in
    for (const bad of ['tests', 'docs', '.git', 'src', 'scripts', 'data', 'logs', 'sandbox', 'ui-shots', 'release', '.env', 'test-zone']) {
      expect(files.some((f) => f === bad || f.startsWith(`${bad}/`) || f.startsWith(`./${bad}`)), bad).toBe(false);
    }
  });

  it('keeps keys, databases, logs and sources out of the package by exclusion too', () => {
    const files: string[] = config.files;
    for (const pattern of ['!**/.env', '!**/.env.*', '!**/*.key', '!**/*.pem', '!**/*.db', '!**/*.sqlite', '!**/*.db-wal', '!**/*.db-shm', '!**/*.map', '!**/*.ts', '!**/.git/**', '!**/tests/**', '!**/docs/**']) {
      expect(files, pattern).toContain(pattern);
    }
  });

  it('unpacks the native modules (they cannot be loaded from inside an archive)', () => {
    expect(config.asarUnpack).toContain('**/*.node');
  });
});

describe('package.json', () => {
  it('has electron-builder as the one new dependency, with an exact version', () => {
    expect(pkg.devDependencies['electron-builder']).toMatch(/^\d+\.\d+\.\d+$/);
    expect(pkg.dependencies['electron-builder']).toBeUndefined();
  });

  it('has the dist command and the app metadata of the installer', () => {
    expect(pkg.scripts.dist).toMatch(/electron-vite build/);
    expect(pkg.scripts.dist).toMatch(/electron-builder/);
    expect(pkg.scripts.dist).toMatch(/--config electron-builder\.json/);
    expect(pkg.productName).toBe('Magnus');
    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(typeof pkg.author).toBe('string');
    expect(typeof pkg.description).toBe('string');
  });
});

describe('.gitignore', () => {
  it('ignores release\\', () => {
    const lines = readFileSync('.gitignore', 'utf8').split(/\r?\n/);
    expect(lines).toContain('/release'); // anchored: the folder scripts/release (the preflight of the build) must stay in git
    expect(lines).toContain('/release-machine');
    expect(lines).not.toContain('release');
  });
});
