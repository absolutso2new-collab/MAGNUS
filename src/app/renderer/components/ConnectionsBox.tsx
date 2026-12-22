import { useState } from 'react';
import type { MagnusBridge } from '../../shared/chat.js';
import { checkConnectionValue, MAX_SECRET_CHARS, type ConnectionId, type ConnectionRow, type ProbeResult } from '../../shared/connections.js';
import { KEY_EMPTY, withFix } from '../field-copy.js';
import { useConnections } from '../useConnections.js';
import { Actions, Badge, Button, ConfirmDialog, ErrorState, Input, Notice, Skeleton, useFieldCheck } from './ui/index.js';

const SOURCE_TEXT = { env: 'окружение', keyring: 'связка ключей', none: '' } as const;
const VERDICT_TEXT = { ok: '● работает', slow: '◐ медленно', fail: '○ не работает' } as const;
const VERDICT_TONE = { ok: 'ok', slow: 'warn', fail: 'danger' } as const;
const APPLY_TEXT = {
  none: null,
  after_request: 'Изменение применится после текущего запроса: идущий запрос работает со старым значением.',
  after_continue: 'Изменение применится после «Продолжить»: приложение остановлено, агент сам не запускается.',
} as const;

const seconds = (ms: number) => `${(ms / 1000).toFixed(1).replace('.', ',')} с`;

function ProbeLine({ result }: { result: ProbeResult | 'running' | undefined }) {
  if (result === undefined) return null;
  if (result === 'running') return <Notice live>Проверяю…</Notice>;
  const route = result.target === 'gemini' ? (result.viaProxy ? 'через прокси' : 'без прокси') : 'напрямую';
  return (
    <Notice tone={VERDICT_TONE[result.verdict]} live>
      {VERDICT_TEXT[result.verdict]}
      {result.ms !== undefined ? ` · ${seconds(result.ms)}` : ''} · {result.reason} · {route}
    </Notice>
  );
}

function Row({ row, onSave, onRemove }: { row: ConnectionRow; onSave: (id: ConnectionId, value: string) => void; onRemove: (id: ConnectionId) => void }) {
  const [value, setValue] = useState('');
  const [confirm, setConfirm] = useState(false);
  const field = useFieldCheck((v) => {
    if (v === '') return undefined;
    const message = checkConnectionValue(row.id, v);
    return message === undefined ? undefined : withFix(message);
  }, KEY_EMPTY);
  const status = row.set ? `задан · ${SOURCE_TEXT[row.source]}${row.mask ? ` · ${row.mask}` : ''}` : 'не задан';
  const isProxy = row.id === 'gemini_proxy';

  const submit = () => {
    if (!row.canReplace) return;
    if (!field.check(value)) return;
    const typed = value;
    setValue('');
    field.clear();
    onSave(row.id, typed);
  };

  return (
    <li className="conn__row ds-conn">
      <div className="ds-conn__head">
        <strong className="ds-conn__title">{row.label}</strong>
        <Badge tone={row.set ? 'ok' : 'warn'}>{status}</Badge>
      </div>
      <Input
        label="Новое значение"
        aria-label={`${row.label}: новое значение`}
        type="password"
        autoComplete="off"
        spellCheck={false}
        maxLength={MAX_SECRET_CHARS}
        placeholder={isProxy ? 'протокол://логин:пароль@хост:порт' : undefined}
        hint={isProxy ? 'Формат: протокол://хост:порт или протокол://логин:пароль@хост:порт' : undefined}
        disabled={!row.canReplace}
        value={value}
        error={field.error}
        onFocus={field.onFocus}
        onBlur={field.onBlur}
        onChange={(e) => {
          setValue(e.target.value);
          field.onInput(e);
        }}
        onKeyDown={(e) => e.key === 'Enter' && submit()}
      />
      <Actions>
        <Button variant="primary" disabled={!row.canReplace} onClick={submit}>{row.set ? 'Заменить значение' : 'Сохранить значение'}</Button>
        <Button variant="danger" disabled={!row.canRemove} title="Удаляет только из связки ключей" onClick={() => setConfirm(true)}>Удалить</Button>
      </Actions>
      {row.note ? <Notice>{row.note}</Notice> : null}
      <ConfirmDialog
        open={confirm}
        title={`Удалить: ${row.label.toLowerCase()}?`}
        description="Значение будет стёрто из связки ключей Windows. Чтобы пользоваться этим провайдером снова, вставьте его заново."
        confirmLabel={`Точно удалить: ${row.label.toLowerCase()}`}
        onCancel={() => setConfirm(false)}
        onConfirm={() => {
          setConfirm(false);
          onRemove(row.id);
        }}
      />
    </li>
  );
}

/** "Подключения": API keys and the proxy. A value goes to main and never comes back. */
export function ConnectionsBox({ bridge }: { bridge: MagnusBridge }) {
  const c = useConnections(bridge);
  if (!c.panel) {
    return c.error ? (
      <ErrorState title="Не удалось загрузить подключения" reason={c.error} fix="Закройте это окно и откройте «Модели и ключи» снова. Если не помогло, перезапустите Магнус." />
    ) : (
      <Skeleton lines={4} label="Загружаются подключения" />
    );
  }
  const apply = APPLY_TEXT[c.panel.apply];
  return (
    <div className="conn ds-stack">
      <Notice>
        Значения хранятся в связке ключей Windows (сервис magnus) и назад в это окно не возвращаются: видно только «задан / не задан». Переменная окружения главнее связки ключей. Агент берёт новое значение со следующего запроса, перезапускать приложение не нужно.
      </Notice>
      <ul className="ds-list" aria-label="Подключения">
        {c.panel.rows.map((row) => (
          <Row key={row.id} row={row} onSave={(id, v) => void c.save(id, v)} onRemove={(id) => void c.remove(id)} />
        ))}
      </ul>
      {apply ? <Notice live>{apply}</Notice> : null}
      {c.error ? <Notice tone="danger">{c.error}</Notice> : null}
      <div className="ds-stack">
        <h4 className="ds-subtitle">Проверка связи</h4>
        <Notice>Запрос уйдёт наружу по кнопке: Gemini через прокси (если он задан), Groq напрямую. Это один короткий тестовый запрос с вашим ключом. При открытии окна ничего не отправляется.</Notice>
        <Actions>
          <Button loading={c.probes.gemini === 'running'} loadingLabel="Проверяю Gemini…" onClick={() => void c.probe('gemini')}>Проверить Gemini</Button>
          <Button loading={c.probes.groq === 'running'} loadingLabel="Проверяю Groq…" onClick={() => void c.probe('groq')}>Проверить Groq</Button>
        </Actions>
        <ProbeLine result={c.probes.gemini} />
        <ProbeLine result={c.probes.groq} />
        {c.probeError ? <Notice tone="danger">{c.probeError}</Notice> : null}
      </div>
    </div>
  );
}
