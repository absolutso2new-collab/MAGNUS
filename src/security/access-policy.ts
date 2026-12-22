import { homedir } from 'node:os';
import path from 'node:path';
import { checkRawInput, isInside, PathGuardError, resolveSafePath, type PathGuardReason } from './path-guard.js';
import { checkRawSegments, judgePath, type ZoneConfig } from './zones.js';

/**
 * The one checkpoint for file paths: which places the agent may read or write at this moment.
 * Every file operation asks `authorizePath`; nothing else decides a path. Levels are described in ARCHITECTURE.md.
 */

export type AccessLevelNumber = 1 | 2 | 3;

/** What main hands over for one run (level and folders) plus what the agent itself knows about the run (localOnly). */
export interface RunAccess {
  level: AccessLevelNumber;
  /** Real paths of the folders chosen for level 2 (ignored at the other levels). */
  folders: readonly string[];
  /** True when this run goes to Ollama from its start (private, cloud off, no keys). Reading outside the sandbox needs it. */
  localOnly: boolean;
  /** Level 3 only: the wall-clock time (ms) when it ends, sent by main. From that moment the level counts as 1. */
  until?: number;
  /** Level 3 only: the owner chose "no limit", so there is no deadline. Without this flag a level 3 with no deadline counts as level 1. */
  unlimited?: boolean;
  /** Level 3 only: the owner ticked "write to system folders". Gone as soon as the level is not 3. */
  systemWrite?: boolean;
  /** Level 3 only: cloud models may see files and tool results (the filter of secrets still applies). Gone as soon as the level is not 3. */
  cloudFiles?: boolean;
  /** Level 3 only: a session of the "Автомат" mode is on. Writes need no click; the hard boundaries stay. */
  automat?: boolean;
  /**
   * Files made in a run that had read personal data outside the sandbox (see `taintKey`). A run that may use the
   * cloud does not read them; only the owner can remove a mark.
   */
  tainted?: readonly string[];
}

/** The form in which a real path is stored in the marked list: absolute, one letter case. */
export const taintKey = (realPath: string): string => path.resolve(realPath).toLowerCase();

export interface AccessPolicy extends RunAccess {
  zones: ZoneConfig;
  /** Folders that may be read at every level (docs). */
  docsRoots: readonly string[];
}

export const LEVEL_ONE: RunAccess = { level: 1, folders: [], localOnly: false };

/**
 * The agent's own check of the deadline of level 3, so a late "back to level 1" message from main changes nothing.
 * It can only SHORTEN access: after the deadline, with a deadline that is not a number, or with no deadline at all
 * level 3 becomes level 1; it never raises a level and does not touch levels 1 and 2.
 */
export function applyDeadline(access: RunAccess, nowMs: number): RunAccess {
  if (access.level !== 3) {
    const { systemWrite: _s, unlimited: _u, cloudFiles: _c, automat: _a, ...rest } = access;
    return rest;
  }
  if (access.unlimited === true && access.until === undefined) return access;
  if (access.until !== undefined && Number.isFinite(access.until) && nowMs < access.until) return access;
  const { systemWrite: _s, unlimited: _u, until: _t, cloudFiles: _c, automat: _a, ...rest } = access;
  return { ...rest, level: 1, folders: [] };
}

export type DenyCategory = 'forbidden' | 'outside_level' | 'cloud_run' | 'link' | 'invalid' | 'executable' | 'autostart' | 'path_changed' | 'tainted';

/** The only text about a refusal that the model gets: it says nothing about what exists or why. */
export const GENERIC_DENIAL = 'This path is not available to the agent.';
const TAINTED_DENIAL = 'This file was made from personal data and can be read only in a private run. Ask the owner to turn on "Private" (Приватно) and try again.';
const CLOUD_DENIAL = 'Reading files outside the sandbox works only in a private run. Ask the owner to turn on "Private" (Приватно) and try again.';

export class AccessDeniedError extends PathGuardError {
  /** For the journal. Never shown to the model. */
  readonly category: DenyCategory;
  constructor(category: DenyCategory, reason: PathGuardReason = 'outside_roots') {
    super(reason, category === 'cloud_run' ? CLOUD_DENIAL : category === 'tainted' ? TAINTED_DENIAL : GENERIC_DENIAL);
    this.name = 'AccessDeniedError';
    this.category = category;
  }
}

export interface AuthorizedPath {
  /** The real path (links, 8.3 names and letter case resolved). Used for the work, the approval hash and the window. */
  real: string;
  insideSandbox: boolean;
  zone: 'sandbox' | 'docs' | 'outside';
  /** Set for a read of a marked file by a local-only run: whatever the run writes next is derived from it. */
  tainted?: boolean;
}

function fromGuard(e: unknown): never {
  if (e instanceof AccessDeniedError) throw e;
  if (e instanceof PathGuardError) {
    const category: DenyCategory = e.reason === 'forbidden' || e.reason === 'executable' || e.reason === 'autostart' || e.reason === 'link' ? e.reason : 'invalid';
    throw new AccessDeniedError(category, e.reason);
  }
  throw new AccessDeniedError('invalid', 'invalid');
}

/**
 * A run that may use the cloud sees "sandbox\..." and "~\..." in the answers of the tools (audit N7) and sends such paths back.
 * This turns the first segment into the real folder; the result is judged like any other path. A local-only run saw real paths.
 */
function expandShortened(input: string, policy: AccessPolicy): string {
  if (policy.localOnly) return input;
  const [first = '', ...rest] = input.split(/[\\/]+/);
  const base = first.toLowerCase() === 'sandbox' ? policy.zones.sandbox : first === '~' ? (policy.zones.profileDir ?? homedir()) : undefined;
  if (base === undefined) return input;
  const segments = rest.filter((s) => s !== '' && s !== '.');
  if (segments.includes('..')) throw new AccessDeniedError('invalid', 'invalid');
  return path.join(base, ...segments);
}

/**
 * Decides one path for reading or writing. Returns the real path or throws AccessDeniedError.
 * Pure check: creates nothing. In the sandbox any link is refused; elsewhere a link is followed and the
 * REAL path is judged against the forbidden list and the chosen folders.
 */
export function authorizePath(rawInput: string, mode: 'read' | 'write', policy: AccessPolicy): AuthorizedPath {
  try {
    checkRawInput(rawInput);
    checkRawSegments(rawInput);
  } catch (e) {
    return fromGuard(e);
  }
  const { zones } = policy;
  const input = expandShortened(rawInput, policy);
  const lexical = path.resolve(zones.sandbox, input);
  /** A marked file: refused to a run that may use the cloud, reported to a local-only one. */
  const checkMark = (real: string): { tainted?: true } => {
    if (mode !== 'read' || !policy.tainted?.includes(taintKey(real))) return {};
    if (!policy.localOnly) throw new AccessDeniedError('tainted');
    return { tainted: true };
  };

  if (isInside(zones.sandbox, lexical)) {
    try {
      const real = resolveSafePath(input, { roots: [zones.sandbox] });
      return { real, insideSandbox: true, zone: 'sandbox', ...checkMark(real) };
    } catch (e) {
      return fromGuard(e);
    }
  }
  if (mode === 'read') {
    const docs = policy.docsRoots.find((d) => isInside(d, lexical));
    if (docs !== undefined) {
      try {
        const real = resolveSafePath(input, { roots: [docs], base: zones.sandbox });
        return { real, insideSandbox: false, zone: 'docs', ...checkMark(real) };
      } catch (e) {
        return fromGuard(e);
      }
    }
  }

  // outside the sandbox and docs: only from level 2 up
  if (policy.level === 1) throw new AccessDeniedError('outside_level');
  // only level 3 with the owner's switch lets a run that may use the cloud read outside the sandbox
  const cloudMayRead = policy.level === 3 && policy.cloudFiles === true;
  if (mode === 'read' && !policy.localOnly && !cloudMayRead) throw new AccessDeniedError('cloud_run');
  let judged;
  try {
    judged = judgePath(input, mode, zones, zones.sandbox, policy.level === 3 ? { systemRead: true, systemWrite: policy.systemWrite === true || policy.automat === true, anyWrite: policy.automat === true } : {});
  } catch (e) {
    return fromGuard(e);
  }
  if (judged.insideSandbox) throw new AccessDeniedError('link', 'link'); // a link from outside into the sandbox
  if (policy.level === 2 && !policy.folders.some((f) => isInside(f, judged.real))) throw new AccessDeniedError('outside_level');
  if (mode === 'read' && !policy.localOnly && policy.tainted?.includes(taintKey(judged.real))) throw new AccessDeniedError('tainted');
  return { real: judged.real, insideSandbox: false, zone: 'outside' };
}
