import { z } from 'zod';

export const PLAYBOOK_MAX_TITLE = 120;
export const PLAYBOOK_MAX_STEPS = 4000;
export const PLAYBOOK_MAX_CONDITIONS = 1000;
export const PLAYBOOK_MAX_SOURCE = 300;
export const PLAYBOOK_MAX_PER_DAY = 10;
export const PLAYBOOK_MAX_PENDING = 20;
export const PLAYBOOK_MAX_APPROVED = 100;

export interface PlaybookRow {
  id: number;
  created: number;
  title: string;
  steps: string;
  conditions: string;
  source: string;
  /** Made in a private run: shown only to private runs. */
  privateOnly: boolean;
}

/** The queue "Предложенные приёмы" and the approved list, for the tab "Память". */
export interface PlaybookPanel {
  pending: PlaybookRow[];
  approved: PlaybookRow[];
}

/** What the window may send. Only the owner's window has this channel; the agent has none. */
export const playbookDecideSchema = z.strictObject({
  id: z.number().int().positive(),
  action: z.enum(['approve', 'reject', 'delete']),
  title: z.string().max(PLAYBOOK_MAX_TITLE * 2).optional(),
  steps: z.string().max(PLAYBOOK_MAX_STEPS * 2).optional(),
  conditions: z.string().max(PLAYBOOK_MAX_CONDITIONS * 2).optional(),
});
export type PlaybookDecideInput = z.infer<typeof playbookDecideSchema>;
