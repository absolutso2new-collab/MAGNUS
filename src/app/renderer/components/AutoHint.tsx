import { Button } from './ui/index.js';

export function AutoHint({ busy, onEnable }: { busy: boolean; onEnable: () => void }) {
  return (
    <div className="banner banner--warn autohint" role="status" data-testid="auto-hint">
      <span>Это действие на компьютере, а режим «Авто» выключен: без него Магнус может только отвечать текстом. Включите «Авто», и он сделает это сам.</span>
      <Button variant="primary" disabled={busy} onClick={onEnable}>
        Включить «Авто» и повторить
      </Button>
    </div>
  );
}
