import { randomUUID } from 'node:crypto';
import { BrowserWindow, session as electronSession } from 'electron';
import type { RawSnapshot } from './page-text.js';
import type { BrowserDriver, DriverFactory, DriverHooks, DriverOptions } from './browser-service.js';
import { clickScript, EXTRACT_SCRIPT, scrollScript, typeScript } from './page-script.js';
import { installBrowserSession, type GuardedSession } from './session-guard.js';

/** The isolated world of the page in which the scripts of Magnus run (not the world of the page's own scripts). */
const WORLD = 1017;
const SETTLE_MS = 600;

/**
 * The page of the browser of Magnus: a window nobody sees, with its own session that exists in memory only (no sign-ins of the
 * owner, no cookies from earlier runs, nothing is written to disk), no preload and no Node, the sandbox and context isolation on,
 * every permission refused, no downloads, no pop-up windows, no dialogs. One page at a time. The rules about addresses are in
 * `session-guard.ts`; this file only makes the window and drives it.
 */
export const createElectronDriver: DriverFactory = async (hooks: DriverHooks, options: DriverOptions): Promise<BrowserDriver> => {
  // a name without the persistent-storage prefix is a session in memory. Normally each driver has a new one, so nothing carries over;
  // with the owner's sign-ins (level 3 and the switch) the page uses the one shared session of the profile, which the app fills and saves itself
  const partition = options.persistent === true ? 'magnus-profile' : `magnus-browser-${randomUUID()}`;
  const ses = electronSession.fromPartition(partition);
  let violated: string | undefined;
  installBrowserSession(ses as unknown as GuardedSession, hooks, {
    maxPageBytes: options.maxPageBytes,
    onViolation: (reason) => {
      violated = reason;
      if (!win.isDestroyed()) {
        win.webContents.stop();
        void win.webContents.loadURL('about:blank').catch(() => undefined);
      }
    },
  });
  ses.setSpellCheckerEnabled(false);
  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 800,
    frame: false,
    skipTaskbar: true,
    focusable: false,
    webPreferences: {
      partition,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webviewTag: false,
      experimentalFeatures: false,
      devTools: false,
      disableDialogs: true,
      spellcheck: false,
      autoplayPolicy: 'user-gesture-required',
    },
  });
  const contents = win.webContents;
  ses.setUserAgent(contents.getUserAgent().replace(/\s?(Electron|magnus)\/[\d.]+/gi, ''));
  contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp'); // F14: a page cannot learn the addresses of this computer or probe the local network over WebRTC
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-attach-webview', (e) => e.preventDefault());
  contents.setAudioMuted(true);

  const assertOk = () => {
    if (win.isDestroyed()) throw new Error('Браузер закрыт');
    if (violated !== undefined) throw new Error('Страница остановлена защитой браузера');
  };

  const waitFinish = (ms: number): Promise<void> =>
    new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        contents.removeListener('did-finish-load', finish);
        contents.removeListener('did-fail-load', finish);
        resolve();
      };
      const timer = setTimeout(() => {
        if (!contents.isDestroyed()) contents.stop();
        finish();
      }, ms);
      contents.once('did-finish-load', finish);
      contents.on('did-fail-load', finish);
      if (!contents.isLoading()) finish();
    });

  const here = (): { url: string; title: string } => ({ url: contents.getURL(), title: contents.getTitle() });
  const inPage = <T>(code: string): Promise<T> => contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code }]) as Promise<T>;

  return {
    async navigate(url) {
      violated = undefined;
      assertOk();
      let failure: string | undefined;
      const onFail = (_e: unknown, code: number, description: string, _url: string, isMain: boolean) => {
        if (isMain && code !== -3) failure = description;
      };
      contents.on('did-fail-load', onFail);
      try {
        void contents.loadURL(url).catch(() => undefined);
        await waitFinish(options.navTimeoutMs);
      } finally {
        contents.removeListener('did-fail-load', onFail);
      }
      assertOk();
      if (failure !== undefined) throw new Error(failure);
      const now = here();
      const refusal = await hooks.checkRequest(now.url, 'main');
      if (refusal !== undefined) {
        void contents.loadURL('about:blank').catch(() => undefined);
        throw new Error(refusal);
      }
      return now;
    },
    async snapshot() {
      assertOk();
      return await inPage<RawSnapshot>(EXTRACT_SCRIPT);
    },
    async screenshot() {
      assertOk();
      const image = await contents.capturePage();
      if (image.isEmpty()) return undefined;
      const size = image.getSize();
      const small = size.width > 1024 ? image.resize({ width: 1024 }) : image;
      const out = small.getSize();
      return { png: new Uint8Array(small.toPNG()), width: out.width, height: out.height };
    },
    async scroll(direction) {
      assertOk();
      await inPage(scrollScript(direction));
    },
    async back() {
      assertOk();
      if (!contents.navigationHistory.canGoBack()) return undefined;
      contents.navigationHistory.goBack();
      await waitFinish(options.navTimeoutMs);
      assertOk();
      return here();
    },
    async click(n) {
      assertOk();
      const started = new Promise<boolean>((resolve) => {
        const t = setTimeout(() => resolve(false), SETTLE_MS);
        contents.once('did-start-navigation', () => {
          clearTimeout(t);
          resolve(true);
        });
      });
      const r = await inPage<{ ok: boolean }>(clickScript(n));
      if (!r.ok) return { ok: false, ...here() };
      if (await started) await waitFinish(options.navTimeoutMs);
      assertOk();
      return { ok: true, ...here() };
    },
    async type(n, text) {
      assertOk();
      const r = await inPage<{ ok: boolean }>(typeScript(n, text));
      return { ok: r.ok };
    },
    currentUrl: () => (win.isDestroyed() ? '' : contents.getURL()),
    async destroy() {
      try {
        if (!win.isDestroyed()) {
          contents.stop();
          win.destroy();
        }
      } catch {
        // already gone
      }
      try {
        // the shared session of the sign-ins keeps its cookies in memory (the app saves them encrypted and wipes them when level 3 ends)
        if (options.persistent !== true) await ses.clearStorageData();
        await ses.clearCache();
        await ses.clearAuthCache();
        await ses.clearHostResolverCache();
        ses.closeAllConnections?.();
      } catch {
        // the session is dropped with the window anyway: it was in memory
      }
    },
  };
};
