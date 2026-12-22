import { useState } from 'react';
import type { MagnusBridge } from '../../shared/chat.js';
import { MEMORY_MAX_TEXT, type MemoryEntry, type MemoryProposal } from '../../shared/memory.js';
import { useMemory } from '../useMemory.js';
import { PlaybooksBlock } from './PlaybooksBlock.js';
import { Actions, Badge, Button, ConfirmDialog, EmptyState, ErrorState, Notice, Page, Section, Skeleton, Switch, Textarea, useFieldCheck } from './ui/index.js';

const SOURCE_LABEL: Record<MemoryEntry['source'], string> = { manual: 'вручную', message: 'из сообщения', web: 'из интернета, не проверено' };
const when = (ts: number): string => new Date(ts).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' });

const EMPTY_NOTE = 'Впишите текст заметки. Ключи, токены и пароли сохранить нельзя.';
const noteProblem = (value: string): string | undefined => (value.trim() === '' ? EMPTY_NOTE : undefined);

function Entry({ entry, onUpdate, onRemove }: { entry: MemoryEntry; onUpdate: ReturnType<typeof useMemory>['update']; onRemove: (id: number) => Promise<boolean> }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(entry.text);
  const [confirming, setConfirming] = useState(false);
  const field = useFieldCheck(noteProblem);

  const save = () => {
    if (!field.check(draft)) return;
    void onUpdate({ id: entry.id, text: draft }).then((ok) => ok && setEditing(false));
  };

  return (
    <li className="memory__entry ds-card ds-stack" data-testid={`memory-entry-${entry.id}`}>
      {editing ? (
        <>
          <Textarea
            label="Текст заметки"
            hint={`${draft.length} из ${MEMORY_MAX_TEXT} знаков. Правка пройдёт ту же проверку, что и новая заметка.`}
            value={draft}
            maxLength={MEMORY_MAX_TEXT}
            rows={3}
            error={field.error}
            onFocus={field.onFocus}
            onBlur={field.onBlur}
            onChange={(e) => {
              setDraft(e.target.value);
              field.onInput(e);
            }}
          />
          <Actions>
            <Button variant="primary" onClick={save}>Сохранить заметку</Button>
            <Button onClick={() => { setEditing(false); setDraft(entry.text); field.clear(); }}>Отмена</Button>
          </Actions>
        </>
      ) : (
        <>
          <p className="memory__text">{entry.text}</p>
          <span className="memory__meta">
            {SOURCE_LABEL[entry.source]} · {when(entry.updated)}
          </span>
          <Switch
            label={`Видна облаку: заметка ${entry.id}`}
            hint="Если включено, облачные модели смогут видеть эту заметку в неприватных запросах. Выключено: заметка видна только локальной модели."
            checked={entry.cloudOk}
            labelOn="Видна"
            labelOff="Скрыта"
            onChange={() => void onUpdate({ id: entry.id, cloudOk: !entry.cloudOk })}
          />
          <Actions>
            <Button onClick={() => { setDraft(entry.text); setEditing(true); }}>Изменить заметку</Button>
            <Button variant="danger" onClick={() => setConfirming(true)}>Удалить заметку</Button>
          </Actions>
          <ConfirmDialog
            open={confirming}
            title="Удалить заметку?"
            description={`«${entry.text.length > 120 ? `${entry.text.slice(0, 120)}…` : entry.text}» будет удалена насовсем, вернуть её нельзя.`}
            confirmLabel="Удалить заметку"
            onCancel={() => setConfirming(false)}
            onConfirm={() => {
              setConfirming(false);
              void onRemove(entry.id);
            }}
          />
        </>
      )}
    </li>
  );
}

/** One note the agent suggested from the internet. Nothing of it is memory until the owner approves it (maybe after editing). */
function Proposal({ proposal, onDecide }: { proposal: MemoryProposal; onDecide: ReturnType<typeof useMemory>['decide'] }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(proposal.text);
  const [cloudOk, setCloudOk] = useState(false);
  const field = useFieldCheck(noteProblem);

  const approve = () => {
    if (!field.check(draft)) return;
    void onDecide({ id: proposal.id, action: 'approve', text: draft, cloudOk });
  };

  return (
    <li className="memory__entry ds-card ds-stack" data-testid={`proposal-${proposal.id}`}>
      <span className="ds-subtitle">
        {proposal.title} <Badge tone="warn">из интернета, не проверено</Badge>
      </span>
      {editing ? (
        <Textarea
          label="Текст заметки"
          hint={`${draft.length} из ${MEMORY_MAX_TEXT} знаков.`}
          value={draft}
          maxLength={MEMORY_MAX_TEXT}
          rows={3}
          error={field.error}
          onFocus={field.onFocus}
          onBlur={field.onBlur}
          onChange={(e) => {
            setDraft(e.target.value);
            field.onInput(e);
          }}
        />
      ) : (
        <p className="memory__text">{draft}</p>
      )}
      <span className="proposal__src">
        Источник: {proposal.host} · {when(proposal.created)}
      </span>
      <Switch
        label={`Видна облаку: предложенная заметка ${proposal.id}`}
        hint="Выключено: после одобрения заметку увидит только локальная модель."
        checked={cloudOk}
        labelOn="Видна"
        labelOff="Скрыта"
        onChange={setCloudOk}
      />
      <Actions>
        <Button variant="primary" onClick={approve}>Запомнить</Button>
        {editing ? null : <Button onClick={() => setEditing(true)}>Изменить текст</Button>}
        <Button variant="danger" onClick={() => void onDecide({ id: proposal.id, action: 'reject' })}>Отклонить</Button>
      </Actions>
    </li>
  );
}

/** "Память": the notes the owner wrote down. Nothing is stored without a click here; the agent cannot write. */
export function MemoryScreen({ bridge }: { bridge: MagnusBridge }) {
  const mem = useMemory(bridge);
  const [text, setText] = useState('');
  const [cloudOk, setCloudOk] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [saving, setSaving] = useState(false);
  const field = useFieldCheck(noteProblem);
  const panel = mem.panel;

  const save = async () => {
    if (panel === null || !field.check(text)) return;
    setSaving(true);
    const ok = await mem.add({ text, cloudOk });
    setSaving(false);
    if (ok) {
      setText('');
      setCloudOk(false);
    }
  };

  return (
    <Page title="Память" testId="memory-screen">
      <Section
        title="Как это работает"
        description="Здесь заметки, которые вы записали сами или одобрили. Агент сюда ничего не пишет сам: заметки из интернета он только предлагает, а запоминаются они после вашего «Запомнить». Приватные запросы (локальная модель) видят все заметки, облачные только те, у которых включено «Видна облаку». Ключи, токены и пароли сохранить нельзя."
      >
        <Notice testId="memory-counter">{panel ? `Записей: ${panel.count} из ${panel.maxEntries}, символов: ${panel.chars}` : 'Загрузка…'}</Notice>
      </Section>

      {panel && panel.proposals !== undefined ? (
        <Section
          title="Предложенные"
          description="Заметки, которые Магнус нашёл в интернете и предлагает запомнить. Пока вы не нажмёте «Запомнить», это не память и модели их не видят."
          testId="memory-proposals"
        >
          <div className="ds-stack">
            {panel.proposals.length === 0 ? (
              <Notice testId="memory-proposals-empty">Предложенных заметок нет.</Notice>
            ) : (
              <ul className="memory__list ds-stack" aria-label="Предложенные заметки">
                {panel.proposals.map((p) => (
                  <Proposal key={p.id} proposal={p} onDecide={mem.decide} />
                ))}
              </ul>
            )}
            <Switch
              label="Запоминать предложенные без вопроса"
              hint="Выключено по умолчанию. Если включить, заметки из интернета попадают в память сами, без вашего одобрения, и потом могут влиять на ответы. Включайте, только если доверяете источникам."
              warn={panel.autoApprove ? 'Включено: предложенные заметки добавляются в память без вашего одобрения.' : null}
              checked={panel.autoApprove === true}
              onChange={(v) => void mem.setAutoApprove(v)}
              testId="memory-auto-approve"
            />
          </div>
        </Section>
      ) : null}

      {panel && panel.playbooks !== undefined ? <PlaybooksBlock playbooks={panel.playbooks} decide={mem.decidePlaybook} /> : null}

      {panel === null && mem.error ? (
        <ErrorState title="Не удалось открыть память" reason={mem.error} fix="Закройте этот экран и откройте снова. Заметки на диске при этом не меняются." />
      ) : null}
      {panel === null && !mem.error ? <Skeleton lines={3} label="Загружается память" /> : null}

      <Section title="Новая заметка" testId="memory-new-section">
        <div className="ds-stack">
          <Textarea
            label="Новая заметка"
            hint={`Например: «отвечай коротко и по-русски». ${text.length} из ${MEMORY_MAX_TEXT} знаков.`}
            data-testid="memory-new"
            value={text}
            maxLength={MEMORY_MAX_TEXT}
            rows={3}
            error={field.error}
            onFocus={field.onFocus}
            onBlur={field.onBlur}
            onChange={(e) => {
              setText(e.target.value);
              field.onInput(e);
            }}
          />
          <Switch
            label="Видна облаку: новая заметка"
            hint="Если включено, облачные модели смогут видеть эту заметку. По умолчанию выключено."
            checked={cloudOk}
            labelOn="Видна"
            labelOff="Скрыта"
            onChange={setCloudOk}
          />
          <Actions>
            <Button variant="primary" loading={saving} loadingLabel="Сохраняю…" disabled={panel === null} onClick={() => void save()}>Сохранить заметку</Button>
          </Actions>
          {mem.error && panel !== null ? <Notice tone="danger">{mem.error}</Notice> : null}
        </div>
      </Section>

      {panel && panel.entries.length === 0 ? (
        <Section title="Заметки" testId="memory-empty">
          <EmptyState
            title="Память пуста"
            description="Заметка попадёт в запросы только после того, как вы нажмёте «Сохранить заметку». Напишите её в поле выше, например: «отвечай коротко и по-русски»."
            action={{ label: 'Написать первую заметку', onClick: () => document.querySelector<HTMLTextAreaElement>('[data-testid="memory-new"]')?.focus() }}
          />
        </Section>
      ) : null}

      {panel && panel.entries.length > 0 ? (
        <ul className="memory__list ds-stack" aria-label="Заметки">
          {panel.entries.map((e) => (
            <Entry key={e.id} entry={e} onUpdate={mem.update} onRemove={mem.remove} />
          ))}
        </ul>
      ) : null}

      {panel && panel.entries.length > 0 ? (
        <Section title="Удалить всё" description="Опасное действие: заметки удаляются насовсем, вернуть их нельзя. Перед удалением будет подтверждение.">
          <Actions>
            <Button variant="danger" title="Удалить все заметки. Потребуется подтверждение" onClick={() => setClearing(true)}>Удалить всю память</Button>
          </Actions>
          <ConfirmDialog
            open={clearing}
            title={`Удалить всю память (${panel.count})?`}
            description="Все заметки будут удалены насовсем. Вернуть их нельзя."
            confirmLabel="Удалить всю память"
            onCancel={() => setClearing(false)}
            onConfirm={() => void mem.clear().then(() => setClearing(false))}
          />
        </Section>
      ) : null}
    </Page>
  );
}
