/**
 * Deterministic zero-LLM local PC command parser (inspired by Opensky's local fast-path).
 * Handles frequent desktop commands (media, volume, scroll, hotkeys, open app/folder, web search)
 * in <1ms without waiting for a local or cloud LLM round-trip.
 */

export type FastCommand =
  | { tool: 'media_key'; args: { key: 'play_pause' | 'next' | 'previous' | 'stop' | 'volume_up' | 'volume_down' | 'volume_mute' } }
  | { tool: 'mouse_scroll'; args: { delta: number } }
  | { tool: 'hotkey'; args: { keys: string } }
  | { tool: 'key_press'; args: { key: string } }
  | { tool: 'open_app'; args: { name: string } }
  | { tool: 'open_folder'; args: { path: string } }
  | { tool: 'search_web'; args: { engine: 'google' | 'yandex' | 'youtube'; query: string } };

/** Canonical key aliases (modeled after Opensky's aliasKeys) so local models and users never fail on key spelling. */
export const KEY_ALIASES: Readonly<Record<string, string>> = {
  control: 'ctrl',
  ctl: 'ctrl',
  cmd: 'ctrl',
  command: 'ctrl',
  win: 'meta',
  windows: 'meta',
  super: 'meta',
  option: 'alt',
  opt: 'alt',
  return: 'enter',
  cr: 'enter',
  esc: 'escape',
  del: 'delete',
  bs: 'backspace',
  spacebar: 'space',
  'space bar': 'space',
  arrowup: 'up',
  arrow_up: 'up',
  'arrow up': 'up',
  arrowdown: 'down',
  arrow_down: 'down',
  'arrow down': 'down',
  arrowleft: 'left',
  arrow_left: 'left',
  'arrow left': 'left',
  arrowright: 'right',
  arrow_right: 'right',
  'arrow right': 'right',
  pgup: 'pageup',
  page_up: 'pageup',
  'page up': 'pageup',
  pgdn: 'pagedown',
  page_down: 'pagedown',
  'page down': 'pagedown',
};

export function normalizeHotkey(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s*\+\s*/g, '+')
    .split('+')
    .map((part) => (Object.hasOwn(KEY_ALIASES, part) ? KEY_ALIASES[part]! : part))
    .join('+');
}

const FOLDER_ALIASES: Readonly<Record<string, string>> = {
  загрузки: 'downloads',
  downloads: 'downloads',
  документы: 'documents',
  documents: 'documents',
  'рабочий стол': 'desktop',
  desktop: 'desktop',
  картинки: 'pictures',
  изображения: 'pictures',
  pictures: 'pictures',
  видео: 'videos',
  videos: 'videos',
};

const APP_ALIASES: Readonly<Record<string, string>> = {
  калькулятор: 'calc',
  calculator: 'calc',
  блокнот: 'notepad',
  notepad: 'notepad',
  проводник: 'explorer',
  explorer: 'explorer',
  настройки: 'ms-settings:',
  параметры: 'ms-settings:',
  settings: 'ms-settings:',
  хром: 'chrome',
  'гугл хром': 'chrome',
  chrome: 'chrome',
  телеграм: 'telegram',
  тг: 'telegram',
  telegram: 'telegram',
  дискорд: 'discord',
  discord: 'discord',
  стим: 'steam',
  steam: 'steam',
};

function stripPolitePrefix(raw: string): string {
  return raw
    .trim()
    .replace(/[.!?]+$/u, '')
    .replace(/^(?:магнус|magnus)[,\s]+/iu, '')
    .replace(/^(?:пожалуйста|плиз|please)[,\s]+/iu, '')
    .replace(/[,\s]+(?:пожалуйста|плиз|please)$/iu, '')
    .trim();
}

/**
 * Parses a short direct user command into a deterministic PC action, or returns undefined
 * when the request needs LLM reasoning.
 */
export function parseFastCommand(raw: string): FastCommand | undefined {
  const text = stripPolitePrefix(raw);
  if (text === '' || text.length > 120) return undefined;
  const low = text.toLowerCase().replace(/\s+/g, ' ');

  // 1. Media & Volume
  if (/^(пауза|плей|играй|продолжи|play|pause|play\/pause)$/.test(low)) return { tool: 'media_key', args: { key: 'play_pause' } };
  if (/^(дальше|следующий( трек)?|next( track)?)$/.test(low)) return { tool: 'media_key', args: { key: 'next' } };
  if (/^(назад трек|предыдущий( трек)?|prev(ious)?( track)?)$/.test(low)) return { tool: 'media_key', args: { key: 'previous' } };
  if (/^(громче|прибавь звук|volume up)$/.test(low)) return { tool: 'media_key', args: { key: 'volume_up' } };
  if (/^(тише|убавь звук|volume down)$/.test(low)) return { tool: 'media_key', args: { key: 'volume_down' } };
  if (/^(выключи звук|без звука|мут|mute|unmute)$/.test(low)) return { tool: 'media_key', args: { key: 'volume_mute' } };

  // 2. Scroll
  if (/^(скролл|прокрути|листай|scroll)\s+(вниз|down)$/.test(low)) return { tool: 'mouse_scroll', args: { delta: -5 } };
  if (/^(скролл|прокрути|листай|scroll)\s+(вверх|up)$/.test(low)) return { tool: 'mouse_scroll', args: { delta: 5 } };

  // 3. Common hotkeys & single keys
  if (/^(скопируй|копировать|copy)$/.test(low)) return { tool: 'hotkey', args: { keys: 'ctrl+c' } };
  if (/^(вставь|вставить|paste)$/.test(low)) return { tool: 'hotkey', args: { keys: 'ctrl+v' } };
  if (/^(отмени|отмена|undo)$/.test(low)) return { tool: 'hotkey', args: { keys: 'ctrl+z' } };
  if (/^(закрой вкладку|close tab)$/.test(low)) return { tool: 'hotkey', args: { keys: 'ctrl+w' } };
  if (/^(новая вкладка|new tab)$/.test(low)) return { tool: 'hotkey', args: { keys: 'ctrl+t' } };
  if (/^(обнови страницу|обнови|refresh|reload)$/.test(low)) return { tool: 'key_press', args: { key: 'f5' } };
  if (/^(сверни вс[её]( окна)?|покажи рабочий стол|show desktop)$/.test(low)) return { tool: 'hotkey', args: { keys: 'meta+d' } };

  const keyMatch = /^(?:нажми|press)\s+([a-z0-9_+ ]{1,30})$/i.exec(low);
  if (keyMatch) {
    const norm = normalizeHotkey(keyMatch[1]!);
    if (norm.includes('+')) return { tool: 'hotkey', args: { keys: norm } };
    return { tool: 'key_press', args: { key: norm } };
  }

  // 4. Web search
  const searchMatch = /^(?:найди|поищи|search)\s+(?:в|на|in|on)\s+(гугле|google|яндексе|yandex|ютубе|youtube)\s+(.+)$/i.exec(text);
  if (searchMatch) {
    const rawEng = searchMatch[1]!.toLowerCase();
    const engine: 'google' | 'yandex' | 'youtube' = rawEng.startsWith('ютуб') || rawEng === 'youtube'
      ? 'youtube'
      : rawEng.startsWith('яндекс') || rawEng === 'yandex'
        ? 'yandex'
        : 'google';
    return { tool: 'search_web', args: { engine, query: searchMatch[2]!.trim() } };
  }

  // 5. Open folder / app
  const openMatch = /^(?:открой|запусти|open|launch)\s+(.+)$/i.exec(text);
  if (openMatch) {
    const target = openMatch[1]!.trim();
    const targetLow = target.toLowerCase();
    if (Object.hasOwn(FOLDER_ALIASES, targetLow)) {
      return { tool: 'open_folder', args: { path: FOLDER_ALIASES[targetLow]! } };
    }
    if (Object.hasOwn(APP_ALIASES, targetLow)) {
      return { tool: 'open_app', args: { name: APP_ALIASES[targetLow]! } };
    }
    // Only fast-path simple 1-2 word app names; complex sentences go to LLM
    if (target.split(/\s+/).length <= 2 && !/[/:\\]/.test(target)) {
      return { tool: 'open_app', args: { name: target } };
    }
  }

  return undefined;
}
