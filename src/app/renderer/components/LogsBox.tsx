import { useState } from 'react';
import type { MagnusBridge } from '../../shared/chat.js';
import { LOG_LEVELS, type LogEntry, type LogLevel } from '../../shared/logs.js';
import { NO_FILTERS, useLogs, type LogFiltersDraft } from '../useLogs.js';
import { Actions, Badge, Button, Checkbox, EmptyState, ErrorState, Input, Notice, Section, Select, Skeleton, type Tone } from './ui/index.js';

const mb = (bytes: number) => `${Math.round(bytes / (1024 * 1024))} МБ`;
const LEVEL_TONE: Record<LogLevel, Tone> = { debug: 'neutral', info: 'accent', warn: 'warn', error: 'danger' };

function Row({ entry }: { entry: LogEntry }) {
  return (
    <li className={`logs__row logs__row--${entry.level}`}>
      <div className="logs__head">
        <Badge tone={LEVEL_TONE[entry.level]}>{entry.level}</Badge>
        <time className="logs__time">{entry.ts}</time>
        {entry.taskId ? <span className="logs__task">{entry.taskId}</span> : null}
        <strong>{entry.title}</strong>
      </div>
      {entry.details ? <code className="logs__details">{entry.details}</code> : null}
      {entry.causes.length > 0 ? (
        <details className="logs__causes">
          <summary>Причины ({entry.causes.length})</summary>
          <ol>
            {entry.causes.map((c, i) => (
              <li key={i}>{c}</li>
            ))}
          </ol>
        </details>
      ) : null}
    </li>
  );
}

/** "Логи": read-only view of logs\*.jsonl. All reading, filtering and cleaning is done in main. */
export function LogsBox({ bridge }: { bridge: MagnusBridge }) {
  const logs = useLogs(bridge);
  const [draft, setDraft] = useState<LogFiltersDraft>(NO_FILTERS);

  if (!logs.files) {
    return logs.error ? (
      <ErrorState
        title="Не удалось получить список журналов"
        reason={logs.error}
        fix="Закройте программу, которая могла занять папку logs, и обновите список."
        retry={{ label: 'Обновить список', onClick: logs.reload }}
      />
    ) : (
      <Skeleton lines={4} label="Список файлов загружается" />
    );
  }

  return (
    <div className="logs ds-stack">
      <Section title="Фильтры" description="Журнал только читается. Выберите файл и условия, затем нажмите «Показать».">
        <div className="ds-filters">
          <Select
            label="Файл"
            value={logs.file ?? ''}
            options={logs.files.map((f) => ({ value: f.name, label: f.name }))}
            onChange={(e) => logs.chooseFile(e.target.value)}
          />
          <Select
            label="Уровень"
            value={draft.level}
            options={[{ value: '', label: 'любой' }, ...LOG_LEVELS.map((l) => ({ value: l, label: l }))]}
            onChange={(e) => setDraft({ ...draft, level: e.target.value as LogLevel | '' })}
          />
          <Input label="Задача (taskId)" hint="Формат: номер задачи из записи" maxLength={64} value={draft.taskId} onChange={(e) => setDraft({ ...draft, taskId: e.target.value })} />
          <Input
            label="Поиск"
            hint="По тексту записи"
            maxLength={200}
            value={draft.search}
            onChange={(e) => setDraft({ ...draft, search: e.target.value })}
            onKeyDown={(e) => e.key === 'Enter' && logs.applyFilters(draft)}
          />
        </div>
        <Checkbox label="Только ошибки" checked={draft.onlyErrors} onChange={(e) => setDraft({ ...draft, onlyErrors: e.target.checked })} />
        <Actions>
          <Button variant="primary" onClick={() => logs.applyFilters(draft)}>Показать</Button>
          <Button onClick={logs.reload}>Обновить</Button>
          {JSON.stringify(draft) !== JSON.stringify(NO_FILTERS) ? (
            <Button variant="ghost" onClick={() => { setDraft(NO_FILTERS); logs.applyFilters(NO_FILTERS); }}>Сбросить фильтры</Button>
          ) : null}
        </Actions>
      </Section>
      {logs.error ? (
        <ErrorState title="Не удалось прочитать журнал" reason={logs.error} fix="Закройте программу, которая могла занять файл, и обновите список." retry={{ label: 'Обновить', onClick: logs.reload }} />
      ) : null}
      {logs.skipped > 0 ? <Notice>Строк, которые не удалось показать: {logs.skipped} (повреждены или слишком длинные).</Notice> : null}
      {logs.loaded && logs.entries.length === 0 && logs.nextCursor === null && !logs.error ? (
        <EmptyState title="Записей нет" description="Здесь появятся события приложения, когда вы начнёте работать. Попробуйте снять фильтры или обновить список." action={{ label: 'Обновить список', onClick: logs.reload }} />
      ) : null}
      {logs.entries.length === 0 && logs.nextCursor !== null && !logs.loading ? (
        <Notice>
          Ничего не найдено в просмотренной части файла ({mb(logs.lastScanned.scanned)} из {mb(logs.lastScanned.size)}). Файл большой, он читается с конца кусками.
        </Notice>
      ) : null}
      <ul className="logs__list" aria-label="Записи">
        {logs.entries.map((e) => (
          <Row key={e.id} entry={e} />
        ))}
      </ul>
      {logs.loading ? <Skeleton lines={3} label="Читаю журнал" /> : null}
      {logs.nextCursor !== null && !logs.loading ? <Button onClick={logs.more}>{logs.entries.length === 0 ? 'Искать дальше' : 'Загрузить ещё'}</Button> : null}
    </div>
  );
}
