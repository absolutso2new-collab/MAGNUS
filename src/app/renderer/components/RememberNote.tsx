import { useContext, useState } from 'react';
import { MEMORY_MAX_TEXT } from '../../shared/memory.js';
import { BridgeContext } from '../bridge-context.js';
import { errorText } from '../texts.js';

/**
 * "Запомнить" under a message of the owner. It opens a small box with the text that WILL be stored (the owner may edit it),
 * and nothing is stored until "Сохранить в память". Main checks again that the message is the owner's and not private.
 */
export function RememberNote({ messageId, text }: { messageId: number; text: string }) {
  const bridge = useContext(BridgeContext);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [cloudOk, setCloudOk] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  if (!bridge) return null;

  if (saved) return <span className="msg__remembered" role="status">Сохранено в память</span>;
  if (!open) {
    return (
      <button
        type="button"
        className="iconbtn"
        title="Сохранить это сообщение как заметку в памяти. Вы увидите текст и подтвердите сохранение"
        onClick={() => {
          setDraft(text.slice(0, MEMORY_MAX_TEXT));
          setCloudOk(false);
          setError(null);
          setOpen(true);
        }}
      >
        <svg className="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M6 4h12v17l-6-4-6 4z" />
        </svg>
        <span className="iconbtn__text">Запомнить</span>
      </button>
    );
  }

  const save = async () => {
    setError(null);
    const r = await bridge.rememberMessage({ messageId, text: draft, cloudOk });
    if (!r.ok) {
      setError(errorText(r.error));
      return;
    }
    setSaved(true);
  };

  return (
    <div className="msg__rememberbox" data-testid="remember-box">
      <p className="msg__rememberhint">В память попадёт ровно этот текст. Его можно исправить.{text.length > MEMORY_MAX_TEXT ? ` Сообщение длиннее ${MEMORY_MAX_TEXT} символов: взято начало, проверьте.` : ''}</p>
      <textarea className="composer__input memory__edit" aria-label="Текст заметки из сообщения" value={draft} maxLength={MEMORY_MAX_TEXT} rows={3} onChange={(e) => setDraft(e.target.value)} />
      <div className="memory__row">
        <span className="memory__count">{draft.length} из {MEMORY_MAX_TEXT}</span>
        <button
          type="button"
          role="switch"
          aria-checked={cloudOk}
          aria-label="Видна облаку: заметка из сообщения"
          className={cloudOk ? 'check check--on' : 'check'}
          title="Если включено, облачные модели смогут видеть эту заметку. По умолчанию выключено"
          onClick={() => setCloudOk((v) => !v)}
        >
          <span className="check__box" aria-hidden="true">{cloudOk ? '✓' : ''}</span>
          Видна облаку
        </button>
        <button type="button" className="btn btn--primary" disabled={draft.trim() === ''} title="Сохранить эту заметку в память" onClick={() => void save()}>
          Сохранить в память
        </button>
        <button type="button" className="btn" title="Не сохранять" onClick={() => setOpen(false)}>
          Отмена
        </button>
      </div>
      {error ? <p className="perms__note perms__note--error" role="alert">{error}</p> : null}
    </div>
  );
}
