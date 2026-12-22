import { useEffect, useRef, useState } from 'react';

interface Mode {
  id: 'auto' | 'private' | 'max' | 'automat';
  label: string;
  hint: string;
  /** Not working yet: grey, says "позже", cannot be picked and calls nothing. */
  later?: string;
}

const MODES: readonly Mode[] = [
  { id: 'auto', label: 'Обычный', hint: 'Каждое действие на компьютере спрашивает вас. Модели по порядку из Настроек, при сбое резерв; локальная Ollama последняя' },
  { id: 'private', label: 'Приватно', hint: 'Только локальная модель: запрос и ответ не уходят в облако' },
  { id: 'max', label: 'Максимум (несколько моделей)', hint: 'расходует в 2–3 раза больше токенов', later: 'позже' },
  { id: 'automat', label: 'Автомат', hint: 'Действует от вашего имени без вопросов; нужен уровень доступа 3. Уровень говорит, куда можно, режим говорит, спрашивать ли' },
];

interface Props {
  /** null = the stored setting is not loaded yet. One state for the whole app (the same as the old "Приватно" switch). */
  privateMode: boolean | null;
  onPrivateChange: (value: boolean) => void;
  /** A session of "Автомат" is on. */
  automatOn?: boolean;
  /** The owner picked "Автомат" (main opens the one window of consent) or left it. */
  onAutomat?: (on: boolean) => void;
  /** A build with the one switch "Авто": the list keeps only where the request may go (the cloud or this computer). */
  simple?: boolean;
}

const SIMPLE_MODES: readonly Mode[] = [
  { id: 'auto', label: 'Облако и локально', hint: 'Модели по порядку из Настроек: сначала облачные, при сбое локальная' },
  { id: 'private', label: 'Приватно', hint: 'Только локальная модель: запрос и ответ не уходят в облако' },
];

/** The mode of the request: "Обычный", "Приватно", "Автомат"; the grey one cannot be picked. "Приватно" is whether the cloud may be used, "Автомат" whether to ask. */
export function ModeSelector({ privateMode, onPrivateChange, automatOn, onAutomat, simple }: Props) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const list = simple === true ? SIMPLE_MODES : MODES;
  const current = simple === true ? (privateMode === true ? SIMPLE_MODES[1]! : SIMPLE_MODES[0]!) : automatOn === true ? MODES[3]! : privateMode === true ? MODES[1]! : MODES[0]!;

  useEffect(() => {
    if (!open) return undefined;
    const away = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  const pick = (m: Mode) => {
    if (m.later) return; // grey: nothing happens, nothing is called
    setOpen(false);
    if (m.id === 'automat') {
      onAutomat?.(true);
      return;
    }
    if (simple !== true && automatOn === true && m.id === 'auto') onAutomat?.(false);
    onPrivateChange(m.id === 'private');
  };

  return (
    <div className="mode" ref={root}>
      <button
        type="button"
        className={privateMode === true ? 'chip chip--mode mode__btn mode__btn--private' : 'chip chip--mode mode__btn'}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Режим: ${current.label}`}
        disabled={privateMode === null}
        title="Режим запроса: куда он может уйти. Приватный запрос обрабатывает только локальная модель"
        onClick={() => setOpen((o) => !o)}
      >
        {privateMode === true ? (
          <svg className="icon icon--small" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <path d="M7 11V8a5 5 0 0 1 10 0v3 M5 11h14v10H5z" />
          </svg>
        ) : null}
        <span className="chip__text">{current.label}</span>
        <svg className="icon icon--small" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M6 15l6-6 6 6" />
        </svg>
      </button>
      {open ? (
        <ul className="mode__list" role="listbox" aria-label="Режим запроса">
          {list.map((m) => (
            <li
              key={m.id}
              role="option"
              aria-selected={m.id === current.id}
              aria-disabled={m.later ? true : undefined}
              tabIndex={m.later ? undefined : 0}
              title={m.later ? `${m.label}: ${m.hint}` : m.hint}
              className={m.later ? 'mode__item mode__item--later' : m.id === current.id ? 'mode__item mode__item--current' : 'mode__item'}
              onClick={() => pick(m)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  pick(m);
                }
              }}
            >
              <span className="mode__name">{m.label}</span>
              {m.later ? <span className="mode__later">{m.later}</span> : null}
              <span className="mode__hint">{m.hint}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
