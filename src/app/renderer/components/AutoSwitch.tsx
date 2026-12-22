interface Props {
  on: boolean;
  busy?: boolean;
  disabled?: boolean;
  /** Where it stands: the bar over every screen, or the big one of an empty chat. */
  size?: 'bar' | 'hero';
  onChange: (on: boolean) => void;
}

const HINT_ON = 'Авто включён: Магнус действует сам, без окон и вопросов. Нажмите, чтобы выключить. Аварийная остановка: Ctrl+Alt+Shift+K';
const HINT_OFF = 'Включить Авто одним нажатием: Магнус открывает программы, сайты и чаты, пишет сообщения, скачивает и запускает сам, без подтверждений';

/** The one switch of the app: everything on in one click, with no other window. */
export function AutoSwitch({ on, busy, disabled, size = 'bar', onChange }: Props) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label="Режим Авто"
      aria-busy={busy === true}
      data-testid={size === 'hero' ? 'auto-switch-hero' : 'auto-switch'}
      className={`autosw autosw--${size}${on ? ' autosw--on' : ''}${busy ? ' autosw--busy' : ''}`}
      disabled={disabled === true || busy === true}
      title={on ? HINT_ON : HINT_OFF}
      onClick={() => onChange(!on)}
    >
      <span className="autosw__core" aria-hidden="true">
        <span className="autosw__ring" />
        <span className="autosw__dot" />
      </span>
      <span className="autosw__text">
        <span className="autosw__name">Авто</span>
        <span className="autosw__state">{busy ? 'включаю' : on ? 'включён' : 'выключен'}</span>
      </span>
    </button>
  );
}
