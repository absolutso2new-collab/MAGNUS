import path from 'node:path';
import type { ZoneConfig } from '../../security/zones.js';

export interface RuntimeRoots {
  /** Where the built app lives (preload, renderer, agent, icons). Read only: in the installed app it is an archive. */
  codeRoot: string;
  /** Where everything that is written lives: sandbox, logs, data, backups. The project root of the zones. */
  dataRoot: string;
  packaged: boolean;
}

const isInside = (child: string, parent: string): boolean => {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/**
 * Development: the code and the data are the project folder (as before).
 * Installed: the code is resources\app.asar and the data is the userData folder of the owner. The archive is never written to,
 * so the data folder must be outside it; a wrong value fails at once instead of writing somewhere odd.
 */
export function resolveRuntimeRoots(opts: { isPackaged: boolean; appPath: string; userData: string }): RuntimeRoots {
  if (!opts.isPackaged) return { codeRoot: opts.appPath, dataRoot: opts.appPath, packaged: false };
  if (opts.userData === '' || !path.isAbsolute(opts.userData)) throw new Error('the data folder of the installed app must be an absolute path');
  if (isInside(path.resolve(opts.userData), path.resolve(opts.appPath))) throw new Error('the data folder must not be inside the app archive');
  return { codeRoot: opts.appPath, dataRoot: opts.userData, packaged: true };
}

/** The install folder: the parent of resources\app.asar (or the folder of the code if it is laid out otherwise). */
function installFolder(codeRoot: string): string {
  const resolved = path.resolve(codeRoot);
  const parent = path.dirname(resolved);
  return path.basename(parent).toLowerCase() === 'resources' ? path.dirname(parent) : parent;
}

/**
 * The installed app must not let the agent change its own program files: the install folder joins the forbidden list
 * (every level). In development the rules of the project root already cover the code, so nothing changes.
 * Only adds to the list; never removes or loosens anything.
 */
export function protectCodeRoot(zones: ZoneConfig, roots: { codeRoot: string; packaged: boolean }): ZoneConfig {
  if (!roots.packaged) return zones;
  return { ...zones, protectedPaths: [...zones.protectedPaths, installFolder(roots.codeRoot)] };
}
