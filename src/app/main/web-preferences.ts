import path from 'node:path';
import type { BrowserWindowConstructorOptions, WebPreferences } from 'electron';

export interface WebPreferencesInput {
  /** Absolute path of the built preload script. */
  preloadPath: string;
  /** DevTools: false in a normal run, true only with the development flag. */
  devTools: boolean;
}

/**
 * The only place where webPreferences are created. The security values are literals:
 * nothing the caller passes can weaken them (extra properties are ignored).
 */
export function createWebPreferences(input: WebPreferencesInput): WebPreferences {
  if (!path.isAbsolute(input.preloadPath)) throw new Error('preloadPath must be an absolute path');
  return {
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webSecurity: true,
    allowRunningInsecureContent: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    webviewTag: false,
    experimentalFeatures: false,
    devTools: input.devTools === true,
    preload: input.preloadPath,
  };
}

/** Must match --color-bg in tokens.css: it is the colour the window shows before the page is painted. */
export const WINDOW_BACKGROUND = '#0b1118';

/** Height of the title bar overlay; must match --titlebar-height in tokens.css. */
export const TITLEBAR_HEIGHT = 48;
const TITLEBAR_SYMBOL_COLOR = '#d6e3ef'; // light symbols of the system buttons, as --color-text

export function createMainWindowOptions(input: WebPreferencesInput & { iconPath: string }): BrowserWindowConstructorOptions {
  return {
    title: 'M.A.G.N.U.S',
    width: 1100,
    height: 760,
    minWidth: 720,
    minHeight: 520,
    show: false, // shown on ready-to-show: no white flash
    backgroundColor: WINDOW_BACKGROUND,
    // the native Windows 11 frame (system buttons, snap layouts) without the white title: the page draws its own bar under the overlay
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: WINDOW_BACKGROUND, symbolColor: TITLEBAR_SYMBOL_COLOR, height: TITLEBAR_HEIGHT },
    autoHideMenuBar: true,
    icon: input.iconPath,
    webPreferences: createWebPreferences(input),
  };
}

/** The approval window: small, always on top, hidden until there is something to decide. Same security values. */
export function createApprovalWindowOptions(input: WebPreferencesInput & { iconPath: string }): BrowserWindowConstructorOptions {
  return {
    title: 'M.A.G.N.U.S: запрос на одобрение',
    width: 560,
    height: 680,
    minWidth: 480,
    minHeight: 520,
    show: false,
    alwaysOnTop: true,
    backgroundColor: '#1a0d10', // must match the approval page background (approval.css)
    autoHideMenuBar: true,
    icon: input.iconPath,
    webPreferences: createWebPreferences(input),
  };
}

/** The access window: where level 2 is chosen and confirmed. Its own frame and title, hidden until opened. Same security values. */
export function createAccessWindowOptions(input: WebPreferencesInput & { iconPath: string }): BrowserWindowConstructorOptions {
  return {
    title: 'M.A.G.N.U.S: доступ к файлам',
    width: 620,
    height: 720,
    minWidth: 480,
    minHeight: 520,
    show: false,
    backgroundColor: WINDOW_BACKGROUND,
    autoHideMenuBar: true,
    icon: input.iconPath,
    webPreferences: createWebPreferences(input),
  };
}
