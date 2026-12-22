import type { Gauge } from '../../shared/context-gauge.js';

export const COMPACT_AT_PERCENT = 80;

interface Props {
  gauge: Gauge;
  canAct: boolean;
  onCompact: () => void;
  onDismiss: () => void;
}

export function CompactHint({ gauge, canAct, onCompact, onDismiss }: Props) {
  if (!gauge.measured || !canAct || gauge.percent < COMPACT_AT_PERCENT) return null;
  return (
    <div className="banner banner--warn compacthint" role="status" data-testid="compact-hint">
      <span>Контекст заполнен на {gauge.percent} %: модель скоро начнёт забывать начало разговора.</span>
      <button type="button" className="btn" onClick={onCompact}>
        Сжать диалог
      </button>
      <button type="button" className="btn" aria-label="Скрыть подсказку" onClick={onDismiss}>
        ×
      </button>
    </div>
  );
}
