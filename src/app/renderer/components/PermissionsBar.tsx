import type { PermissionKey, PermissionsState } from '../../../security/permission-settings.js';
import { PERMISSION_LABEL } from '../texts.js';

interface Props {
  /** null = not loaded yet */
  state: PermissionsState | null;
  error: string | null;
  onSet: (key: PermissionKey, value: boolean) => void;
}

const ORDER: PermissionKey[] = ['read', 'write', 'cloud'];

/**
 * Чтение / Запись / Облако as three compact chips. The state is in the dot and the colour (on: filled, off: hollow and quiet),
 * the explanation is in the tooltip; a locked one has a lock and says why in its tooltip.
 */
export function PermissionsBar({ state, error, onSet }: Props) {
  return (
    <div className="perms">
      <div className="perms__row" role="group" aria-label="Права агента">
        {ORDER.map((key) => {
          const p = state?.[key];
          const on = p?.value === true;
          const disabled = !p || p.locked;
          const hint = p?.locked ? p.reason : PERMISSION_LABEL[key].hint;
          return (
            <button
              key={key}
              type="button"
              role="switch"
              aria-checked={on}
              aria-label={PERMISSION_LABEL[key].name}
              disabled={disabled}
              className={`chip ${on ? 'chip--on' : 'chip--off'}${p?.locked ? ' chip--locked' : ''}`}
              title={p?.locked ? hint : `${PERMISSION_LABEL[key].name}: ${on ? 'включено' : 'выключено'}. ${hint}`}
              onClick={() => p && !p.locked && onSet(key, !on)}
            >
              {p?.locked ? (
                <svg className="icon icon--small" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                  <path d="M7 11V8a5 5 0 0 1 10 0v3 M5 11h14v10H5z" />
                </svg>
              ) : (
                <span className="chip__dot" aria-hidden="true" />
              )}
              <span className="chip__text">{PERMISSION_LABEL[key].name}</span>
              <span className="chip__state">{on ? 'вкл' : 'выкл'}</span>
            </button>
          );
        })}
      </div>
      {ORDER.filter((k) => state?.[k].locked).map((k) => (
        <p key={k} className="perms__note sr-only">{state?.[k].reason}</p>
      ))}
      {error ? <p className="perms__note perms__note--error" role="alert">{error}</p> : null}
    </div>
  );
}
