import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * `mastra dev` runs the code from .mastra/output, so process.cwd() is not the project folder.
 * Walk up until package.json with name "magnus"; MAGNUS_ROOT overrides.
 */
export function findProjectRoot(start: string = process.cwd(), env: NodeJS.ProcessEnv = process.env): string {
  if (env.MAGNUS_ROOT) return path.resolve(env.MAGNUS_ROOT);
  let dir = path.resolve(start);
  for (;;) {
    const pkg = path.join(dir, 'package.json');
    if (existsSync(pkg)) {
      try {
        if ((JSON.parse(readFileSync(pkg, 'utf8')) as { name?: string }).name === 'magnus') return dir;
      } catch {
        // unreadable package.json: keep walking up
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error(`Project root (package.json with name "magnus") not found above ${start}; set MAGNUS_ROOT`);
    dir = parent;
  }
}
