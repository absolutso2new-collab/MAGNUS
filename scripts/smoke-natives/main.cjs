// Smoke test: do libsql and keyring load inside an Electron utilityProcess (no rebuild)? Run: npm run app:smoke
const { app, utilityProcess } = require('electron');
const path = require('node:path');

app.whenReady().then(() => {
  const child = utilityProcess.fork(path.join(__dirname, 'agent.cjs'), [], { serviceName: 'magnus-smoke', stdio: 'pipe' });
  let out = '';
  child.stdout?.on('data', (d) => (out += d));
  child.stderr?.on('data', (d) => (out += d));
  const timer = setTimeout(() => finish({ ok: false, error: 'timeout 20 s' }), 20_000);
  const finish = (result) => {
    clearTimeout(timer);
    console.log(JSON.stringify({ electron: process.versions.electron, node: process.versions.node, abi: process.versions.modules, ...result, childOutput: out.trim() || undefined }, null, 2));
    child.kill();
    app.exit(result.ok ? 0 : 1);
  };
  child.on('message', (m) => finish(m));
  child.on('exit', (code) => code && finish({ ok: false, error: `child exited with code ${code}` }));
});
