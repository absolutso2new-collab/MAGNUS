import type { LocalModelInfo } from '../../shared/chat.js';
import { Actions, Button, Notice, Select } from './ui/index.js';

interface Props {
  info: LocalModelInfo | null;
  error: string | null;
  onChoose: (model: string | null) => void;
  onRefresh: () => void;
}

/**
 * Settings / «Модели и ключи»: which vision model Ollama uses for screen_read.
 * Built only from components/ui and --ds-* design tokens.
 */
export function LocalVisionModelCard({ info, error, onChoose, onRefresh }: Props) {
  if (info === null) return null;
  const installed = info.installed;
  const options = [
    { value: '', label: '(Модель зрения не выбрана)' },
    ...installed.map((m) => ({ value: m, label: m })),
  ];
  if (info.chosen && !installed.includes(info.chosen)) {
    options.push({ value: info.chosen, label: `${info.chosen} (не найдена в Ollama)` });
  }

  return (
    <>
      <Select
        label="Локальная модель зрения (screen_read)"
        hint={
          info.reachable
            ? 'Служит «глазами» для чтения окон, текста и таблиц (Xiaomi-OCR-0). Работает локально в режиме «Приватно».'
            : (info.reason ?? 'Ollama не отвечает.')
        }
        value={info.chosen ?? ''}
        options={options}
        disabled={!info.reachable}
        error={error ?? undefined}
        onChange={(e) => onChoose(e.target.value === '' ? null : e.target.value)}
      />
      <Actions>
        <Button onClick={onRefresh}>Обновить список</Button>
        {info.chosen !== null ? (
          <Button variant="ghost" onClick={() => onChoose(null)}>
            Сбросить выбор
          </Button>
        ) : null}
      </Actions>
      <Notice>
        Локальная модель зрения (Xiaomi-OCR-0, 0,8B) читает окна и снимки экрана полностью локально, без облака и без расхода токенов.
      </Notice>
    </>
  );
}
