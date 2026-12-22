/**
 * Manual check of the Windows Credential Manager. Run: npm run check:keyring
 * Writes, reads and deletes one throw-away secret (name MAGNUS_SELFTEST_xxxx, service "magnus").
 * Prints only OK / FAIL per step: no values, no error details.
 */
import { createKeyringStore } from '../security/key-store.js';
import { runKeyringSelfTest } from '../security/keyring-selftest.js';

const result = runKeyringSelfTest(createKeyringStore());
console.log('\nПроверка связки ключей Windows (Credential Manager)\n');
for (const line of result.lines) console.log(`  ${line}`);
console.log(result.ok ? '\nИтог: OK\n' : '\nИтог: FAIL (подробности не печатаются: в них могут быть чужие данные)\n');
process.exitCode = result.ok ? 0 : 1;
