/** Prints the latest warnings and errors from logs/app-*.jsonl. Run: npm run logs:errors [-- 50] */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { formatErrorLines } from '../core/app-log.js';

const dir = path.resolve(process.cwd(), 'logs');
const limit = Number(process.argv[2] ?? 20);

if (!existsSync(dir)) {
  console.log('Папки logs\\ ещё нет: ошибок нет.');
  process.exit(0);
}

const files = readdirSync(dir)
  .filter((n) => /^app-\d{4}-\d{2}-\d{2}\.jsonl$/.test(n))
  .sort();
const lines = files.flatMap((f) => readFileSync(path.join(dir, f), 'utf8').split('\n').filter(Boolean));
const out = formatErrorLines(lines, { limit: Number.isFinite(limit) && limit > 0 ? limit : 20 });
console.log(out === '' ? 'Предупреждений и ошибок нет.' : out);
