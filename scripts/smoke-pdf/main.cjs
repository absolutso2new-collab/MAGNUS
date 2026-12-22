const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const content = 'BT /F1 28 Tf 60 700 Td (Smoke test page one) Tj ET';
const objs = [
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
  `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
];
let pdf = '%PDF-1.4\n';
const offsets = [];
objs.forEach((o, i) => {
  offsets.push(pdf.length);
  pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
});
const xref = pdf.length;
pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
const file = path.join(os.tmpdir(), 'magnus-smoke.pdf');
fs.writeFileSync(file, pdf, 'latin1');

app.whenReady().then(async () => {
  const ses = session.fromPartition('magnus-pdf-smoke');
  ses.webRequest.onBeforeRequest((details, cb) => cb({ cancel: /^(https?|wss?|ftp):/i.test(details.url) }));
  const win = new BrowserWindow({ show: false, width: 900, height: 1200, webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, plugins: true, backgroundThrottling: false } });
  const result = { electron: process.versions.electron };
  try {
    await win.loadURL(`${pathToFileURL(file).href}#page=1&toolbar=0&navpanes=0&view=FitH`);
    for (const ms of [800, 1500, 2500]) {
      await new Promise((r) => setTimeout(r, ms));
      const img = await win.webContents.capturePage();
      const jpeg = img.toJPEG(80);
      result[`jpegBytesAfter${ms}`] = jpeg.length;
      if (ms === 2500) fs.writeFileSync(path.join(os.tmpdir(), 'magnus-smoke.jpg'), jpeg);
    }
    result.ok = true;
  } catch (e) {
    result.ok = false;
    result.error = String(e);
  }
  console.log(JSON.stringify(result));
  win.destroy();
  app.exit(result.ok ? 0 : 1);
});
