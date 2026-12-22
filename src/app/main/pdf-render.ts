import { BrowserWindow, session } from 'electron';
import { pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';

const WIDTH = 900;
const HEIGHT = 1200;
const TOTAL_MS = 60_000;

const pageCount = (file: string): number => {
  try {
    const raw = readFileSync(file).toString('latin1');
    return Math.max(1, (raw.match(/\/Type\s*\/Page(?![A-Za-z])/g) ?? []).length);
  } catch {
    return 1;
  }
};

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * The pages of a PDF as JPEG pictures (base64), drawn by the PDF viewer of Chromium in a hidden window that has no access to the
 * network and no program rights. For scans and pages whose text cannot be read directly: the local vision model reads the pictures.
 */
export async function renderPdfPages(file: string, maxPages: number): Promise<string[]> {
  const pages = Math.min(maxPages, pageCount(file));
  const ses = session.fromPartition('magnus-pdf-render');
  ses.webRequest.onBeforeRequest((details, cb) => cb({ cancel: /^(https?|wss?|ftp):/i.test(details.url) }));
  const win = new BrowserWindow({ show: false, width: WIDTH, height: HEIGHT, webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, plugins: true, backgroundThrottling: false } });
  const until = Date.now() + TOTAL_MS;
  const out: string[] = [];
  try {
    for (let page = 1; page <= pages && Date.now() < until; page++) {
      await win.loadURL(`${pathToFileURL(file).href}#page=${page}&toolbar=0&navpanes=0&view=FitH`);
      let last = -1;
      let jpeg: Buffer = Buffer.alloc(0);
      for (let i = 0; i < 8 && Date.now() < until; i++) {
        await wait(500);
        jpeg = (await win.webContents.capturePage()).toJPEG(80);
        if (jpeg.length > 3000 && Math.abs(jpeg.length - last) < jpeg.length * 0.01) break;
        last = jpeg.length;
      }
      if (jpeg.length > 0) out.push(jpeg.toString('base64'));
    }
  } finally {
    win.destroy();
  }
  return out;
}
