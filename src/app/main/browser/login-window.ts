import { BrowserWindow, session as electronSession } from 'electron';
import { assertPublicConnection, assertPublicUrl, hostOf, WebDeniedError, type Resolver } from '../../../security/web-guard.js';
import { MAX_PAGE_BYTES, type DriverHooks } from './browser-service.js';
import { installBrowserSession, type GuardedSession } from './session-guard.js';

/**
 * The window in which the OWNER signs in by hand (level 3, the switch "Запоминать мои входы"). It shows an ordinary page in the shared
 * session of the profile; the agent has no handle on it: nothing here is exported except the two functions that open and close it,
 * and they are called from the owner's button only. Same walls as the browser of Magnus: public addresses only, no downloads, no
 * permissions, no pop-ups, no Node and no preload. What is typed here never reaches the agent, the journal or the page text.
 */
export function createLoginWindow(deps: { resolver: Resolver; onClosed: () => void }) {
  let win: BrowserWindow | undefined;

  const hooks: DriverHooks = {
    async checkRequest(url) {
      try {
        await assertPublicUrl(url, deps.resolver);
        return undefined;
      } catch (e) {
        return e instanceof WebDeniedError ? e.message : 'Адрес отклонён.';
      }
    },
    checkConnection(ip, url) {
      try {
        assertPublicConnection(ip);
        return undefined;
      } catch (e) {
        void hostOf(url);
        return e instanceof WebDeniedError ? e.message : 'Соединение отклонено.';
      }
    },
    onBlocked() {
      // the owner sees that the page did not load; nothing is written about the address
    },
  };

  return {
    async open(url: string): Promise<void> {
      if (win && !win.isDestroyed()) {
        win.focus();
        await win.webContents.loadURL(url).catch(() => undefined);
        return;
      }
      const ses = electronSession.fromPartition('magnus-profile');
      installBrowserSession(ses as unknown as GuardedSession, hooks, {
        maxPageBytes: MAX_PAGE_BYTES,
        onViolation: () => {
          if (win && !win.isDestroyed()) void win.webContents.loadURL('about:blank').catch(() => undefined);
        },
      });
      const w = new BrowserWindow({
        width: 1100,
        height: 800,
        title: 'Вход в аккаунт вручную: Магнус в этом окне ничего не делает',
        autoHideMenuBar: true,
        webPreferences: {
          partition: 'magnus-profile',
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
          spellcheck: false,
        },
      });
      win = w;
      w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      w.webContents.on('will-navigate', (event, target) => {
        if (!/^https:\/\//i.test(target)) event.preventDefault();
      });
      w.on('closed', () => {
        win = undefined;
        deps.onClosed();
      });
      await w.webContents.loadURL(url).catch(() => undefined);
    },
    close(): void {
      if (win && !win.isDestroyed()) win.close();
    },
  };
}
