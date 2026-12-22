import { useState } from 'react';
import { LEVEL3_MINUTES_CHOICES, LEVEL3_UNLIMITED_WARNING, SYSTEM_WRITE_WARNING, type AccessSettingsInput, type AccessState } from '../../shared/access.js';
import { Checkbox, ConfirmDialog, Notice, Select } from './ui/index.js';

interface Props {
  state: AccessState;
  onSave: (input: AccessSettingsInput) => void;
}

const minutesLabel = (m: number): string => (m < 60 ? `${m} минут` : m === 60 ? '1 час' : m === 120 ? '2 часа' : m === 240 ? '4 часа' : '8 часов');

/**
 * Settings → Безопасность → level 3: how long it lasts and the tick for system folders. Neither turns the level on
 * (that is done only in the access window with a mouse click); both are asked about before they widen anything.
 */
export function Level3Settings({ state, onSave }: Props) {
  const [ask, setAsk] = useState<'unlimited' | 'system' | null>(null);
  const value = state.durationMinutes === null ? 'unlimited' : String(state.durationMinutes);
  const known = (LEVEL3_MINUTES_CHOICES as readonly number[]).includes(state.durationMinutes ?? -1) || state.durationMinutes === null;
  const options = [
    ...(known || state.durationMinutes === null ? [] : [{ value: String(state.durationMinutes), label: `${state.durationMinutes} минут` }]),
    ...LEVEL3_MINUTES_CHOICES.map((m) => ({ value: String(m), label: minutesLabel(m) })),
    { value: 'unlimited', label: 'Без лимита (опасно)' },
  ];
  const atLevel3 = state.level === 3;
  return (
    <>
      <Select
        label="На какое время включать уровень 3"
        hint="Считается с момента, когда вы нажмёте «Включить на свой риск». По умолчанию 1 час. Продлить можно только новым подтверждением."
        value={value}
        options={options}
        onChange={(e) => {
          if (e.target.value === 'unlimited') setAsk('unlimited');
          else onSave({ durationMinutes: Number(e.target.value) });
        }}
      />
      <Checkbox
        label="Разрешить запись в системные папки"
        hint={atLevel3 ? 'Windows, Program Files, ProgramData. Выключено по умолчанию и само выключается вместе с уровнем 3.' : 'Работает только при включённом уровне 3.'}
        checked={state.systemWrite}
        disabled={!atLevel3}
        onChange={(e) => {
          if (e.target.checked) setAsk('system');
          else onSave({ systemWrite: false });
        }}
      />
      <Checkbox
        label="Облачные модели видят файлы и результаты инструментов"
        hint={atLevel3 ? 'Содержимое файлов, вывод команд, ответы MCP, страницы и экран уходят облачным моделям (Gemini, Groq и др.). Секреты вырезаются, файлы с секретами не отдаются. Приватные запросы только на локальной модели.' : 'Ниже уровня 3 всегда выключено: облако видит только песочницу.'}
        checked={state.cloudFiles === true}
        disabled={!atLevel3}
        onChange={(e) => onSave({ cloudFiles: e.target.checked })}
      />
      <Notice>
        На уровне 3 чтение системных папок разрешено, а запись в них закрыта, пока вы не поставите галочку. Всегда закрыты: папка Магнуса и его данные, хранилище ключей и учётные данные Windows. Каждая запись в обычном режиме идёт через окно одобрения.
      </Notice>
      <ConfirmDialog
        open={ask === 'unlimited'}
        title="Включать уровень 3 без лимита времени?"
        description={LEVEL3_UNLIMITED_WARNING}
        confirmLabel="Включать без лимита"
        onCancel={() => setAsk(null)}
        onConfirm={() => {
          setAsk(null);
          onSave({ durationMinutes: 'unlimited' });
        }}
      />
      <ConfirmDialog
        open={ask === 'system'}
        title="Разрешить запись в системные папки?"
        description={SYSTEM_WRITE_WARNING}
        confirmLabel="Разрешить запись"
        onCancel={() => setAsk(null)}
        onConfirm={() => {
          setAsk(null);
          onSave({ systemWrite: true });
        }}
      />
    </>
  );
}
