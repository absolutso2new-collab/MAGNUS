import { useState } from 'react';
import type { PlaybookDecideInput, PlaybookPanel, PlaybookRow } from '../../shared/playbooks.js';
import { Actions, Badge, Button, Notice, Section, Textarea } from './ui/index.js';

type Decide = (input: PlaybookDecideInput) => Promise<boolean>;

const when = (ts: number): string => new Date(ts).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

function Pending({ row, decide }: { row: PlaybookRow; decide: Decide }) {
  const [editing, setEditing] = useState(false);
  const [steps, setSteps] = useState(row.steps);
  return (
    <li className="memory__entry ds-card ds-stack" data-testid={`playbook-${row.id}`}>
      <span className="ds-subtitle">
        {row.title} {row.privateOnly ? <Badge>только Приватно</Badge> : null}
      </span>
      {row.conditions !== '' ? <p className="memory__text">Когда: {row.conditions}</p> : null}
      {editing ? <Textarea label="Шаги приёма" value={steps} rows={6} maxLength={4000} onChange={(e) => setSteps(e.target.value)} /> : <p className="memory__text">{row.steps}</p>}
      <span className="proposal__src">
        Источник: {row.source} · {when(row.created)}
      </span>
      <Actions>
        <Button variant="primary" onClick={() => void decide({ id: row.id, action: 'approve', ...(editing ? { steps } : {}) })}>Одобрить</Button>
        {editing ? null : <Button onClick={() => setEditing(true)}>Изменить шаги</Button>}
        <Button variant="danger" onClick={() => void decide({ id: row.id, action: 'reject' })}>Отклонить</Button>
      </Actions>
    </li>
  );
}

/** "Приёмы" on the tab "Память": routines the agent suggested after a good job. Only the owner's click makes one usable. */
export function PlaybooksBlock({ playbooks, decide }: { playbooks: PlaybookPanel; decide: Decide }) {
  return (
    <Section
      title="Предложенные приёмы"
      description="Приём это последовательность действий, которую Магнус предлагает запомнить после удачной задачи. Пока вы не нажмёте «Одобрить», он не используется. Приём это совет: он не расширяет права и не меняет границы и принципы. Автоодобрения нет."
      testId="playbooks-block"
    >
      <div className="ds-stack">
        {playbooks.pending.length === 0 ? (
          <Notice testId="playbooks-empty">Предложенных приёмов нет.</Notice>
        ) : (
          <ul className="memory__list ds-stack" aria-label="Предложенные приёмы">
            {playbooks.pending.map((r) => (
              <Pending key={r.id} row={r} decide={decide} />
            ))}
          </ul>
        )}
        {playbooks.approved.length > 0 ? (
          <ul className="memory__list ds-stack" aria-label="Одобренные приёмы" data-testid="playbooks-approved">
            {playbooks.approved.map((r) => (
              <li key={r.id} className="memory__entry ds-card ds-stack">
                <span className="ds-subtitle">
                  {r.title} <Badge tone="ok">одобрен</Badge> {r.privateOnly ? <Badge>только Приватно</Badge> : null}
                </span>
                <Actions>
                  <Button variant="danger" onClick={() => void decide({ id: r.id, action: 'delete' })}>Удалить</Button>
                </Actions>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </Section>
  );
}
