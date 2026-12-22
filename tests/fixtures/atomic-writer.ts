/**
 * Child process for tests/kill-atomic-write.test.ts: writes a file the way write_file does (writeAtomic).
 * The test kills this process hard while it writes. Not a test itself.
 *
 * usage: node --import tsx atomic-writer.ts <target> <size> <mode>
 *   mode "loop":    writes the new content again and again, prints "ready" before the first write
 *   mode "pause":   stops right before the rename (temp file complete, target untouched) and prints "tmp-written"
 */
import { writeAtomic } from '../../src/security/atomic-write.js';

const [target, sizeText, mode] = process.argv.slice(2);
if (!target || !sizeText || !mode) throw new Error('usage: atomic-writer <target> <size> <mode>');
const content = 'N'.repeat(Number(sizeText));

if (mode === 'pause') {
  writeAtomic(target, content, {
    rename: () => {
      process.stdout.write('tmp-written\n');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0); // waits forever: the test kills us here
    },
  });
} else {
  process.stdout.write('ready\n');
  for (;;) writeAtomic(target, content);
}
