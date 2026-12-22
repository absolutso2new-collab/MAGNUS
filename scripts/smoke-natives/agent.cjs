(async () => {
  const result = { ok: true, utilityNode: process.versions.node };
  try {
    const { createClient } = await import('@libsql/client');
    const db = createClient({ url: ':memory:' });
    const r = await db.execute('select 1 as one');
    result.libsql = r.rows[0].one === 1 ? 'ok' : 'unexpected result';
    db.close();
  } catch (e) {
    result.ok = false;
    result.libsql = `FAILED: ${e.message}`;
  }
  try {
    const { Entry } = require('@napi-rs/keyring');
    result.keyring = typeof Entry === 'function' ? 'module loaded (no credential operations)' : 'Entry missing';
    if (typeof Entry !== 'function') result.ok = false;
  } catch (e) {
    result.ok = false;
    result.keyring = `FAILED: ${e.message}`;
  }
  process.parentPort.postMessage(result);
})();
