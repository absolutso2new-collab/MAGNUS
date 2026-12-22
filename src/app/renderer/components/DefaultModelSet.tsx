import { MODEL_SET_PRESETS, type ModelSet } from '../../shared/model-set.js';
import type { ModelSetState } from '../../shared/chat.js';
import { Notice, Select } from './ui/index.js';

interface Props {
  state: ModelSetState | null;
  onSave: (scope: 'dialog' | 'default', set: ModelSet) => Promise<void>;
}

/** Settings → Модели: which models answer in a new dialog. The choice under the input narrows it for one dialog. */
export function DefaultModelSet({ state, onSave }: Props) {
  const value = state?.default.kind === 'manual' ? 'auto' : (state?.default.kind ?? 'auto');
  return (
    <>
      <Select
        label="Какие модели отвечают в новом диалоге"
        hint="Это набор по умолчанию. Под полем ввода его можно изменить для одного диалога. «Приватно» всегда значит только локальную модель."
        value={value}
        disabled={state === null}
        options={MODEL_SET_PRESETS.filter((p) => p.kind !== 'manual').map((p) => ({ value: p.kind, label: p.label }))}
        onChange={(e) => void onSave('default', { kind: e.target.value as ModelSet['kind'] })}
      />
      <Notice>Порядок моделей и запасной вариант при ошибке или лимите берутся из раздела «Модели и ключи» и работают внутри выбранного набора.</Notice>
    </>
  );
}
