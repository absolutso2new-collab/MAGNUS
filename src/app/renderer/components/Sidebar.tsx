import { useState } from 'react';

export type ScreenId = 'chat' | 'logs' | 'browser' | 'automat' | 'settings' | 'models' | 'mcp' | 'help' | 'memory';

interface Item {
  id: ScreenId;
  label: string;
  /** The longer name for the tooltip. */
  title?: string;
  /** Path of a 24x24 line icon (drawn here, nothing is loaded). */
  icon: string;
}

/** The sections of the work, on top. */
const MAIN: readonly Item[] = [
  { id: 'chat', label: 'Чат', icon: 'M4 5h16v11H9l-5 4z' },
  { id: 'browser', label: 'Браузер', title: 'Браузер Магнуса: что он ищет и читает в интернете', icon: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M3 12h18 M12 3c2.5 2.6 3.7 5.6 3.7 9s-1.2 6.4-3.7 9c-2.5-2.6-3.7-5.6-3.7-9S9.5 5.6 12 3z' },
  { id: 'automat', label: 'Автомат', title: 'Автомат: терминал, программы, экран и администратор', icon: 'M4 5h16v11H4z M8 20h8 M12 16v4 M8 9l2.5 2L8 13 M13 13h3' },
  { id: 'memory', label: 'Память', icon: 'M12 3a6 6 0 0 0-6 6c0 3 2 4 2 7h8c0-3 2-4 2-7a6 6 0 0 0-6-6z M9 20h6' },
  { id: 'logs', label: 'Логи', icon: 'M6 3h9l3 3v15H6z M9 11h6 M9 15h6' },
];

/** The service sections, in their own group at the bottom. */
const BOTTOM: readonly Item[] = [
  { id: 'models', label: 'Модели и ключи', icon: 'M12 3l9 5-9 5-9-5z M3 13l9 5 9-5' },
  { id: 'mcp', label: 'Инструменты', title: 'Инструменты (MCP): программы, которыми Магнус пользуется', icon: 'M8 8h8v8H8z M12 3v5 M12 16v5 M3 12h5 M16 12h5' },
  { id: 'settings', label: 'Настройки', icon: 'M4 8h10 M18 8h2 M4 16h2 M10 16h10 M16 6v4 M8 14v4' },
  { id: 'help', label: 'Вопросы', icon: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M9.6 9.4a2.5 2.5 0 1 1 3.6 2.2c-.8.4-1.2 1-1.2 1.9 M12 17.2h.01' },
];

/** What the menu shows. Every value is what the app really holds; null = no data (never a made-up value). */
export interface SidebarInfo {
  notes: number | null;
}

interface Props {
  current: ScreenId;
  onSelect: (id: ScreenId) => void;
  info: SidebarInfo;
}

/** The version of the app from package.json, put in by the build (vite define). */
const VERSION: string | null = typeof __APP_VERSION__ === 'string' && __APP_VERSION__ !== '' ? __APP_VERSION__ : null;

/**
 * The left menu: icon and name, narrow. It folds to icons by the button at the bottom (and by itself in a narrow window);
 * the names stay in the page for screen readers and in the tooltips. The number of notes is a small badge on "Память".
 */
export function Sidebar({ current, onSelect, info }: Props) {
  const [collapsed, setCollapsed] = useState(false);
  const item = (it: Item) => (
    <button
      key={it.id}
      type="button"
      className={it.id === current ? 'sidebar__item sidebar__item--current' : 'sidebar__item'}
      data-screen={it.id}
      aria-current={it.id === current ? 'page' : undefined}
      title={it.title ?? it.label}
      onClick={() => onSelect(it.id)}
    >
      <svg className="sidebar__icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d={it.icon} />
      </svg>
      <span className="sidebar__label">{it.label}</span>
      {it.id === 'memory' && info.notes !== null && info.notes > 0 ? <span className="sidebar__badge" data-testid="sidebar-card-notes" title="Заметок в памяти">{info.notes}</span> : null}
    </button>
  );

  return (
    <nav className={collapsed ? 'sidebar sidebar--collapsed' : 'sidebar'} aria-label="Разделы">
      <div className="sidebar__group sidebar__group--main">{MAIN.map(item)}</div>
      <div className="sidebar__group sidebar__group--bottom">
        {BOTTOM.map(item)}
        <div className="sidebar__foot" data-testid="sidebar-card">
          <span className="sidebar__version" data-testid="sidebar-card-version" title="Версия приложения">{VERSION === null ? 'версия: нет данных' : `v${VERSION}`}</span>
          <button
            type="button"
            className="iconbtn iconbtn--small sidebar__fold"
            aria-label={collapsed ? 'Развернуть меню' : 'Свернуть меню'}
            title={collapsed ? 'Развернуть меню' : 'Свернуть меню до значков'}
            aria-pressed={collapsed}
            onClick={() => setCollapsed((c) => !c)}
          >
            <svg className="icon icon--small" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path d={collapsed ? 'M9 6l6 6-6 6' : 'M15 6l-6 6 6 6'} />
            </svg>
          </button>
        </div>
      </div>
    </nav>
  );
}
