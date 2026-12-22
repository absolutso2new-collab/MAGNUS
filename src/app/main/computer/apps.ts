import type { AppEntry } from '../../shared/computer.js';
import type { ProcessHost } from './process-host.js';

/** Fixed text: the shortcuts of the Start menu of this user and of all users, with what they point to, and the list of Start itself (store apps too). */
const DISCOVER_SCRIPT = [
  "$ErrorActionPreference='SilentlyContinue'",
  '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)',
  '$s=New-Object -ComObject WScript.Shell',
  "$roots=@([Environment]::GetFolderPath('Programs'),[Environment]::GetFolderPath('CommonPrograms'))",
  "$l=@(foreach($r in $roots){Get-ChildItem -LiteralPath $r -Recurse -Filter *.lnk | ForEach-Object { $t=$s.CreateShortcut($_.FullName).TargetPath; if($t -like '*.exe'){[pscustomobject]@{name=$_.BaseName;path=$t}} } })",
  "$l+=@(Get-StartApps | ForEach-Object { [pscustomobject]@{name=$_.Name;path=('shell:AppsFolder\\'+$_.AppID)} })",
  "$desk=@([Environment]::GetFolderPath('Desktop'),[Environment]::GetFolderPath('CommonDesktopDirectory'))",
  "$l+=@(foreach($r in $desk){Get-ChildItem -LiteralPath $r -File | Where-Object { @('.lnk','.url','.exe','.bat','.cmd') -contains $_.Extension.ToLower() } | ForEach-Object { [pscustomobject]@{name=$_.BaseName;path=$_.FullName} } })",
  '$l | ConvertTo-Json -Compress',
].join(';');

const MAX_APPS = 800;
export const APPS_FOLDER_PREFIX = 'shell:AppsFolder\\';
const EXE_PATH = /^[A-Za-z]:\\.*\.exe$/i;
const APP_ID = /^shell:AppsFolder\\[^\s"<>|*?\\][^"<>|*?]{0,400}$/;

/** A shortcut or a script of the desktop: opened as a double click does (a game of Steam is a .url there). */
const SHORTCUT = /^[A-Za-z]:\\[^"<>|*?]{1,400}\.(lnk|url|bat|cmd)$/i;
const ON_DESKTOP = /\\(Desktop|Рабочий стол)\\[^\\]+$/i;

/** A row of the list is a program file or an entry of Start (`shell:AppsFolder\<id>`, started through the Explorer). */
export const isAppsFolderPath = (p: string): boolean => APP_ID.test(p);
export const isShortcutPath = (p: string): boolean => SHORTCUT.test(p);
/** The rows that came from the desktop of the owner: what the owner sees and names in their own words. */
export const desktopNames = (list: readonly AppEntry[]): string[] => list.filter((a) => ON_DESKTOP.test(a.path)).map((a) => a.name);

export function parseAppList(raw: string): AppEntry[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  const seen = new Set<string>();
  const out: AppEntry[] = [];
  for (const r of rows) {
    const name = (r as { name?: unknown } | null)?.name;
    const p = (r as { path?: unknown } | null)?.path;
    if (typeof name !== 'string' || typeof p !== 'string' || name.trim() === '' || !(EXE_PATH.test(p) || APP_ID.test(p) || SHORTCUT.test(p))) continue;
    const key = name.trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name: name.trim(), path: p });
    if (out.length >= MAX_APPS) break;
  }
  return out;
}

export function findApp(list: readonly AppEntry[], name: string): AppEntry | undefined {
  const q = name.trim().toLowerCase();
  const exact = list.find((a) => a.name.toLowerCase() === q);
  if (exact) return exact;
  const part = list.filter((a) => a.name.toLowerCase().includes(q));
  return part.length === 1 ? part[0] : undefined;
}

/** How the owner calls programs in Russian and in short: each word list leads to the words to look for in the list of this computer. */
const ALIASES: ReadonlyArray<readonly [RegExp, readonly string[]]> = [
  [/^(бимка|бимку|бимки|бимнг|бименджи|бименджи драйв|бим|beamng|beam ng|beamng drive)$/, ['beamng']],
  [/^(телеграм+|телега|телегу|тг|tg|telegram)$/, ['telegram', 'ayugram', 'kotatogram', '64gram']],
  [/^(хром|гугл хром|google chrome|chrome)$/, ['google chrome', 'chrome']],
  [/^(яндекс|яндекс браузер|yandex|yandex browser)$/, ['yandex', 'яндекс']],
  [/^(эдж|edge|microsoft edge)$/, ['microsoft edge', 'edge']],
  [/^(файрфокс|фаерфокс|лиса|firefox)$/, ['firefox']],
  [/^(опера|opera)$/, ['opera']],
  [/^(дискорд|discord)$/, ['discord']],
  [/^(стим|steam)$/, ['steam']],
  [/^(вс ?код|vs ?code|vscode|код)$/, ['visual studio code', 'vs code']],
  [/^(ворд|word)$/, ['word']],
  [/^(эксель|excel)$/, ['excel']],
  [/^(спотифай|spotify)$/, ['spotify']],
  [/^(обс|obs)$/, ['obs studio', 'obs']],
  [/^(блендер|blender)$/, ['blender']],
  [/^(роблокс|roblox)$/, ['roblox player', 'roblox']],
  [/^(роблокс студио|roblox studio)$/, ['roblox studio']],
  [/^(ватсап|вотсап|whatsapp)$/, ['whatsapp']],
  [/^(вк|вконтакте|vk)$/, ['vk', 'вконтакте']],
  [/^(терминал|terminal|windows terminal)$/, ['terminal', 'терминал']],
  [/^(калькулятор|calculator|calc)$/, ['калькулятор', 'calculator']],
  [/^(блокнот|notepad)$/, ['блокнот', 'notepad']],
  [/^(пейнт|paint)$/, ['paint']],
];

/** Parts of Windows that every computer has: started by a fixed command even when the list of Start does not name them. */
const BUILT_IN: ReadonlyArray<readonly [RegExp, { name: string; command: string; args: readonly string[] }]> = [
  [/^(блокнот|notepad)$/, { name: 'Блокнот', command: 'notepad.exe', args: [] }],
  [/^(калькулятор|calculator|calc)$/, { name: 'Калькулятор', command: 'calc.exe', args: [] }],
  [/^(проводник|explorer|файлы|мой компьютер)$/, { name: 'Проводник', command: 'explorer.exe', args: [] }],
  [/^(пейнт|paint|mspaint)$/, { name: 'Paint', command: 'mspaint.exe', args: [] }],
  [/^(командная строка|cmd|консоль)$/, { name: 'Командная строка', command: 'cmd.exe', args: [] }],
  [/^(powershell|пауэршелл|повершелл)$/, { name: 'PowerShell', command: 'powershell.exe', args: [] }],
  [/^(диспетчер задач|task manager|taskmgr)$/, { name: 'Диспетчер задач', command: 'taskmgr.exe', args: [] }],
  [/^(настройки|параметры|settings|настройки windows|параметры windows)$/, { name: 'Параметры Windows', command: 'explorer.exe', args: ['ms-settings:'] }],
  [/^(панель управления|control panel)$/, { name: 'Панель управления', command: 'control.exe', args: [] }],
];

const norm = (s: string): string => s.toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]+/gi, ' ').trim();

export interface AppMatch {
  entry?: AppEntry;
  builtIn?: { name: string; command: string; args: readonly string[] };
  /** The closest names, when nothing fits: the model picks one and asks again. */
  near: string[];
}

function score(name: string, q: string): number {
  if (name === q) return 100;
  if (name.startsWith(`${q} `)) return 80;
  if (name.startsWith(q)) return 70;
  if (` ${name} `.includes(` ${q} `)) return 60;
  if (name.includes(q)) return 50;
  const words = q.split(' ').filter((w) => w.length >= 3);
  const hit = words.filter((w) => name.includes(w)).length;
  return words.length > 0 && hit > 0 ? 10 + Math.round((30 * hit) / words.length) : 0;
}

/**
 * The best program for a name as a person says it: the list of this computer first (the owner's own rows win), then the usual Russian
 * and short names, then the parts of Windows. Unlike `findApp` it picks the closest one instead of asking for an exact name.
 */
export function resolveApp(list: readonly AppEntry[], wanted: string): AppMatch {
  const q = norm(wanted.replace(/\.exe$/i, ''));
  if (q === '') return { near: [] };
  const best = (query: string): { entry: AppEntry; value: number } | undefined => {
    let top: { entry: AppEntry; value: number } | undefined;
    for (const entry of list) {
      const n = norm(entry.name);
      const value = score(n, query) + (entry.custom === true ? 5 : 0) - Math.min(4, Math.floor(n.length / 20)) - (/uninstall|удал|setup|install|help|справка|readme/.test(n) ? 40 : 0);
      if (value > 0 && (top === undefined || value > top.value)) top = { entry, value };
    }
    return top;
  };
  const direct = best(q);
  if (direct && direct.value >= 50) return { entry: direct.entry, near: [] };
  for (const [re, words] of ALIASES) {
    if (!re.test(q)) continue;
    for (const w of words) {
      const hit = best(w);
      if (hit && hit.value >= 50) return { entry: hit.entry, near: [] };
    }
  }
  for (const [re, builtIn] of BUILT_IN) if (re.test(q)) return { builtIn, near: [] };
  if (direct && direct.value >= 25) return { entry: direct.entry, near: [] };
  const near = list
    .map((entry) => ({ name: entry.name, value: score(norm(entry.name), q.split(' ')[0] ?? q) }))
    .filter((r) => r.value > 0)
    .sort((a, b) => b.value - a.value)
    .slice(0, 8)
    .map((r) => r.name);
  return { near };
}

/** The command that starts a row of the list: the file itself, or the Explorer for an entry of Start. */
export function launchSpec(entry: AppEntry, args: readonly string[]): { command: string; args: string[] } {
  return isAppsFolderPath(entry.path) || isShortcutPath(entry.path) ? { command: 'explorer.exe', args: [entry.path] } : { command: entry.path, args: [...args] };
}

export async function discoverApps(host: ProcessHost, env: Record<string, string>): Promise<AppEntry[]> {
  const r = await host.runFixed('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', DISCOVER_SCRIPT], { timeoutMs: 30_000, env });
  return r.code === 0 ? parseAppList(r.stdout) : [];
}
