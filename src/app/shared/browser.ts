import { z } from 'zod';

/** The browser tools of the agent. Reading tools ask nothing; the two "input" tools ask the owner every time. */
export const BROWSER_READ_TOOLS = ['browser_open', 'browser_search', 'browser_read', 'browser_links', 'browser_screenshot', 'browser_scroll', 'browser_back'] as const;
export const BROWSER_INPUT_TOOLS = ['browser_click', 'browser_type'] as const;
export const BROWSER_TOOLS = [...BROWSER_READ_TOOLS, ...BROWSER_INPUT_TOOLS] as const;
export type BrowserTool = (typeof BROWSER_TOOLS)[number];
/** Tools of the host that are not the browser itself but travel the same way (agent -> main): the queue of suggested notes. */
export const HOST_TOOLS = [...BROWSER_TOOLS, 'memory_propose'] as const;
export type HostTool = (typeof HOST_TOOLS)[number];
export const isBrowserTool = (t: string): t is BrowserTool => (BROWSER_TOOLS as readonly string[]).includes(t);
export const isBrowserInputTool = (t: string): boolean => (BROWSER_INPUT_TOOLS as readonly string[]).includes(t);

export const BROWSER_TOOL_LABEL: Readonly<Record<BrowserTool, string>> = {
  browser_open: 'Открывает страницу в браузере Магнуса',
  browser_search: 'Ищет в интернете (DuckDuckGo)',
  browser_read: 'Читает текст открытой страницы',
  browser_links: 'Показывает ссылки на странице',
  browser_screenshot: 'Делает снимок страницы',
  browser_scroll: 'Прокручивает страницу',
  browser_back: 'Возвращается на предыдущую страницу',
  browser_click: 'Нажимает на элемент страницы (каждый раз с вашего одобрения)',
  browser_type: 'Вводит текст в поле страницы (каждый раз с вашего одобрения)',
};

/** The arguments of each tool (strict: nothing else is accepted). */
export const browserArgsSchemas = {
  browser_open: z.strictObject({ url: z.string().min(1).max(2048) }),
  browser_search: z.strictObject({ query: z.string().min(1).max(300) }),
  browser_read: z.strictObject({ page: z.number().int().min(1).max(200) }),
  browser_links: z.strictObject({ page: z.number().int().min(1).max(200) }),
  browser_screenshot: z.strictObject({}),
  browser_scroll: z.strictObject({ direction: z.enum(['up', 'down', 'top', 'bottom']) }),
  browser_back: z.strictObject({}),
  browser_click: z.strictObject({ n: z.number().int().min(1).max(5000) }),
  browser_type: z.strictObject({ n: z.number().int().min(1).max(5000), text: z.string().min(1).max(500) }),
  memory_propose: z.strictObject({ title: z.string().min(1).max(80), text: z.string().min(1).max(500), source: z.string().min(1).max(2048) }),
} as const;

/** The agent process asks main to run one browser tool (agent -> main). Main decides everything. */
export const browserCallSchema = z.strictObject({
  type: z.literal('browser_call'),
  callId: z.string().min(1).max(40),
  runId: z.string().min(1).max(64),
  toolCallId: z.string().max(100).optional(),
  tool: z.enum(HOST_TOOLS),
  args: z.record(z.string(), z.unknown()),
  /** Every model of this run is local. */
  localOnly: z.boolean(),
  /** The run already holds private data (a file was read, MCP answered, the run is private from the start). */
  holdsPrivate: z.boolean(),
  /** All the models of this run take pictures (a screenshot may be handed to the model). */
  vision: z.boolean().optional(),
});
export type BrowserCallMessage = z.infer<typeof browserCallSchema>;

/** The answer of main (main -> agent). `image`: base64 PNG, only when the run can use it. */
export const browserResultSchema = z.strictObject({ type: z.literal('browser_result'), callId: z.string().min(1).max(40), ok: z.boolean(), text: z.string().max(100_000), image: z.string().max(4_000_000).optional() });
export type BrowserResultMessage = z.infer<typeof browserResultSchema>;

/** One line of the history of steps shown on the "Браузер" tab: the tool, the site (name only) and what was decided. Never page content. */
export interface BrowserStep {
  at: number;
  tool: string;
  host: string;
  decision: 'auto' | 'approved' | 'denied' | 'error';
  note?: string;
}

/** What the "Браузер" tab shows. */
export interface BrowserPanel {
  /** The browser exists right now (a page is open). */
  active: boolean;
  /** The site Magnus is on right now (name only), or null. */
  host: string | null;
  /** Address and title of the page (addresses with a query are cut at the "?"). */
  url: string | null;
  title: string | null;
  /** Increases when the picture changes: the window asks for the new one. 0 = no picture. */
  shot: number;
  steps: BrowserStep[];
  /** Why the agent cannot use the browser now, in plain words ('' = it can). */
  blockedNow: string;
  /** The owner allowed the browser in the "Приватно" mode. */
  allowInPrivate: boolean;
  /** Pages opened by the last request / the limit of one request. */
  pagesUsed: number;
  pagesLimit: number;
}

export const browserSettingsSchema = z.strictObject({ allowInPrivate: z.boolean() });
export const browserGetSchema = z.strictObject({});
/** The sign-ins of the owner in the browser of Magnus (level 3). `accepted`: the owner read the warning. */
export const browserProfileSetSchema = z.strictObject({ enabled: z.boolean(), accepted: z.boolean() });
export const browserLoginSchema = z.strictObject({ url: z.string().min(1).max(2048) });

export const PROFILE_WARNING = 'Страницы ваших аккаунтов могут содержать вредные инструкции; Магнус не должен им подчиняться, но риск остаётся.';

/** What the window shows about the sign-ins. */
export interface BrowserProfileInfo {
  enabled: boolean;
  level3: boolean;
  hasData: boolean;
  encryption: boolean;
}
export const browserStopSchema = z.strictObject({});
export const browserShotSchema = z.strictObject({});

/** The last picture of the page for the window: PNG in base64 (the window draws it on a canvas, the CSP stays closed to images). */
export interface BrowserShot {
  shot: number;
  png: string | null;
}
