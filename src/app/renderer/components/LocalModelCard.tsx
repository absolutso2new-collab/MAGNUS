import type { LocalModelInfo } from '../../shared/chat.js';
import { Actions, Button, Notice, Select } from './ui/index.js';

interface Props {
  info: LocalModelInfo | null;
  error: string | null;
  onChoose: (model: string | null) => void;
  onRefresh: () => void;
}

/** Settings → Модели: which model Ollama uses for local answers. The list is asked from Ollama on this computer, nothing goes out. */
export function LocalModelCard({ info, error, onChoose, onRefresh }: Props) {
  if (info === null) return null;
  const options = [...new Set([info.current, ...info.installed])].map((m) => ({ value: m, label: info.installed.includes(m) ? m : `${m} (не найдена в Ollama)` }));
  return (
    <>
      <Select
        label="Локальная модель"
        hint={info.reachable ? 'Список берётся из Ollama на этом компьютере. По умолчанию используется текущая.' : (info.reason ?? 'Ollama не отвечает.')}
        value={info.current}
        options={options}
        disabled={!info.reachable}
        error={error ?? undefined}
        onChange={(e) => onChoose(e.target.value)}
      />
      <Actions>
        <Button onClick={onRefresh}>Обновить список</Button>
        {info.chosen !== null ? <Button variant="ghost" onClick={() => onChoose(null)}>Вернуть модель по умолчанию</Button> : null}
      </Actions>
      <Notice>
        {info.tools === 'json'
          ? 'Локальная модель пользуется инструментами через проверяемый протокол действий (JSON): ответ проверяется, при ошибке модель получает подсказку и пробует ещё раз, потом показывается понятная ошибка. '
          : 'Локальная модель вызывает инструменты сама (режим native). '}
        Локальные модели медленнее и чаще ошибаются в сложных задачах.
      </Notice>
    </>
  );
}
