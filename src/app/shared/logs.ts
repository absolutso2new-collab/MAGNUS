import { z } from 'zod';

export const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export const MAX_LOG_PAGE = 200;
export const MAX_SEARCH_CHARS = 200;

/** Strict: unknown properties are rejected. The file name is checked against a list of allowed names in main. */
export const logsReadSchema = z.strictObject({
  file: z.string().min(1).max(64),
  cursor: z.number().int().min(0).optional(),
  limit: z.number().int().min(1).max(MAX_LOG_PAGE),
  level: z.enum(LOG_LEVELS).optional(),
  taskId: z.string().min(1).max(64).optional(),
  onlyErrors: z.boolean().optional(),
  search: z.string().min(1).max(MAX_SEARCH_CHARS).optional(),
});
export type LogsReadInput = z.infer<typeof logsReadSchema>;

export interface LogFileInfo {
  name: string;
  size: number;
}

/** One record of a log file, already cleaned of secrets and cut to a sane length. */
export interface LogEntry {
  /** file name + offset of the line: stable while the file only grows */
  id: string;
  ts: string;
  level: LogLevel;
  taskId?: string;
  title: string;
  /** The other fields of the record as one line of text. */
  details: string;
  /** The chain of causes of an error, outermost first. */
  causes: string[];
}

export interface LogPage {
  entries: LogEntry[];
  /** Where the next (older) page starts; null = the start of the file was reached. */
  nextCursor: number | null;
  /** How many bytes of the file this call looked at. */
  scannedBytes: number;
  /** Lines that could not be shown (damaged or too long). */
  skipped: number;
  fileSize: number;
}
