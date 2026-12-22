// Runs INSIDE the temporary copy of the app (copied there as ui-shot-main.cjs by run.mjs). Do not start it by hand.
// Sets the dev mode for this process only, starts the real main process of the app, then takes the screenshots of the
// main window with capturePage and checks the layout through executeJavaScript. No message is sent to any model.
// Also shows the approval page in a window of its own with a STUB bridge (fake request, nothing is decided anywhere).
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

process.env.MAGNUS_DEVTOOLS = '1';
process.env.MAGNUS_CLOUD = 'off';
for (const k of Object.keys(process.env)) if (/API_KEY|PROXY|TOKEN|SECRET|PASSWORD/i.test(k)) delete process.env[k];
app.setPath('userData', process.env.UISHOT_USERDATA);

const outDir = process.env.UISHOT_OUT;
const voiceMode = /^voice-/.test(process.env.UISHOT_MODE ?? '');
const d3Mode = /^d3-/.test(process.env.UISHOT_MODE ?? '');
const topMode = process.env.UISHOT_MODE === 'top7b';
const layoutMode = process.env.UISHOT_MODE === 'layout' || d3Mode;
const { COLLECT_SOURCE } = require('./layout-check.cjs');
const mode = process.env.UISHOT_MODE === 'before' || process.env.UISHOT_MODE === 'voice-before' ? 'before' : 'after';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const failures = [];
const checks = [];
const watchdog = setTimeout(() => {
  fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify({ failures: ['watchdog: 300 s'], checks }, null, 2));
  app.exit(2);
}, 300_000);

import(pathToFileURL(path.join(__dirname, 'out', 'main', 'index.js')).href).catch((e) => {
  failures.push(`import failed: ${String(e)}`);
});

const mainWindow = async () => {
  for (let i = 0; i < 100; i++) {
    const w = BrowserWindow.getAllWindows().find((x) => {
      const u = x.webContents.getURL();
      return u.startsWith('magnus://') && !/approval|access/.test(u);
    });
    if (w) return w;
    await sleep(200);
  }
  throw new Error('main window did not appear');
};
const run = (win, code) => win.webContents.executeJavaScript(code);
const shot = async (win, name) => {
  let last;
  for (let i = 0; i < 6; i++) {
    try {
      const img = await win.webContents.capturePage();
      fs.writeFileSync(path.join(outDir, `${name}.png`), img.toPNG());
      return;
    } catch (e) {
      last = e;
      await sleep(900);
    }
  }
  throw last;
};

// the checks of the layout that hold in both designs
const LAYOUT = `(() => {
  const out = {};
  out.innerWidth = innerWidth;
  out.horizontalOverflow = document.documentElement.scrollWidth > innerWidth + 1;
  const kill = document.querySelector('.topbar__kill');
  out.killFound = !!kill;
  if (kill) {
    const b = kill.getBoundingClientRect();
    out.killVisible = b.width > 0 && b.height > 0;
    out.killInside = b.left >= 0 && b.right <= innerWidth;
    const pts = [[b.left + 2, b.top + b.height / 2], [b.right - 2, b.top + b.height / 2], [b.left + b.width / 2, b.top + 2], [b.left + b.width / 2, b.bottom - 2]];
    out.killHit = pts.map(([x, y]) => { const e = document.elementFromPoint(x, y); return !!(e && e.closest('.topbar__kill')); });
    const wco = navigator.windowControlsOverlay;
    const area = wco && wco.visible ? wco.getTitlebarAreaRect() : null;
    out.killGapToOverlay = area ? Math.round(area.x + area.width - b.right) : null;
  }
  const bar = document.querySelector('.topbar');
  out.topbarHeight = bar ? Math.round(bar.getBoundingClientRect().height) : null;
  // two controls of the bar never overlap, nothing is outside the window
  const ctl = Array.from(document.querySelectorAll('.topbar button, .topbar [role="status"], .topbar .pill')).map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0);
  out.controlsInside = ctl.every((r) => r.left >= 0 && r.right <= innerWidth + 0.5);
  let overlap = 0;
  const leaf = Array.from(document.querySelectorAll('.topbar button, .topbar .pill')).filter((e) => !e.parentElement.closest('.topbar button, .topbar .pill')).map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0);
  for (let i = 0; i < leaf.length; i++) for (let j = i + 1; j < leaf.length; j++) { const a = leaf[i], b2 = leaf[j]; if (!(a.right <= b2.left + 0.5 || a.left >= b2.right - 0.5 || a.bottom <= b2.top + 0.5 || a.top >= b2.bottom - 0.5)) overlap++; }
  out.topbarOverlaps = overlap;
  const col = document.querySelector('.thread__col');
  out.columnWidth = col ? Math.round(col.getBoundingClientRect().width) : null;
  const mine = Array.from(document.querySelectorAll('.msg--user .msg__body')).map((e) => Math.round(e.getBoundingClientRect().width));
  out.userBubbleWidths = mine;
  out.statusPanelWidth = (() => { const s = document.querySelector('[data-testid="status-panel"]'); return s ? Math.round(s.getBoundingClientRect().width) : 0; })();
  return out;
})()`;

// level 3 is shown in the bar (the state comes through the same channel main uses); the bar is then the widest it gets
const injectLevel3 = async (win) => {
  const now = Date.now();
  win.webContents.send('access:event', { level: 3, folders: [], pending: null, until: now + 58 * 60_000, now, maxFolders: 20, durationMinutes: 60, unlimited: false, systemWrite: false });
  await sleep(400);
};

// every word of the bar is whole: no pill, chip or button is cut (the model chip may be), and "Остановить всё" is inside the window
const TOPBAR = `(() => {
  const out = { cut: [], hidden: [] };
  const cutBy = (e) => { const cs = getComputedStyle(e); return cs.position !== 'absolute' && e.clientWidth > 0 && (e.scrollWidth > e.clientWidth + 1 || (cs.textOverflow === 'ellipsis' && e.scrollWidth > e.clientWidth)); };
  document.querySelectorAll('.topbar .pill__label, .topbar .chip-state, .topbar__brand, .topbar__killtext, .topbar .pill, .topbar__kill').forEach((e) => { if (cutBy(e)) out.cut.push((e.textContent || '').trim().slice(0, 30)); });
  const kill = document.querySelector('.topbar__kill');
  const text = document.querySelector('.topbar__killtext');
  if (kill && text) { const b = kill.getBoundingClientRect(); const t = text.getBoundingClientRect(); out.killWhole = b.left >= 0 && b.right <= innerWidth && t.width > 20 && getComputedStyle(text).position !== 'absolute'; }
  const bar = document.querySelector('.topbar');
  out.fold = bar ? bar.getAttribute('data-compact') : null;
  out.barScrolls = bar ? bar.scrollWidth > bar.clientWidth + 1 : null;
  return out;
})()`;
const judgeTop = (label, r) => {
  for (const c of r.cut) failures.push(label + ': a word of the top bar is cut: «' + c + '»');
  if (r.killWhole === false) failures.push(label + ': "Остановить всё" is not whole inside the window');
  if (r.barScrolls) failures.push(label + ': the top bar is wider than the window');
};

const judge = (label, r) => {
  if (mode === 'before') return;
  if (r.horizontalOverflow) failures.push(`${label}: the page scrolls sideways`);
  if (!r.killFound) failures.push(`${label}: stop-all button not found`);
  else {
    if (!r.killVisible || !r.killInside) failures.push(`${label}: stop-all is hidden or outside the window`);
    if (!r.killHit.every(Boolean)) failures.push(`${label}: a point at the edge of stop-all hits something else ${JSON.stringify(r.killHit)}`);
    if (r.killGapToOverlay !== null && r.killGapToOverlay < 8) failures.push(`${label}: stop-all is only ${r.killGapToOverlay}px from the system buttons`);
  }
  if (r.controlsInside === false) failures.push(`${label}: a control of the top bar is outside the window`);
  if (r.topbarOverlaps > 0) failures.push(`${label}: ${r.topbarOverlaps} controls of the top bar overlap`);
};

const SCREENS = [
  ['chat', 'Чат'],
  ['browser', 'Браузер'],
  ['memory', 'Память'],
  ['logs', 'Логи'],
  ['settings', 'Настройки'],
  ['models', 'Модели и ключи'],
  ['help', 'Вопросы'],
  ['mcp', 'Инструменты'],
];
// [label, css width, css height, device scale factor]; 1536x864 and 1280x720 are what 1920x1080 looks like at Windows scale 125% and 150%
const SIZES = [
  ['1280x800', 1280, 800, 1],
  ['1920x1080', 1920, 1080, 1],
  ['1000x700', 1000, 700, 1],
  ['1536x864-dsf1.25', 1536, 864, 1.25],
  ['1280x720-dsf1.5', 1280, 720, 1.5],
  ['1000x700-dsf1.25', 1000, 700, 1.25],
  ['720x560', 720, 560, 1], // the smallest window the app allows (720x520)
];

const go = (win, id, label) =>
  run(win, `(() => { const items = Array.from(document.querySelectorAll('.sidebar__item')); const b = items.find((x) => x.dataset.screen === ${JSON.stringify(id)}) || items.find((x) => x.textContent.trim().startsWith(${JSON.stringify(label)})); if (b) b.click(); return !!b; })()`);

const setScale = async (win, factor) => {
  const dbg = win.webContents.debugger;
  if (!dbg.isAttached()) dbg.attach('1.3');
  await dbg.sendCommand('Emulation.setDeviceMetricsOverride', { width: 0, height: 0, deviceScaleFactor: factor, mobile: false });
};

const resize = async (win, w, h, dsf) => {
  if (win.isMaximized()) win.unmaximize();
  win.setSize(w, h);
  await setScale(win, dsf);
  await sleep(900);
  // the resize may be late on a loaded machine: wait until the page really has the new width
  for (let i = 0; i < 20 && Math.abs((await run(win, 'innerWidth')) - w) > 3; i++) await sleep(250);
};

const APPROVAL_STUB = `
const { contextBridge } = require('electron');
const now = Date.now();
const view = { id: 'req-demo', runId: 'run-demo', tool: 'write_file', hashShort: 'a1b2c3d4e5f6', createdAt: now, expiresAt: now + 120000, armedAt: now - 1000, private: false,
  preview: { title: 'Записать файл', tool: 'write_file', path: 'C:\\\\MAGNUS\\\\sandbox\\\\заметки.txt', mode: 'create', bytes: 12, contentSha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', contentPreview: 'привет (тест)', allowable: true } };
contextBridge.exposeInMainWorld('magnusApproval', Object.freeze({
  getSnapshot: async () => ({ ok: true, data: { views: [view], now: Date.now() } }),
  decide: async () => ({ ok: true, data: { ok: true } }),
  killAll: async () => ({ ok: true, data: {} }),
  onUpdate: () => () => undefined,
}));`;

// Настройки -> Голос: the spaces between the cards and inside them, at every size. Nothing is sent anywhere and the microphone is NOT started
// (the consent stays declined); only the layout and the controls are looked at.
const VOICE_METRICS = `(() => {
  const root = document.querySelector('[data-testid="settings-voice"]') || document.querySelector('.settings__panel');
  const scroller = document.querySelector('.app__screen');
  const out = { horizontalOverflow: document.documentElement.scrollWidth > innerWidth + 1 || (scroller ? scroller.scrollWidth > scroller.clientWidth + 1 : false) };
  const cards = Array.from(document.querySelectorAll('.settings__panel > .settings__card, .settings__panel .voice-settings > .settings__card')).map((e) => e.getBoundingClientRect());
  out.cards = cards.length;
  const gaps = [];
  for (let i = 1; i < cards.length; i++) gaps.push(Math.round((cards[i].top - cards[i - 1].bottom) * 10) / 10);
  out.minCardGap = gaps.length ? Math.min(...gaps) : null;
  const inter = (a, b) => !(a.right <= b.left + 0.5 || a.left >= b.right - 0.5 || a.bottom <= b.top + 0.5 || a.top >= b.bottom - 0.5);
  let itemOverlaps = 0, innerOverlaps = 0, clipped = 0;
  const itemGaps = [];
  for (const card of document.querySelectorAll('.settings__card')) {
    const items = Array.from(card.querySelectorAll(':scope .settings__item')).map((e) => e.getBoundingClientRect());
    for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) if (inter(items[i], items[j])) itemOverlaps++;
    for (let i = 1; i < items.length; i++) if (items[i].top >= items[i - 1].bottom - 0.5) itemGaps.push(Math.round((items[i].top - items[i - 1].bottom) * 10) / 10);
    const cr = card.getBoundingClientRect();
    for (const e of card.querySelectorAll('*')) { const r = e.getBoundingClientRect(); if (r.width > 0 && (r.right > cr.right + 1 || r.left < cr.left - 1)) clipped++; }
  }
  for (const item of document.querySelectorAll('.settings__item')) {
    const kids = Array.from(item.children).map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0);
    for (let i = 0; i < kids.length; i++) for (let j = i + 1; j < kids.length; j++) if (inter(kids[i], kids[j])) innerOverlaps++;
  }
  out.itemOverlaps = itemOverlaps;
  out.innerOverlaps = innerOverlaps;
  out.clipped = clipped;
  out.minItemGap = itemGaps.length ? Math.min(...itemGaps) : null;
  out.scrollHeight = scroller ? scroller.scrollHeight : null;
  out.clientHeight = scroller ? scroller.clientHeight : null;
  out.heads = Array.from(document.querySelectorAll('.settings__head')).map((e) => e.textContent.trim());
  return out;
})()`;

const pickTab = (win, name) => run(win, `Array.from(document.querySelectorAll('[role="tab"]')).find((b) => b.textContent.trim() === ${JSON.stringify(name)})?.click()`);
const setSelect = (win, testid, value) => run(win, `(() => { const s = document.querySelector('[data-testid=${JSON.stringify(testid)}]'); if (!s) return false; const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; set.call(s, ${JSON.stringify(value)}); s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);

const voiceShots = async (win) => {
  const scrollShots = async (label, prefix) => {
    const info = await run(win, `(() => { const s = document.querySelector('.app__screen'); return s ? { h: s.scrollHeight, c: s.clientHeight } : { h: 0, c: 0 }; })()`);
    const step = Math.max(200, info.c - 80);
    let k = 0;
    for (let top = 0; k < 12; top += step, k++) {
      await run(win, `(() => { const s = document.querySelector('.app__screen'); if (s) s.scrollTop = ${top}; })()`);
      await sleep(200);
      await shot(win, `${prefix}-${label}-${String(k + 1).padStart(2, '0')}`);
      if (top + info.c >= info.h) break;
    }
    await run(win, `(() => { const s = document.querySelector('.app__screen'); if (s) s.scrollTop = 0; })()`);
  };
  for (const [label, w, h, dsf] of SIZES) {
    await resize(win, w, h, dsf);
    await go(win, 'settings', 'Настройки');
    await sleep(400);
    await pickTab(win, 'Голос');
    await sleep(500);
    const r = await run(win, VOICE_METRICS);
    checks.push({ size: label, screen: 'settings-voice', ...r });
    if (mode === 'after') {
      if (r.horizontalOverflow) failures.push(`${label} voice: the page scrolls sideways`);
      if (r.minCardGap !== null && r.minCardGap < 12) failures.push(`${label} voice: cards are only ${r.minCardGap}px apart (need 12 or more)`);
      if (r.itemOverlaps > 0) failures.push(`${label} voice: ${r.itemOverlaps} rows overlap`);
      if (r.innerOverlaps > 0) failures.push(`${label} voice: ${r.innerOverlaps} controls overlap their text`);
      if (r.clipped > 0) failures.push(`${label} voice: ${r.clipped} elements stick out of their card`);
      if (r.minItemGap !== null && r.minItemGap < 8) failures.push(`${label} voice: rows inside a card are only ${r.minItemGap}px apart`);
    }
    await scrollShots(label, 'voice');
    // the settings of the services: each one at the main size and at the smallest one
    if (mode === 'after' && (label === '1280x800' || label === '720x560')) {
      for (const p of ['openai', 'elevenlabs', 'yandex']) {
        await setSelect(win, 'voice-provider', p);
        await sleep(600);
        const m = await run(win, VOICE_METRICS);
        checks.push({ size: label, screen: `settings-voice-${p}`, ...m });
        if (m.horizontalOverflow) failures.push(`${label} voice ${p}: the page scrolls sideways`);
        if (m.itemOverlaps > 0 || m.innerOverlaps > 0 || m.clipped > 0) failures.push(`${label} voice ${p}: overlaps ${m.itemOverlaps}/${m.innerOverlaps}, clipped ${m.clipped}`);
        if (m.minCardGap !== null && m.minCardGap < 12) failures.push(`${label} voice ${p}: cards are only ${m.minCardGap}px apart`);
        await run(win, `document.querySelector('[data-testid="voice-group-tts"]')?.scrollIntoView({ block: 'start' })`);
        await sleep(250);
        await shot(win, `voice-${label}-service-${p}`);
      }
      await setSelect(win, 'voice-provider', 'gemini');
      await sleep(300);
    }
    // the launch limits are in the "Модели" group: the same check of the spaces
    if (mode === 'after' && label === '1280x800') {
      await pickTab(win, 'Модели');
      await sleep(400);
      await scrollShots(label, 'limits');
    }
  }
};

// Every screen the owner uses, at every size: do the boxes of neighbouring elements overlap, does a text not fit its box, does the page scroll sideways.
// The pictures are taken at the two extreme sizes only. A problem is a failure of the whole run.
const topRun = async (win) => {
  await injectLevel3(win);
  await go(win, 'chat', 'Чат');
  for (const [label, w, h, dsf] of SIZES) {
    await resize(win, w, h, dsf);
    await sleep(500);
    const r = await run(win, TOPBAR);
    const base = await run(win, LAYOUT);
    checks.push({ size: label, screen: 'topbar', ...r, killInside: base.killInside, overlaps: base.topbarOverlaps });
    judgeTop(label, r);
    if (!base.killInside) failures.push(label + ': stop-all is outside the window');
    if (base.topbarOverlaps > 0) failures.push(label + ': controls of the top bar overlap');
    await shot(win, 'top-' + label);
  }
};

const layoutRun = async (win) => {
  await injectLevel3(win);
  const tabsOf = (win) => run(win, `Array.from(document.querySelectorAll('[role="tab"]')).map((b) => b.textContent.trim())`);
  for (const [label, w, h, dsf] of SIZES) {
    await resize(win, w, h, dsf);
    const screens = [['chat', 'Чат'], ['settings', 'Настройки'], ['models', 'Модели и ключи'], ['mcp', 'Инструменты'], ['browser', 'Браузер'], ['memory', 'Память'], ['logs', 'Логи'], ['help', 'Вопросы']];
    for (const [id, name] of screens) {
      await go(win, id, name);
      await sleep(500);
      const tabs = id === 'settings' ? await tabsOf(win) : [null];
      for (const tab of tabs) {
        if (tab) {
          await pickTab(win, tab);
          await sleep(450);
        }
        const key = tab ? id + '-' + tab : id;
        const r = await run(win, COLLECT_SOURCE);
        judgeTop(label + ' ' + key, await run(win, TOPBAR));
        const side = await run(win, "(() => { const s = document.querySelector('.app__screen'); return document.documentElement.scrollWidth > innerWidth + 1 || (s ? s.scrollWidth > s.clientWidth + 1 : false); })()");
        checks.push({ size: label, screen: key, asymmetries: r.asymmetries, framed: r.framed, count: r.count, cardWidths: r.cardWidths, screenWidth: r.screenWidth, problems: r.problems, sideways: side });
        if (side) failures.push(label + ' ' + key + ': the page scrolls sideways');
        for (const p of r.problems) failures.push(label + ' ' + key + ': ' + (p.type === 'overlap' ? 'overlap ' + p.a + ' / ' + p.b : p.type === 'clipped' ? 'text does not fit ' + p.id : p.type === 'asymmetry' ? 'uneven padding ' + p.id + ' above ' + p.above + ' below ' + p.below : p.type));
        // on a wide window the cards must use the width of the column: no narrow strip with empty space around it
        if (r.cardWidths && r.cardWidths.length > 1 && w >= 1280) {
          const widest = Math.max.apply(null, r.cardWidths);
          const narrow = r.cardWidths.filter((x) => x < widest * 0.6);
          if (narrow.length > 0) failures.push(label + ' ' + key + ': ' + narrow.length + ' cards are much narrower than the column (' + narrow.join(', ') + ' of ' + widest + ')');
        }
        if (d3Mode || label === '1920x1080' || label === '720x560') await shot(win, label + '-' + key.replace(/[^A-Za-zА-Яа-я0-9-]/g, '_'));
        if (id === 'models' && (label === '1920x1080' || label === '720x560')) {
          await run(win, "(() => { const s = document.querySelector('.app__screen'); if (s) s.scrollTop = s.scrollHeight; })()");
          await sleep(300);
          await shot(win, label + '-models-bottom');
          await run(win, "(() => { const s = document.querySelector('.app__screen'); if (s) s.scrollTop = 0; })()");
        }
      }
    }
  }
};


const d3Scenarios = async (win) => {
  await resize(win, 1280, 800, 1);
  const clickText = (sel, text) => run(win, `(() => { const b = Array.from(document.querySelectorAll(${JSON.stringify(sel)})).find((x) => x.textContent.trim().startsWith(${JSON.stringify(text)})); if (b) b.click(); return !!b; })()`);
  const typeInto = (label, value) => run(win, `(() => { const i = document.querySelector('input[aria-label=' + JSON.stringify(${JSON.stringify(label)}) + '], #${label}'); if (!i) return false; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, ${JSON.stringify(value)}); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await go(win, 'chat', 'Чат');
  await sleep(400);
  await clickText('button', 'Приватно');
  await sleep(300);
  await shot(win, 'scenario-1-private-menu');
  await run(win, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await go(win, 'settings', 'Настройки');
  await sleep(400);
  await typeInto('settings-search', 'шрифт');
  await sleep(300);
  await shot(win, 'scenario-2-settings-search');
  await go(win, 'help', 'Вопросы');
  await sleep(400);
  await typeInto('help-search', 'лимиты');
  await sleep(300);
  await shot(win, 'scenario-3-help-limits');
  await go(win, 'models', 'Модели и ключи');
  await sleep(500);
  await run(win, `document.querySelector('input[type="password"]')?.focus()`);
  await sleep(200);
  await shot(win, 'scenario-4-key-field-focus');
  await run(win, `document.querySelector('.topbar__kill')?.focus()`);
  await sleep(200);
  await shot(win, 'state-focus-stop-all');
  const k = await run(win, `(() => { const r = document.querySelector('.sidebar__item[data-screen="logs"]').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
  win.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(k[0]), y: Math.round(k[1]) });
  await sleep(300);
  await shot(win, 'state-hover-menu-item');
  await go(win, 'chat', 'Чат');
  await sleep(300);
};

// The states "error" and "loading" of the screens, with made-up answers: the handlers of the channels are replaced inside this temporary copy
// (an error answer, or an answer that never comes). Nothing real is read; it runs last, because the real handlers are not put back.
const STATE_CHANNELS = ['logs:list', 'logs:read', 'connections:get', 'memory:get', 'mcp:get', 'limits:get', 'usage:get', 'models:get', 'consent:get', 'tools:get'];
const STATE_SCREENS = [
  ['logs', 'Логи'],
  ['memory', 'Память'],
  ['models', 'Модели и ключи'],
  ['mcp', 'Инструменты'],
  ['settings', 'Настройки'],
];
const stateShots = async (win) => {
  const { ipcMain } = require('electron');
  for (const kind of ['error', 'loading']) {
    for (const ch of STATE_CHANNELS) {
      ipcMain.removeHandler(ch);
      ipcMain.handle(ch, () => (kind === 'error' ? { ok: false, error: 'internal_error' } : new Promise(() => undefined)));
    }
    win.webContents.reload();
    await sleep(2500);
    win.show();
    await setScale(win, 1);
    for (let i = 0; i < 40 && !(await run(win, 'document.querySelectorAll(".sidebar__item").length > 0')); i++) await sleep(250);
    await run(win, `window.__csp = []; document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI));`);
    await run(win, `Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Пропустить')?.click()`);
    await run(win, `Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Не сейчас')?.click()`);
    await sleep(400);
    for (const [label, w, h, dsf] of [SIZES[0], SIZES[6]]) {
      await resize(win, w, h, dsf);
      for (const [id, name] of STATE_SCREENS) {
        await go(win, id, name);
        await sleep(700);
        if (id === 'settings') {
          await pickTab(win, 'Лимиты запуска');
          await sleep(500);
        }
        const r = await run(win, COLLECT_SOURCE);
        checks.push({ size: label, screen: `state-${kind}-${id}`, count: r.count, problems: r.problems });
        for (const p of r.problems) failures.push(`${label} state-${kind}-${id}: ` + (p.type === 'overlap' ? 'overlap ' + p.a + ' / ' + p.b : p.type === 'clipped' ? 'text does not fit ' + p.id : p.type === 'asymmetry' ? 'uneven padding ' + p.id + ' above ' + p.above + ' below ' + p.below : p.type));
        const stateFound = await run(win, `!!document.querySelector('.ds-error, .ds-skeleton, .ds-empty')`);
        checks.push({ size: label, screen: `state-${kind}-${id}`, stateFound });
        await shot(win, `state-${kind}-${label}-${id}`);
      }
    }
  }
};

const approvalShots = async () => {
  const preload = path.join(__dirname, 'ui-shot-approval-stub.cjs');
  fs.writeFileSync(preload, APPROVAL_STUB);
  for (const [w, h, dsf, label] of [[560, 640, 1, 'approval-560x640'], [560, 640, 1.5, 'approval-560x640-dsf1.5']]) {
    const win = new BrowserWindow({ width: w, height: h, show: true, webPreferences: { preload, contextIsolation: true, sandbox: true, nodeIntegration: false } });
    await win.loadURL('magnus://app/approval.html');
    await setScale(win, dsf);
    await sleep(900);
    await shot(win, label);
    win.destroy();
  }
};

app.whenReady().then(async () => {
  try {
    const win = await mainWindow();
    for (let i = 0; i < 60 && !(await run(win, 'document.querySelectorAll(".msg").length > 0')); i++) await sleep(250);
    // any violation of the page CSP (a style attribute, an outside address) is a failure
    await run(win, `window.__csp = []; document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI));`);
    // the voice consent box would cover every picture: "Не сейчас" (this only touches the temporary copy)
    if (d3Mode && (await run(win, `!!document.querySelector('[role="dialog"]')`))) {
      await shot(win, 'welcome-first-run');
    }
    if (layoutMode && (await run(win, `!!document.querySelector('[role="dialog"]')`))) {
      await run(win, `void (window.__layoutRoot = document.querySelector('[role="dialog"]'))`);
      const dlg = await run(win, COLLECT_SOURCE);
      await run(win, `void (window.__layoutRoot = undefined)`);
      checks.push({ size: 'dialog', screen: 'first-run-dialog', asymmetries: dlg.asymmetries, framed: dlg.framed });
      for (const p of dlg.problems) if (p.type === 'asymmetry') failures.push('dialog: uneven padding ' + p.id + ' above ' + p.above + ' below ' + p.below);
    }
    await run(win, `Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Пропустить')?.click()`);
    await sleep(300);
    await run(win, `Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Не сейчас')?.click()`);
    await sleep(500);
    if (topMode) {
      await topRun(win);
      clearTimeout(watchdog);
      fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify({ failures, checks }, null, 2));
      app.exit(0);
      return;
    }
    if (layoutMode) {
      await layoutRun(win);
      if (d3Mode) await d3Scenarios(win);
      if (process.env.UISHOT_STATES === '1') await stateShots(win);
      const cspL = (await run(win, `window.__csp`)) ?? [];
      if (cspL.length > 0) failures.push(`the page CSP was violated: ${JSON.stringify(cspL)}`);
      clearTimeout(watchdog);
      fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify({ failures, checks }, null, 2));
      app.exit(0);
      return;
    }
    if (voiceMode) {
      await voiceShots(win);
      const cspV = await run(win, `window.__csp`);
      if (cspV.length > 0) failures.push(`the page CSP was violated: ${JSON.stringify(cspV)}`);
      clearTimeout(watchdog);
      fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify({ failures, checks }, null, 2));
      app.exit(0);
      return;
    }
    for (const [label, w, h, dsf] of SIZES) {
      await resize(win, w, h, dsf);
      for (const [id, name] of SCREENS) {
        await go(win, id, name);
        await sleep(500);
        const r = await run(win, LAYOUT);
        checks.push({ size: label, screen: id, ...r });
        judge(`${label} ${id}`, r);
        await shot(win, `${label}-${id}`);
        if (id === 'chat') {
          // the answer with code, a list and a table, brought into view
          await run(win, `(() => { const m = Array.from(document.querySelectorAll('.msg')).find((e) => e.textContent.includes('export const add')); if (m) m.scrollIntoView({ block: 'center' }); })()`);
          await sleep(300);
          await shot(win, `${label}-chat-code`);
          if (label === '1280x800') {
            // the service line of a message shows on hover: move the mouse over an answer, then over my own message
            for (const [needle, name] of [['Она не обращается к файлам', 'chat-hover-answer'], ['Создай файл заметки.txt', 'chat-hover-mine']]) {
              const pt = await run(win, `(() => { const m = Array.from(document.querySelectorAll('.msg')).find((e) => e.textContent.includes(${JSON.stringify(needle)})); if (!m) return null; m.scrollIntoView({ block: 'center' }); const r = m.querySelector('.msg__body').getBoundingClientRect(); return { x: Math.round(r.left + Math.min(r.width / 2, 200)), y: Math.round(r.top + Math.min(r.height / 2, 20)) }; })()`);
              if (pt) {
                await sleep(200);
                win.webContents.sendInputEvent({ type: 'mouseMove', x: pt.x, y: pt.y });
                await sleep(400);
                await shot(win, `${label}-${name}`);
              }
            }
            win.webContents.sendInputEvent({ type: 'mouseMove', x: 5, y: 5 });
          }
        }
        if (id === 'settings' && label === '1280x800') {
          // the other groups of the settings
          for (const [tab, name] of [['Безопасность', 'security'], ['Модели', 'models'], ['Внешний вид', 'look']]) {
            await run(win, `Array.from(document.querySelectorAll('[role="tab"]')).find((b) => b.textContent.trim() === ${JSON.stringify(tab)})?.click()`);
            await sleep(300);
            await shot(win, `${label}-settings-${name}`);
          }
          await run(win, `Array.from(document.querySelectorAll('[role="tab"]')).find((b) => b.textContent.trim() === 'Голос')?.click()`);
        }
        if (id === 'models') {
          await run(win, `(() => { const s = document.querySelector('.app__screen'); if (s) s.scrollTop = s.scrollHeight; })()`);
          await sleep(300);
          await shot(win, `${label}-models-bottom`);
        }
      }
      // the chat with the right panel opened (it is closed by default in the new design; the old one has it always)
      await go(win, 'chat', 'Чат');
      await sleep(300);
      await run(win, `document.querySelector('[data-testid="panel-toggle"]')?.click()`);
      await sleep(400);
      await shot(win, `${label}-chat-panel`);
      await run(win, `document.querySelector('[data-testid="panel-toggle"]')?.click()`);
    }
    // the input grows with the text up to six lines and then scrolls; Enter must not be needed for that
    await resize(win, 1280, 800, 1);
    await go(win, 'chat', 'Чат');
    await sleep(300);
    for (const n of [1, 3, 12]) {
      await run(win, `(() => { const t = document.querySelector('.composer__input'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(t, Array.from({ length: ${n} }, (_, i) => 'строка ' + (i + 1)).join(String.fromCharCode(10))); t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await sleep(250);
      const hgt = await run(win, `Math.round(document.querySelector('.composer__input').getBoundingClientRect().height)`);
      checks.push({ probe: 'composer-height', lines: n, height: hgt });
      if (n === 1 && hgt > 30) failures.push(`composer: one line is ${hgt}px high`);
      if (n === 3 && (hgt < 60 || hgt > 80)) failures.push(`composer: three lines are ${hgt}px high`);
      if (n === 12 && (hgt < 120 || hgt > 140)) failures.push(`composer: twelve lines are ${hgt}px high (the limit is six lines)`);
      if (n === 12) await shot(win, 'composer-12-lines');
    }
    await run(win, `(() => { const t = document.querySelector('.composer__input'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(t, ''); t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    // the empty chat: a new dialog (nothing is deleted, the old messages only stop being shown)
    for (const [label, w, h, dsf] of SIZES) {
      await resize(win, w, h, dsf);
      await go(win, 'chat', 'Чат');
      await sleep(300);
      if (label === SIZES[0][0]) {
        await run(win, `Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Новый диалог')?.click()`);
        await sleep(800);
      }
      const r = await run(win, LAYOUT);
      judge(`${label} empty`, r);
      await shot(win, `${label}-chat-empty`);
    }
    await resize(win, 1280, 800, 1);
    const csp = await run(win, `window.__csp`);
    checks.push({ probe: 'csp-violations', list: csp });
    if (csp.length > 0) failures.push(`the page CSP was violated: ${JSON.stringify(csp)}`);
    await run(win, `document.querySelector('.mode__btn, [data-testid="mode-chip"]')?.click()`);
    await sleep(300);
    await shot(win, 'modes-open');
    await approvalShots();
  } catch (e) {
    failures.push(`harness: ${String(e)}`);
  }
  clearTimeout(watchdog);
  fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify({ failures, checks }, null, 2));
  app.exit(0);
});
