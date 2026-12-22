interface Props {
  name: string;
  note?: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  testid?: string;
  disabled?: boolean;
  /** A line in warning colour under the note. */
  warn?: string | null;
}

/** One setting with a real switch: the name, one line of explanation, the switch on the right. The state is also written (not only colour). */
export function SwitchRow({ name, note, checked, onChange, testid, disabled, warn }: Props) {
  return (
    <div className="settings__item">
      <span className="settings__itemtext">
        <span className="settings__name">{name}</span>
        {note ? <span className="settings__note">{note}</span> : null}
        {warn ? <span className="settings__note settings__note--warn">{warn}</span> : null}
      </span>
      <span className="switchrow__state">{checked ? 'включено' : 'выключено'}</span>
      <button type="button" role="switch" aria-checked={checked} aria-label={name} data-testid={testid} disabled={disabled} className={checked ? 'switch switch--on' : 'switch'} onClick={() => onChange(!checked)}>
        <span className="switch__knob" aria-hidden="true" />
      </button>
    </div>
  );
}
