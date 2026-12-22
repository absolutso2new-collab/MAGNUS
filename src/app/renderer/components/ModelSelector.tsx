import { useEffect, useRef, useState } from 'react';
import type { ModelSetState, ProviderRow } from '../../shared/chat.js';
import { MODEL_SET_PRESETS, modelSetLabel, setMembers, unavailableInSet, type ModelSet } from '../../shared/model-set.js';
import { Button, Checkbox, Dialog } from './ui/index.js';

interface Props {
  /** null = the stored choice is not loaded yet. */
  state: ModelSetState | null;
  /** The providers of the limits panel: they say which model has a key, a pause or a limit. */
  rows: readonly ProviderRow[];
  /** null = the mode is not loaded yet. "Приватно" always means the local model only. */
  privateMode: boolean | null;
  onSave: (scope: 'dialog' | 'default', set: ModelSet) => Promise<void>;
}

const NAME: Record<string, string> = { groq: 'Groq', gemini: 'Gemini', deepseek: 'DeepSeek', openrouter: 'OpenRouter', ollama: 'Локальная' };
const nameOf = (id: string): string => NAME[id] ?? id;

const HELP =
  'Режим решает, куда вообще можно отправлять запрос (облако или только этот компьютер). Модели решают, какие именно модели отвечают. Порядок и запасной вариант при ошибке или лимите берутся из Настроек внутри выбранного набора.';

/** Why a model cannot be ticked or counted on, or '' when it can. */
function reasonOf(row: ProviderRow | undefined): string {
  if (row === undefined) return 'нет в списке';
  const [u] = unavailableInSet({ kind: 'manual', ids: [row.id], local: false }, [row]);
  return row.kind === 'local' ? '' : (u?.reason ?? '');
}

/** The choice of models under the input: which of the allowed models may answer this dialog. */
export function ModelSelector({ state, rows, privateMode, onSave }: Props) {
  const [open, setOpen] = useState(false);
  const [manual, setManual] = useState(false);
  const [ticked, setTicked] = useState<{ ids: string[]; local: boolean }>({ ids: [], local: false });
  const root = useRef<HTMLDivElement>(null);
  const isPrivate = privateMode === true;
  const current: ModelSet = isPrivate ? { kind: 'local' } : (state?.effective ?? { kind: 'auto' });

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

  const label = isPrivate ? 'Только локальная (Приватно)' : modelSetLabel(current);
  const cloudRows = rows.filter((r) => r.kind === 'cloud');
  const localRow = rows.find((r) => r.kind === 'local');

  const pick = (kind: ModelSet['kind']) => {
    if (isPrivate) return;
    if (kind === 'manual') {
      const eff = state?.effective;
      setTicked(eff?.kind === 'manual' ? { ids: [...(eff.ids ?? [])], local: eff.local === true } : { ids: [], local: false });
      setOpen(false);
      setManual(true);
      return;
    }
    setOpen(false);
    void onSave('dialog', { kind });
  };

  return (
    <div className="mode" ref={root}>
      <button
        type="button"
        className={isPrivate ? 'chip chip--mode mode__btn mode__btn--private' : 'chip chip--mode mode__btn'}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Модели: ${label}`}
        disabled={state === null || privateMode === null}
        title="Какие модели могут отвечать в этом диалоге"
        onClick={() => setOpen((o) => !o)}
      >
        <span className="chip__text">{`Модели: ${label}`}</span>
        <svg className="icon icon--small" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M6 15l6-6 6 6" />
        </svg>
      </button>
      {open ? (
        <ul className="mode__list" role="listbox" aria-label="Модели этого диалога">
          <li className="mode__help" role="presentation" data-testid="model-help">{HELP}</li>
          {isPrivate ? (
            <li className="mode__help" role="presentation" data-testid="model-private-note">В режиме «Приватно» отвечает только локальная модель. Чтобы выбрать другие, выключите «Приватно» в режиме запроса.</li>
          ) : null}
          {MODEL_SET_PRESETS.map((p) => {
            const members = setMembers({ kind: p.kind, ids: [], local: false });
            const issues = p.kind === 'auto' || p.kind === 'manual' ? [] : unavailableInSet({ kind: p.kind }, rows);
            // a model without a key, switched off or missing is out for good; one on a pause (limit, timeout) comes back by itself
            const outForGood = (id: string) => {
              const row = rows.find((r) => r.id === id);
              return row === undefined || row.blocked !== undefined || row.enabled === false;
            };
            const usable = p.kind === 'auto' || p.kind === 'manual' ? 1 : (members.cloud ?? []).filter((id) => !outForGood(id)).length + (members.local ? 1 : 0);
            const blockedAll = usable <= 0;
            const disabled = isPrivate || blockedAll;
            const current1 = !isPrivate && p.kind === current.kind;
            return (
              <li
                key={p.kind}
                role="option"
                aria-label={p.label}
                aria-selected={current1}
                aria-disabled={disabled ? true : undefined}
                tabIndex={disabled ? undefined : 0}
                title={p.hint}
                className={disabled ? 'mode__item mode__item--later' : current1 ? 'mode__item mode__item--current' : 'mode__item'}
                onClick={() => !disabled && pick(p.kind)}
                onKeyDown={(e) => {
                  if (!disabled && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault();
                    pick(p.kind);
                  }
                }}
              >
                <span className="mode__name" data-testid="model-option-name">{p.label}</span>
                <span className="mode__hint">{p.hint}</span>
                {issues.length > 0 ? <span className="mode__hint mode__hint--grey">{issues.map((i) => `${nameOf(i.id)}: ${i.reason}`).join('; ')}</span> : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      <Dialog
        open={manual}
        title="Какие модели могут отвечать"
        onClose={() => setManual(false)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setManual(false)}>Отмена</Button>
            <Button
              variant="primary"
              disabled={ticked.ids.length === 0 && !ticked.local}
              onClick={() => {
                setManual(false);
                void onSave('dialog', { kind: 'manual', ids: ticked.ids, local: ticked.local });
              }}
            >
              Применить
            </Button>
          </>
        }
      >
        <p className="ds-dialog__text">Отметьте модели, которые можно использовать. Порядок и запасной вариант берутся из Настроек.</p>
        {cloudRows.map((r) => {
          const reason = reasonOf(r);
          const hard = r.blocked !== undefined || r.enabled === false;
          return (
            <Checkbox
              key={r.id}
              label={nameOf(r.id)}
              hint={reason !== '' ? reason : r.model}
              checked={ticked.ids.includes(r.id)}
              disabled={hard}
              onChange={(e) => setTicked((t) => ({ ...t, ids: e.target.checked ? [...t.ids, r.id] : t.ids.filter((x) => x !== r.id) }))}
            />
          );
        })}
        {localRow ? (
          <Checkbox label={nameOf('ollama')} hint={localRow.model} checked={ticked.local} onChange={(e) => setTicked((t) => ({ ...t, local: e.target.checked }))} />
        ) : null}
      </Dialog>
    </div>
  );
}
