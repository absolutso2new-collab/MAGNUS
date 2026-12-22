// Smoke test: can this computer register the kill switch hotkey in the real Electron? No window is opened.
// Run: npm run app:smoke-kill   (if the real app is running it holds the key, and the answer is "false")
const { app, globalShortcut } = require('electron');

const ACCELERATOR = 'Control+Alt+Shift+K'; // keep in sync with KILL_ACCELERATOR in src/app/main/kill-service.ts

app.whenReady().then(() => {
  let registered = false;
  let error;
  try {
    registered = globalShortcut.register(ACCELERATOR, () => undefined);
  } catch (e) {
    error = String(e);
  }
  const confirmed = registered && globalShortcut.isRegistered(ACCELERATOR);
  globalShortcut.unregister(ACCELERATOR);
  console.log(JSON.stringify({ electron: process.versions.electron, accelerator: ACCELERATOR, registered, confirmed, ...(error ? { error } : {}) }, null, 2));
  app.exit(registered ? 0 : 1);
});
