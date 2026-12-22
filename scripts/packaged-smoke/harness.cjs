// Runs INSIDE the packaged app (it becomes the "main" of the temporary copy of app.asar made by run.mjs). Do not start it by hand.
// Phase "run": starts the real main process of the app exactly as the installed one starts it (no dev mode), waits for the
// main window and writes report.json with the checks. Phase "guard": the same start with a forbidden switch added by run.mjs;
// the real main must refuse it and exit with code 1 by itself. No message is sent to any model.
const { app, BrowserWindow, net } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

for (const k of Object.keys(process.env)) if (/API_KEY|PROXY|TOKEN|SECRET|PASSWORD/i.test(k)) delete process.env[k];
process.env.MAGNUS_CLOUD = 'off';
app.setPath('userData', process.env.SMOKE_USERDATA);

const outDir = process.env.SMOKE_OUT;
const phase = process.env.SMOKE_PHASE;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const failures = [];
const facts = {};
const write = () => fs.writeFileSync(path.join(outDir, `report-${phase}.json`), JSON.stringify({ failures, facts }, null, 2));
const watchdog = setTimeout(() => {
  failures.push('watchdog: 60 s');
  write();
  app.exit(2);
}, 60_000);

import(pathToFileURL(path.join(__dirname, 'out', 'main', 'index.js')).href).catch((e) => {
  failures.push(`import of the main process failed: ${String(e && e.stack ? e.stack : e)}`);
});

if (phase === 'run') {
  const mainWindow = async () => {
    for (let i = 0; i < 150; i++) {
      const w = BrowserWindow.getAllWindows().find((x) => {
        const u = x.webContents.getURL();
        return u.startsWith('magnus://') && !/approval|access/.test(u);
      });
      if (w) return w;
      await sleep(200);
    }
    throw new Error('main window did not appear');
  };
  app.whenReady().then(async () => {
    try {
      const win = await mainWindow();
      for (let i = 0; i < 100 && win.webContents.isLoading(); i++) await sleep(200);
      for (let i = 0; i < 60 && !(await win.webContents.executeJavaScript('document.querySelectorAll(".sidebar__item").length > 0')); i++) await sleep(250);
      const run = (code) => win.webContents.executeJavaScript(code);

      facts.isPackaged = app.isPackaged;
      facts.appPath = app.getAppPath();
      facts.version = app.getVersion();
      facts.name = app.getName();
      facts.url = win.webContents.getURL();
      if (!facts.isPackaged) failures.push('app.isPackaged is false');
      if (!/app\.asar$/i.test(facts.appPath)) failures.push(`the app is not run from app.asar: ${facts.appPath}`);

      // the window works: the preload bridge, the screens, no page without the sandbox
      facts.apiVersion = await run('window.magnus && window.magnus.apiVersion');
      facts.sidebarItems = await run('document.querySelectorAll(".sidebar__item").length');
      facts.nodeLeak = await run('typeof require + "," + typeof process + "," + typeof module');
      if (typeof facts.apiVersion !== 'number') failures.push('the preload bridge (window.magnus) is missing');
      if (!(facts.sidebarItems >= 5)) failures.push('the menu of the window is empty');
      if (facts.nodeLeak !== 'undefined,undefined,undefined') failures.push(`Node is visible to the page: ${facts.nodeLeak}`);

      // CSP: the header of our own scheme and what the page itself can do
      const res = await net.fetch('magnus://app/index.html');
      facts.cspHeader = res.headers.get('content-security-policy');
      if (!facts.cspHeader || !facts.cspHeader.includes("connect-src 'none'") || !facts.cspHeader.includes("default-src 'none'") || /unsafe-inline|unsafe-eval/.test(facts.cspHeader)) failures.push(`CSP is not the strict one: ${facts.cspHeader}`);
      const traversal = await net.fetch('magnus://app/..%2f..%2fpackage.json');
      facts.traversalStatus = traversal.status;
      if (traversal.status !== 403) failures.push(`path traversal answered ${traversal.status}, expected 403`);
      facts.pageFetch = await run("fetch('http://127.0.0.1:9/').then(() => 'REACHED', () => 'blocked')");
      if (facts.pageFetch !== 'blocked') failures.push('the page could make a network request (connect-src)');
      facts.pageScript = await run("new Promise((r) => { const s = document.createElement('script'); s.textContent = 'window.__inline = 1'; document.head.appendChild(s); setTimeout(() => r(String(window.__inline)), 300); })");
      if (facts.pageScript !== 'undefined') failures.push('an inline script ran (script-src)');

      // the agent (utility process inside the archive) answers: the state comes from main, the tool list is from the registry
      const state = await run('window.magnus.getState()');
      facts.state = state && state.ok ? state.data : state;
      const tools = await run('window.magnus.getTools()');
      facts.toolCount = tools && tools.ok ? tools.data.tools.length : -1;
      if (!(facts.toolCount > 0)) failures.push('the tool registry is empty');

      // the agent is started by the first request. A private request goes to the local model only (loopback): nothing leaves this computer.
      // What matters here is that the utility process inside the archive starts and answers (it creates the sandbox folder when it starts).
      const ud = app.getPath('userData');
      const sent = await run("window.magnus.sendMessage({ text: 'ping', private: true })");
      facts.sendOk = !!(sent && sent.ok);
      for (let i = 0; i < 160 && !fs.existsSync(path.join(ud, 'sandbox')); i++) await sleep(250);
      facts.agentStarted = fs.existsSync(path.join(ud, 'sandbox'));
      if (!facts.sendOk) failures.push('the request was not accepted');
      if (!facts.agentStarted) failures.push('the agent process did not start (no sandbox folder)');
      await run('window.magnus.stop()');

      // the data lives in userData, not in the program folder
      await sleep(1500);
      facts.userData = ud;
      facts.dataFiles = ['data/state.db', 'logs', 'sandbox'].map((p) => [p, fs.existsSync(path.join(ud, p))]);
      for (const [p, ok] of facts.dataFiles) if (!ok) failures.push(`not created in userData: ${p}`);
      const logDir = path.join(ud, 'logs');
      const logs = fs.existsSync(logDir) ? fs.readdirSync(logDir).filter((f) => f.endsWith('.log') || f.endsWith('.jsonl')) : [];
      facts.logFiles = logs;
      const errors = [];
      for (const f of logs) for (const line of fs.readFileSync(path.join(logDir, f), 'utf8').split('\n')) if (/"level":"error"/.test(line)) errors.push(line.slice(0, 300));
      facts.errorLines = errors.slice(0, 5);
      if (errors.length > 0) failures.push(`the log has ${errors.length} error line(s)`);
    } catch (e) {
      failures.push(`harness: ${String(e && e.stack ? e.stack : e)}`);
    }
    clearTimeout(watchdog);
    write();
    app.exit(0);
  });
} else {
  // phase "guard": the main process must exit by itself with code 1
  app.on('will-quit', () => {
    clearTimeout(watchdog);
    facts.willQuit = true;
    write();
  });
}
