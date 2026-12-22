// Live check: the built agent process answers a private request through Ollama. Run: npm run app:build && npm run app:smoke-agent
// No keys are used or sent. Needs Ollama running with the configured model.
const { app, utilityProcess } = require('electron');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const events = [];
let finished = false;

app.whenReady().then(() => {
  const child = utilityProcess.fork(path.join(root, 'out', 'main', 'agent.js'), [], {
    serviceName: 'magnus-agent-smoke',
    stdio: 'pipe',
    env: { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '', TEMP: process.env.TEMP ?? '' },
  });
  let out = '';
  child.stdout?.on('data', (d) => (out += d));
  child.stderr?.on('data', (d) => (out += d));
  const finish = (code, note) => {
    if (finished) return;
    finished = true;
    console.log(JSON.stringify({ note, events: events.slice(0, 40), childOutput: out.trim() || undefined }, null, 2));
    child.kill();
    app.exit(code);
  };
  const timer = setTimeout(() => finish(1, 'timeout 120 s'), 120_000);
  child.on('exit', (c) => finish(1, `agent exited with code ${c}`));
  child.on('message', (m) => {
    if (m.type === 'ready') {
      child.postMessage({ type: 'run', runId: 'smoke1', messages: [{ role: 'user', content: 'Ответь одним словом: привет' }], private: true });
    } else if (m.type === 'event') {
      events.push(m.event);
      if (['finish', 'error', 'aborted'].includes(m.event.type)) {
        clearTimeout(timer);
        finish(m.event.type === 'finish' ? 0 : 1, m.event.type);
      }
    } else if (m.type === 'fatal') {
      finish(1, `fatal: ${m.message}`);
    }
  });
  child.postMessage({
    type: 'init',
    projectRoot: root,
    env: { MAGNUS_CLOUD: 'off' },
    secrets: {},
    permissions: { readFiles: true, writeFiles: false },
  });
});
