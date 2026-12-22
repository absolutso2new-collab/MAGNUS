import { useEffect, useState } from 'react';
import type { MagnusBridge, ModelChoiceInfo } from '../../shared/chat.js';
import { MODEL_LIMIT_NOTES } from '../../shared/model-limits.js';
import { errorText } from '../texts.js';
import { Actions, Badge, Button, Notice, Section, Select } from './ui/index.js';

const TITLE = { gemini: 'Gemini', groq: 'Groq' } as const;
const DEFAULT_MODEL = { gemini: 'gemini-flash-lite-latest', groq: 'openai/gpt-oss-120b' } as const;

function Pick({ id, models, onSet, onHide }: { id: 'gemini' | 'groq'; models: ModelChoiceInfo; onSet: (provider: string, model: string | null) => Promise<void>; onHide: (provider: string, model: string | null) => Promise<void> }) {
  const chosen = models.chosen[id];
  const current = chosen ?? DEFAULT_MODEL[id];
  const hidden = models.hidden?.[id] ?? [];
  const options = [...new Set([DEFAULT_MODEL[id], ...(models.known[id] ?? []), ...(chosen ? [chosen] : [])])].filter((m) => m === current || !hidden.includes(m));
  const [pick, setPick] = useState(current);
  const [problem, setProblem] = useState<string | undefined>();
  const note = MODEL_LIMIT_NOTES[id];
  useEffect(() => setPick(current), [current]);
  const apply = () => {
    if (pick === current) {
      setProblem('Эта модель уже используется. Выберите другую из списка.');
      return;
    }
    setProblem(undefined);
    void onSet(id, pick);
  };
  const hide = () => {
    if (pick === current) {
      setProblem('Эта модель уже используется. Сначала выберите другую, потом уберите эту.');
      return;
    }
    setProblem(undefined);
    void onHide(id, pick);
  };
  return (
    <Section title={`Модель ${TITLE[id]}`} testId={`modelpick-${id}`} actions={<Badge tone={chosen ? 'accent' : 'neutral'}>{chosen ? 'выбрана вами' : 'по умолчанию'}</Badge>}>
      <Notice testId={`modelpick-${id}-current`}>
        Сейчас: {current} {chosen ? '(выбрана вами)' : '(по умолчанию)'}
      </Notice>
      <Select
        row
        label="Выбрать модель"
        hint="Список проверен заранее: выдумать название нельзя."
        value={pick}
        error={problem}
        options={options.map((m) => ({ value: m, label: m === DEFAULT_MODEL[id] ? `${m} (по умолчанию)` : m }))}
        onChange={(e) => {
          setPick(e.target.value);
          setProblem(undefined);
        }}
      />
      <Actions>
        <Button variant="primary" onClick={apply}>Выбрать</Button>
        {chosen ? <Button onClick={() => void onSet(id, null)}>Вернуть по умолчанию</Button> : null}
        <Button onClick={hide}>Убрать из списка</Button>
        {hidden.length > 0 ? <Button onClick={() => void onHide(id, null)}>Вернуть убранные ({hidden.length})</Button> : null}
      </Actions>
      <Notice testId={`modelpick-${id}-limits`}>
        {note.text} Источник: {note.source}, страница прочитана 2026-11-02.
      </Notice>
    </Section>
  );
}

/** The model of Gemini and Groq, chosen from the checked list. The names are checked in main again; the window cannot invent one. */
export function ModelPickCards({ bridge }: { bridge: MagnusBridge }) {
  const [models, setModels] = useState<ModelChoiceInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    if (typeof bridge.getModels === 'function') void bridge.getModels().then((r) => alive && r.ok && setModels(r.data));
    return () => {
      alive = false;
    };
  }, [bridge]);
  if (!models) return null;
  const set = async (provider: string, model: string | null) => {
    setError(null);
    const r = await bridge.setModel({ provider, model });
    if (r.ok) setModels(r.data);
    else setError(errorText(r.error));
  };
  const hide = async (provider: string, model: string | null) => {
    setError(null);
    const r = await bridge.hideModel({ provider, model });
    if (r.ok) setModels(r.data);
    else setError(errorText(r.error));
  };
  return (
    <>
      <Pick id="groq" models={models} onSet={set} onHide={hide} />
      <Pick id="gemini" models={models} onSet={set} onHide={hide} />
      {error ? <Notice tone="danger">{error}</Notice> : null}
    </>
  );
}
