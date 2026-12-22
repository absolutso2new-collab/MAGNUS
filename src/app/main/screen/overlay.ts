import { BrowserWindow } from 'electron';
import type { Monitor } from './coords.js';
import { badgeText } from './overlay-text.js';

/** Static content only (text pushed by reloading a data URL): no preload, no IPC, nothing the page itself can run or fetch. */
const CSP = "default-src 'none'; style-src 'unsafe-inline'";

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function pageOf(text: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CSP}">
<style>
html,body{margin:0;background:transparent;overflow:hidden;}
.frame{position:fixed;inset:0;border:6px solid #f0b94d;box-sizing:border-box;}
.badge{position:fixed;top:16px;left:16px;background:#1a140a;color:#f0b94d;border:1px solid #f0b94d;border-radius:8px;padding:8px 14px;font:600 14px/1.4 "Segoe UI",sans-serif;white-space:nowrap;}
</style></head>
<body><div class="frame"></div><div class="badge">${escapeHtml(text)}</div></body></html>`;
}

const urlOf = (text: string): string => `data:text/html;charset=utf-8,${encodeURIComponent(pageOf(text))}`;

/**
 * The orange border and the badge "Магнус управляет компьютером" (boundary B5): a transparent, click-through, always-on-top window
 * over one monitor. Not run by the tests (needs a real Electron window): checked by hand (docs/ACCEPTANCE-SCENARIOS.md).
 */
export function createOverlay() {
  let win: BrowserWindow | undefined;
  let monitorId: number | undefined;

  function ensure(monitor: Monitor): BrowserWindow {
    if (win && !win.isDestroyed() && monitorId === monitor.id) return win;
    win?.destroy();
    const w = new BrowserWindow({
      x: monitor.x,
      y: monitor.y,
      width: monitor.w,
      height: monitor.h,
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      focusable: false,
      resizable: false,
      movable: false,
      hasShadow: false,
      show: false,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true },
    });
    w.setIgnoreMouseEvents(true); // never intercepts a click: the owner's hand always reaches the real window underneath
    w.setAlwaysOnTop(true, 'screen-saver');
    win = w;
    monitorId = monitor.id;
    return w;
  }

  return {
    /** Shown or moved to `monitor`, with `endsAt`/`now` formatted into the badge. */
    show(monitor: Monitor, endsAt: number | null, now: number): void {
      const w = ensure(monitor);
      void w.loadURL(urlOf(badgeText(endsAt, now)));
      if (!w.isVisible()) w.showInactive();
    },
    /** Refreshes the countdown text without moving the window (called every second while shown). */
    update(endsAt: number | null, now: number): void {
      if (win && !win.isDestroyed() && win.isVisible()) void win.loadURL(urlOf(badgeText(endsAt, now)));
    },
    hide(): void {
      win?.hide();
    },
    destroy(): void {
      win?.destroy();
      win = undefined;
      monitorId = undefined;
    },
  };
}

export type Overlay = ReturnType<typeof createOverlay>;
