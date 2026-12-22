import { z } from 'zod';
import type { ChallengeBitmap } from './challenge.js';

export type ApprovalStatus = 'pending' | 'approved' | 'declined' | 'timeout' | 'killed' | 'abandoned_on_restart' | 'args_changed' | 'permission_revoked';

/** What the approval window shows. Built by our code from the real arguments, never from the model's words. */
export interface ApprovalPreview {
  /** "Записать файл" */
  title: string;
  tool: string;
  /** Full path after normalization and the path guard (write_file). */
  path?: string;
  /** Set when the path guard refused the path: the action cannot be allowed. */
  pathError?: string;
  /** True when the file is outside the sandbox: the window says so. */
  outsideSandbox?: boolean;
  mode?: 'create' | 'overwrite';
  bytes?: number;
  /** SHA-256 of the whole content (UTF-8), in full: what the owner can compare, however long the text is. */
  contentSha256?: string;
  /** First characters of the content (text only). */
  contentPreview?: string;
  truncated?: boolean;
  backupNote?: string;
  /** For a tool without a dedicated view: the arguments as text, shortened. */
  rawArgs?: string;
  /** False when the action cannot be performed as asked (the owner can only decline). */
  allowable: boolean;
}

/** One request as the approval window gets it. */
export interface ApprovalView {
  id: string;
  /** Run of the chat task the request belongs to. */
  runId: string;
  tool: string;
  /** First 12 hex characters of the arguments hash (the approval is bound to the full hash). */
  hashShort: string;
  createdAt: number;
  expiresAt: number;
  /** Allow is refused before this time (protection against an accidental click). */
  armedAt: number;
  /** Private chat task. */
  private: boolean;
  preview: ApprovalPreview;
  /** F2: when set, Allow needs the code drawn here (a picture, not text). Absent: a click is enough. */
  challenge?: ChallengeBitmap;
}

export interface ApprovalSnapshot {
  /** Oldest first. */
  views: ApprovalView[];
  /** The main process clock, so the countdown does not depend on the page's clock. */
  now: number;
}

export const approvalDecideSchema = z.strictObject({ id: z.string().min(1).max(64), decision: z.enum(['allow', 'decline']), code: z.string().regex(/^\d{5}$/).optional() });
export type ApprovalDecideInput = z.infer<typeof approvalDecideSchema>;

export type DecideResult = { ok: true } | { ok: false; reason: 'unknown' | 'closed' | 'too_early' | 'not_allowable' | 'code_required' | 'bad_code' | 'locked' };

/** The bridge of the approval window (window.magnusApproval). */
export interface ApprovalBridge {
  getSnapshot(): Promise<{ ok: true; data: ApprovalSnapshot } | { ok: false; error: string }>;
  decide(input: ApprovalDecideInput): Promise<{ ok: true; data: DecideResult } | { ok: false; error: string }>;
  /** Emergency stop (the same kill switch as the hotkey). */
  killAll(): Promise<{ ok: true; data: Record<string, never> } | { ok: false; error: string }>;
  onUpdate(listener: (snapshot: ApprovalSnapshot) => void): () => void;
}
