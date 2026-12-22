import { describe, expect, it } from 'vitest';
import { createMainWindowOptions, createWebPreferences } from '../src/app/main/web-preferences.js';

const PRELOAD = 'C:\\MAGNUS\\out\\preload\\index.cjs';

describe('createWebPreferences (the only place where webPreferences are made)', () => {
  const wp = createWebPreferences({ preloadPath: PRELOAD, devTools: false });

  it('has the required security values', () => {
    expect(wp.contextIsolation).toBe(true);
    expect(wp.nodeIntegration).toBe(false);
    expect(wp.sandbox).toBe(true);
    expect(wp.webSecurity).toBe(true);
    expect(wp.allowRunningInsecureContent).toBe(false);
  });

  it('keeps Node out of workers, subframes and webviews', () => {
    expect(wp.nodeIntegrationInWorker).toBe(false);
    expect(wp.nodeIntegrationInSubFrames).toBe(false);
    expect(wp.webviewTag).toBe(false);
    expect(wp.experimentalFeatures).toBe(false);
  });

  it('uses the given preload and nothing else is added silently', () => {
    expect(wp.preload).toBe(PRELOAD);
    expect(Object.keys(wp).sort()).toEqual(
      [
        'allowRunningInsecureContent',
        'contextIsolation',
        'devTools',
        'experimentalFeatures',
        'nodeIntegration',
        'nodeIntegrationInSubFrames',
        'nodeIntegrationInWorker',
        'preload',
        'sandbox',
        'webSecurity',
        'webviewTag',
      ].sort(),
    );
  });

  it('DevTools are off unless the development flag is given', () => {
    expect(wp.devTools).toBe(false);
    expect(createWebPreferences({ preloadPath: PRELOAD, devTools: true }).devTools).toBe(true);
  });

  it('refuses a relative preload path', () => {
    expect(() => createWebPreferences({ preloadPath: 'preload.cjs', devTools: false })).toThrow(/absolute/);
  });

  it('the security values cannot be overridden through extra options', () => {
    const evil = createWebPreferences({ preloadPath: PRELOAD, devTools: false, nodeIntegration: true, sandbox: false } as never);
    expect(evil.nodeIntegration).toBe(false);
    expect(evil.sandbox).toBe(true);
  });
});

describe('createMainWindowOptions', () => {
  it('takes webPreferences only from the factory and starts hidden', () => {
    const o = createMainWindowOptions({ preloadPath: PRELOAD, iconPath: 'C:\\MAGNUS\\assets\\icon.ico', devTools: false });
    expect(o.webPreferences).toEqual(createWebPreferences({ preloadPath: PRELOAD, devTools: false }));
    expect(o.show).toBe(false);
    expect(o.icon).toBe('C:\\MAGNUS\\assets\\icon.ico');
  });
});

import { createApprovalWindowOptions } from '../src/app/main/web-preferences.js';

describe('createApprovalWindowOptions', () => {
  const o = createApprovalWindowOptions({ preloadPath: PRELOAD, iconPath: 'C:\MAGNUS\assets\icon.ico', devTools: false });

  it('takes webPreferences only from the factory (the same security values as the main window)', () => {
    expect(o.webPreferences).toEqual(createWebPreferences({ preloadPath: PRELOAD, devTools: false }));
    expect(o.webPreferences!.sandbox).toBe(true);
    expect(o.webPreferences!.contextIsolation).toBe(true);
    expect(o.webPreferences!.nodeIntegration).toBe(false);
  });

  it('is a separate, always-on-top window that starts hidden, with its own title', () => {
    expect(o.alwaysOnTop).toBe(true);
    expect(o.show).toBe(false);
    expect(o.title).toMatch(/одобрение/i);
    expect(o.webPreferences!.preload).toBe(PRELOAD);
  });

  it('cannot be turned into something looser by extra options', () => {
    const evil = createApprovalWindowOptions({ preloadPath: PRELOAD, iconPath: 'x', devTools: false, webPreferences: { sandbox: false } } as never);
    expect(evil.webPreferences!.sandbox).toBe(true);
  });
});

import { createAccessWindowOptions } from '../src/app/main/web-preferences.js';

describe('createAccessWindowOptions', () => {
  const o = createAccessWindowOptions({ preloadPath: PRELOAD, iconPath: 'C:\\MAGNUS\\assets\\icon.ico', devTools: false });

  it('takes webPreferences only from the factory (the same security values)', () => {
    expect(o.webPreferences).toEqual(createWebPreferences({ preloadPath: PRELOAD, devTools: false }));
    expect(o.webPreferences!.sandbox).toBe(true);
    expect(o.webPreferences!.contextIsolation).toBe(true);
    expect(o.webPreferences!.nodeIntegration).toBe(false);
  });

  it('is its own window that starts hidden, with its own title', () => {
    expect(o.show).toBe(false);
    expect(o.title).toMatch(/доступ/i);
    expect(o.webPreferences!.preload).toBe(PRELOAD);
  });

  it('cannot be turned into something looser by extra options', () => {
    const evil = createAccessWindowOptions({ preloadPath: PRELOAD, iconPath: 'x', devTools: false, webPreferences: { sandbox: false } } as never);
    expect(evil.webPreferences!.sandbox).toBe(true);
  });
});
