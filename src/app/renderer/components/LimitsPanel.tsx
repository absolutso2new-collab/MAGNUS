import { useEffect, useRef, useState } from 'react';
import { isTimeLimit, LIMIT_FLOORS, LIMIT_KEYS, LIMIT_NAME, type LimitKey, type Limits } from '../../../security/limits.js';
import type { LimitsPanel as Panel, ProviderOrderInput, ProviderRow } from '../../shared/chat.js';
import { HOW_IT_WORKS, LIMIT_GROUPS, LIMIT_UI, limitWarning, MODEL_KINDS, shownValue } from '../../shared/limit-texts.js';
import { reasonText } from '../texts.js';
import { Actions, Button, ErrorState, IconButton, Input, Notice, Skeleton, StatusDot } from './ui/index.js';

interface Props {
  panel: Panel | null;
  error: string | null;
  onSave: (limits: Limits) => Promise<boolean>;
  orderError?: string | null;
  onSaveOrder?: (input: ProviderOrderInput) => Promise<boolean>;
  /** Which half to show: the numbers of a run ("limits") or the order of the models ("order"). Both by default. */
  part?: 'all' | 'limits' | 'order';
}

/** The screen's draft of the cloud order: ids in order, and the ones switched off. Ollama is not part of it: it is always last. */
interface OrderDraft {
  ids: string[];
  off: string[];
}

const isCloudUsable = (p: ProviderRow) => p.kind === 'cloud' && p.blocked === undefined;
const draftOf = (panel: Panel): OrderDraft => {
  const rows = panel.providers.filter(isCloudUsable);
  return { ids: rows.map((p) => p.id), off: rows.filter((p) => p.enabled === false).map((p) => p.id) };
};
const sameDraft = (a: OrderDraft, b: OrderDraft) => a.ids.join() === b.ids.join() && [...a.off].sort().join() === [...b.off].sort().join();

/** Times are shown in seconds, everything else as it is. */
const toShown = (key: LimitKey, v: number): number => (isTimeLimit(key) ? v / 1000 : v);
const fromShown = (key: LimitKey, v: number): number => (isTimeLimit(key) ? v * 1000 : v);
const unit = (key: LimitKey) => (isTimeLimit(key) ? ' (в секундах)' : '');

const FIRST_AND_STEP: ReadonlyArray<readonly [LimitKey, LimitKey]> = [
  ['cloudFirstChunkMs', 'cloudStepMs'],
  ['localFirstChunkMs', 'localStepMs'],
];

/** Same rules as main (which checks again): whole numbers, from the floor up to the ceiling. Every message says how to fix it. */
function problems(form: Record<LimitKey, string>, ceiling: Limits): Partial<Record<LimitKey, string>> {
  const out: Partial<Record<LimitKey, string>> = {};
  for (const key of LIMIT_KEYS) {
    const text = form[key].trim();
    const n = Number(text);
    const min = toShown(key, LIMIT_FLOORS[key]);
    const max = toShown(key, ceiling[key]);
    if (text === '' || !Number.isInteger(n)) out[key] = `${LIMIT_NAME[key]}: нужно целое число. Впишите его без дробной части, от ${min} до ${max}.`;
    else if (n > max) out[key] = `${LIMIT_NAME[key]}: не больше ${max}. Впишите значение в этих пределах или нажмите «Вернуть».`;
    else if (n < min) out[key] = `${LIMIT_NAME[key]}: не меньше ${min}. Впишите значение в этих пределах или нажмите «Вернуть».`;
  }
  for (const [first, step] of FIRST_AND_STEP) {
    if (!out[first] && !out[step] && Number(form[first]) > Number(form[step])) out[first] = `${LIMIT_NAME[first]}: не дольше, чем ${LIMIT_NAME[step].toLowerCase()}. Уменьшите это значение или увеличьте второе.`;
  }
  return out;
}

const formOf = (l: Limits): Record<LimitKey, string> => Object.fromEntries(LIMIT_KEYS.map((k) => [k, String(toShown(k, l[k]))])) as Record<LimitKey, string>;

function providerText(p: ProviderRow): string {
  const base = [p.id, p.model, p.kind === 'local' ? 'локальная' : 'облако'].filter(Boolean).join(' · ');
  if (p.blocked) return `${base} · недоступна: ${p.blocked}`;
  if (p.available) return base;
  const secs = Math.max(1, Math.ceil((p.retryInMs ?? 0) / 1000));
  return `${base} · пауза: ${p.cooldownKind ? reasonText(p.cooldownKind) : 'ошибка'}, ещё ${secs} с`;
}

export function LimitsPanel({ panel, error, onSave, orderError = null, onSaveOrder, part = 'all' }: Props) {
  const [form, setForm] = useState<Record<LimitKey, string> | null>(null);
  const [draft, setDraft] = useState<OrderDraft | null>(null);
  const [shown, setShown] = useState<Partial<Record<LimitKey, string>>>({});
  const [note, setNote] = useState<string | null>(null);
  const [orderNote, setOrderNote] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const programmaticFocus = useRef(false);
  const currentKey = panel ? JSON.stringify(panel.current) : null;
  const orderKey = panel ? JSON.stringify(panel.providers.map((p) => [p.id, p.enabled, p.blocked])) : null;

  useEffect(() => {
    if (panel) {
      setForm(formOf(panel.current));
      setShown({});
    }
  }, [currentKey]);
  useEffect(() => {
    if (panel) setDraft(draftOf(panel));
  }, [orderKey]);

  if (!panel || !form || !draft) {
    return error ? (
      <ErrorState title="Не удалось загрузить лимиты" reason={error} fix="Закройте этот экран и откройте его снова. Если не помогло, перезапустите Магнус." />
    ) : (
      <Skeleton lines={5} label="Загружаются лимиты" />
    );
  }

  const byId = new Map(panel.providers.map((p) => [p.id, p]));
  const orderDirty = !sameDraft(draft, draftOf(panel));
  const move = (id: string, by: -1 | 1) => {
    const i = draft.ids.indexOf(id);
    const j = i + by;
    if (i < 0 || j < 0 || j >= draft.ids.length) return;
    const ids = [...draft.ids];
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    setDraft({ ...draft, ids });
    setOrderNote(null);
  };
  const toggle = (id: string) => {
    setDraft({ ...draft, off: draft.off.includes(id) ? draft.off.filter((x) => x !== id) : [...draft.off, id] });
    setOrderNote(null);
  };
  const applyOrder = () => {
    if (!onSaveOrder) return;
    if (!orderDirty) {
      setOrderNote('Порядок не менялся. Переставьте модели стрелками или отключите ненужную, затем примените.');
      return;
    }
    setOrderNote(null);
    void onSaveOrder({ order: [...draft.ids, 'ollama'], disabled: draft.off });
  };
  const rows: ProviderRow[] = [
    ...draft.ids.map((id) => ({ ...byId.get(id)!, enabled: !draft.off.includes(id) })),
    ...panel.providers.filter((p) => p.kind === 'cloud' && p.blocked !== undefined),
    ...panel.providers.filter((p) => p.kind === 'local'),
  ];

  const recommendedForm = formOf(Object.fromEntries(LIMIT_KEYS.map((k) => [k, Math.min(LIMIT_UI[k].recommended, panel.ceiling[k])])) as Limits);
  const bad = problems(form, panel.ceiling);
  const dirty = LIMIT_KEYS.some((k) => form[k] !== String(toShown(k, panel.current[k])));

  const edit = (key: LimitKey, value: string) => {
    setForm({ ...form, [key]: value });
    setNote(null);
    if (shown[key] !== undefined) setShown({ ...shown, [key]: undefined });
  };
  const blur = (key: LimitKey) => setShown({ ...shown, [key]: bad[key] });
  const save = () => {
    const first = LIMIT_KEYS.find((k) => bad[k] !== undefined);
    if (first) {
      setShown(bad);
      setNote(null);
      programmaticFocus.current = true;
      document.querySelector<HTMLInputElement>(`[data-testid="limit-${first}"] input`)?.focus();
      programmaticFocus.current = false;
      return;
    }
    if (!dirty) {
      setNote('Значения не менялись. Измените число выше, затем сохраните.');
      return;
    }
    setNote(null);
    const limits = Object.fromEntries(LIMIT_KEYS.map((k) => [k, fromShown(k, Number(form[k]))])) as Limits;
    setSaving(true);
    void onSave(limits).then(() => setSaving(false));
  };

  return (
    <div className="limits ds-stack">
      {part !== 'order' ? (
        <>
          <div className="limits__how" data-testid="limits-how">
            <h4 className="ds-subtitle">Как это работает</h4>
            <ul className="limits__howlist">
              {HOW_IT_WORKS.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
          {LIMIT_GROUPS.map((g) => (
            <section key={g.id} className="limits__group ds-stack" data-testid={`limits-group-${g.id}`}>
              <h4 className="ds-subtitle">{g.title}</h4>
              {g.id === 'cloud' || g.id === 'local' ? (
                <ul className="limits__points">
                  {MODEL_KINDS[g.id].points.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              ) : null}
              <p className="limits__lead">{g.lead}</p>
              <div className="limits__grid">
                {g.keys.map((key) => {
                  const t = LIMIT_UI[key];
                  const recommended = Math.min(t.recommended, panel.ceiling[key]);
                  const typed = Number(form[key]);
                  const warning = form[key].trim() !== '' && Number.isInteger(typed) ? limitWarning(key, fromShown(key, typed)) : null;
                  const differs = form[key] !== String(toShown(key, recommended));
                  return (
                    <div key={key} className="ds-limit" data-testid={`limit-${key}`}>
                      <Input
                        label={`${t.title}${unit(key)}`}
                        hint={`${t.what} ${t.example}`}
                        type="number"
                        inputMode="numeric"
                        step={1}
                        min={toShown(key, LIMIT_FLOORS[key])}
                        max={toShown(key, panel.ceiling[key])}
                        value={form[key]}
                        title={t.tooltip}
                        error={shown[key]}
                        onFocus={() => {
                          if (!programmaticFocus.current) setShown({ ...shown, [key]: undefined });
                        }}
                        onBlur={() => blur(key)}
                        onChange={(e) => edit(key, e.target.value)}
                      />
                      <div className="ds-limit__meta">
                        <small className="limits__range">рекомендуемое: {shownValue(key, recommended)} · максимум: {shownValue(key, panel.ceiling[key])}</small>
                        {differs ? (
                          <Button size="sm" variant="ghost" aria-label={`Вернуть рекомендуемое: ${shownValue(key, recommended)}`} onClick={() => edit(key, String(toShown(key, recommended)))}>
                            Вернуть
                          </Button>
                        ) : null}
                      </div>
                      {warning ? <Notice tone="warn" testId={`limit-warning-${key}`}>⚠ {warning}</Notice> : null}
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
          {error ? <Notice tone="danger">{error}</Notice> : null}
          {note ? <Notice live>{note}</Notice> : null}
          <Actions>
            <Button variant="primary" loading={saving} loadingLabel="Сохраняю…" onClick={save}>Сохранить</Button>
            <Button title="Вернуть все значения к рекомендуемым (без сохранения, пока вы не нажмёте «Сохранить»)" onClick={() => { setForm(recommendedForm); setShown({}); setNote(null); }}>
              Сбросить к рекомендуемому
            </Button>
            <span className="limits__hint">Лимиты можно только уменьшать. Применяются со следующего запуска.</span>
          </Actions>
        </>
      ) : null}
      {part !== 'limits' ? (
        <>
          {part === 'all' ? <h3 className="ds-subtitle">Порядок моделей</h3> : null}
          <ul className="ds-list" aria-label="Модели">
            {rows.map((p) => {
              const cloudUsable = isCloudUsable(p);
              const pos = draft.ids.indexOf(p.id);
              const tone = p.blocked ? 'warn' : p.available ? 'ok' : 'warn';
              return (
                <li key={p.id} className={['ds-item', 'ds-order', p.blocked ? 'ds-item--muted limits__blocked' : '', !p.blocked && !p.available ? 'ds-item--muted limits__paused' : ''].filter(Boolean).join(' ')}>
                  {cloudUsable ? (
                    <input type="checkbox" className="ds-check__box" aria-label={`Включить ${p.id}`} checked={p.enabled !== false} onChange={() => toggle(p.id)} />
                  ) : (
                    <StatusDot tone={tone} />
                  )}
                  <span className="ds-item__text">
                    <span className="ds-item__title">{providerText(p)}</span>
                    {p.warning ? <span className="ds-item__meta limits__warning">⚠ {p.warning}</span> : null}
                  </span>
                  {cloudUsable ? (
                    <span className="ds-item__actions">
                      <IconButton icon="arrowUp" label={`${p.id}: выше`} disabled={pos <= 0} onClick={() => move(p.id, -1)} />
                      <IconButton icon="arrowDown" label={`${p.id}: ниже`} disabled={pos >= draft.ids.length - 1} onClick={() => move(p.id, 1)} />
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {orderError ? <Notice tone="danger">{orderError}</Notice> : null}
          {orderNote ? <Notice live>{orderNote}</Notice> : null}
          <Actions>
            <Button variant="primary" disabled={!onSaveOrder} onClick={applyOrder}>Применить порядок</Button>
            <span className="limits__hint">
              Применяется со следующего запроса; уже идущий запрос не меняется. Ollama всегда последняя и не отключается. «Приватно» и выключенное «Облако» всегда дают только Ollama.
            </span>
          </Actions>
        </>
      ) : null}
    </div>
  );
}
