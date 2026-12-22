import { AutoSwitch } from './AutoSwitch.js';

export interface AutoHomeState {
  on: boolean;
  busy: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
}

interface Props {
  /** Puts the text into the input. Nothing is sent: sending stays the owner's click or Enter. */
  onPick: (text: string) => void;
  auto: AutoHomeState;
}

/** What the ready-made scripts do in one step (stage 12). Clicking only fills the input. */
const COMMANDS: ReadonlyArray<{ title: string; text: string; icon: string }> = [
  { title: 'Открой Telegram', text: 'Открой Telegram', icon: 'M21 4L3 11l6 2 2 6 3-4 4 3z' },
  { title: 'Напиши в Telegram', text: 'Напиши в Telegram (кому): ', icon: 'M4 5h16v11H9l-5 4z' },
  { title: 'Открой сайт', text: 'Открой YouTube', icon: 'M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18z M3 12h18 M12 3c3 3 3 15 0 18 M12 3c-3 3-3 15 0 18' },
  { title: 'Найди в интернете', text: 'Найди в интернете: ', icon: 'M11 4a7 7 0 1 0 0 14a7 7 0 0 0 0-14z M16 16l5 5' },
  { title: 'Запусти программу', text: 'Запусти ', icon: 'M8 5l11 7-11 7z' },
  { title: 'Скачай и установи', text: 'Скачай и установи ', icon: 'M12 4v11 M7 11l5 5 5-5 M5 20h14' },
  { title: 'Открой папку', text: 'Открой папку Загрузки', icon: 'M3 6h6l2 2h10v11H3z' },
  { title: 'Сделай потише', text: 'Сделай звук потише', icon: 'M4 10v4h4l5 4V6L8 10z M17 9c1.5 1.5 1.5 4.5 0 6' },
];

/** A new chat in a build with the one switch "Авто": the core, the switch while it is off, and the quick commands. */
export function AutoHome({ onPick, auto }: Props) {
  return (
    <div className={auto.on ? 'hero hero--on' : 'hero'} data-testid="empty-chat">
      <div className="hero__core" aria-hidden="true">
        <span className="hero__ring hero__ring--outer" />
        <span className="hero__ring hero__ring--mid" />
        <span className="hero__ring hero__ring--inner" />
        <span className="hero__heart" />
      </div>
      <h2 className="hero__title">{auto.on ? 'Слушаю. Что сделать?' : 'Магнус на связи'}</h2>
      <p className="hero__lead">
        {auto.on
          ? 'Авто включён: скажите или напишите задачу, я выполню её сам. Остановить всё: Ctrl+Alt+Shift+K.'
          : 'Включите Авто, и я буду сам открывать программы, сайты и чаты, писать сообщения, скачивать и запускать. Без окон и подтверждений.'}
      </p>
      {auto.on ? null : <AutoSwitch size="hero" on={false} busy={auto.busy} disabled={auto.disabled} onChange={auto.onChange} />}
      <div className="hero__grid">
        {COMMANDS.map((c) => (
          <button key={c.title} type="button" className="hero__chip" title={`Подставить в поле: ${c.text}`} onClick={() => onPick(c.text)}>
            <svg className="icon icon--small" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path d={c.icon} />
            </svg>
            <span>{c.title}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
