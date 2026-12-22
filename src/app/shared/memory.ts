import { z } from 'zod';

/**
 * The memory of the owner: short notes that the owner wrote or confirmed. Plain data and no Node imports (the window uses it too).
 * Nothing is ever stored without the owner's click; the agent cannot write here.
 */
import type { PlaybookPanel } from './playbooks.js';
export const MEMORY_MAX_TEXT = 500;
export const MEMORY_MAX_ENTRIES = 100;
/** The most that goes into one request, and the most entries (the local model has a small window). */
export const MEMORY_CONTEXT_CHARS = 3000;
export const MEMORY_CONTEXT_ENTRIES = 20;

export type MemorySource = 'manual' | 'message' | 'web';

export interface MemoryEntry {
  id: number;
  created: number;
  updated: number;
  text: string;
  source: MemorySource;
  /** The owner allowed cloud models to see this note. Default: no. */
  cloudOk: boolean;
  /** A note that came from the internet (approved by the owner): the address of the source. */
  sourceUrl?: string;
}

/** A note the agent suggested from the internet. Waits in the queue; it is memory only after the owner approves it. */
export interface MemoryProposal {
  id: number;
  created: number;
  title: string;
  text: string;
  /** The address of the source (no query part). */
  source: string;
  host: string;
}

export const PROPOSAL_MAX_TITLE = 80;
export const PROPOSAL_MAX_PENDING = 30;
export const PROPOSAL_MAX_PER_DAY = 10;

export interface MemoryPanel {
  entries: MemoryEntry[];
  count: number;
  maxEntries: number;
  maxText: number;
  /** Characters of all notes (what the owner's memory weighs). */
  chars: number;
  /** The queue "Предложенные": notes the agent suggested from the internet, waiting for the owner. */
  proposals?: MemoryProposal[];
  /** Setting: suggested notes are added without asking. Off by default. */
  autoApprove?: boolean;
  /** The routines ("приёмы"): the queue and the approved list. */
  playbooks?: PlaybookPanel;
}

/** Strict: only these fields. The text is checked again in main (the filter, the length, the count). */
export const memoryAddSchema = z.strictObject({ text: z.string().max(MEMORY_MAX_TEXT * 4), cloudOk: z.boolean().optional() });
export const memoryUpdateSchema = z
  .strictObject({ id: z.number().int().positive(), text: z.string().max(MEMORY_MAX_TEXT * 4).optional(), cloudOk: z.boolean().optional() })
  .refine((v) => v.text !== undefined || v.cloudOk !== undefined, { message: 'nothing to change' });
export const memoryDeleteSchema = z.strictObject({ id: z.number().int().positive() });
/** The owner's decision about a suggested note: approve (maybe edited), or reject. */
export const proposalDecideSchema = z.strictObject({
  id: z.number().int().positive(),
  action: z.enum(['approve', 'reject']),
  title: z.string().max(PROPOSAL_MAX_TITLE * 4).optional(),
  text: z.string().max(MEMORY_MAX_TEXT * 4).optional(),
  cloudOk: z.boolean().optional(),
});
export const autoApproveSetSchema = z.strictObject({ value: z.boolean() });
/** "Delete everything" must say so on purpose. */
export const memoryClearSchema = z.strictObject({ confirm: z.literal(true) });
/** "Запомнить" on a message: the id of the message and the (editable) text the owner confirms. */
export const memoryFromMessageSchema = z.strictObject({ messageId: z.number().int().positive(), text: z.string().max(MEMORY_MAX_TEXT * 4), cloudOk: z.boolean().optional() });

export type MemoryAddInput = z.infer<typeof memoryAddSchema>;
export type MemoryUpdateInput = z.infer<typeof memoryUpdateSchema>;
export type MemoryFromMessageInput = z.infer<typeof memoryFromMessageSchema>;
