import { useEffect, useRef, useState } from 'react';
import type { MagnusBridge } from '../../shared/chat.js';
import type { AutomatPanel } from '../../shared/computer.js';
import type { AutomatApi } from '../useAutomat.js';
import { Badge, EmptyState, ItemRow, Notice, Section, Select, Switch } from './ui/index.js';

/** The last picture of the screen, from the memory of main. It is drawn on a canvas: the CSP of the window allows no images. */
function LastShot({ bridge, version }: { bridge: MagnusBridge; version: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (version === 0) return undefined;
    let alive = true;
    setFailed(false);
    void (async () => {
      try {
        const r = await bridge.getAutomatShot?.();
        if (!alive || !r?.ok || r.data.jpeg === null) return;
        const bytes = Uint8Array.from(atob(r.data.jpeg), (c) => c.charCodeAt(0));
        const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
        const el = canvas.current;
        if (!alive || !el) return;
        el.width = bitmap.width;
        el.height = bitmap.height;
        el.getContext('2d')?.drawImage(bitmap, 0, 0);
        bitmap.close();
      } catch {
        if (alive) setFailed(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, [bridge, version]);
  if (version === 0) return <p className="browser__noshot">Снимка пока нет. Магнус делает его, только когда текста окна и распознавания мало.</p>;
  return (
    <>
      <canvas ref={canvas} className="browser__shot" role="img" aria-label="Последний снимок экрана" data-testid="automat-shot" />
      {failed ? <Notice tone="warn">Снимок не удалось показать.</Notice> : null}
    </>
  );
}

/** "Экран" on the tab "Автомат": the last picture (memory only), the windows, the switches of the control. */
export function ScreenBlock({ bridge, panel, automat }: { bridge: MagnusBridge; panel: AutomatPanel; automat: AutomatApi }) {
  const s = panel.settings;
  const screen = panel.screen;
  return (
    <Section title="Экран" description="Магнус сначала читает текст окна, затем распознаёт текст на этом компьютере, и только если этого мало, делает снимок. Снимки живут в памяти: на диск и в журнал не попадают." testId="automat-screen-block">
      <div className="ds-stack">
        <p data-testid="automat-screen-state">{screen.controlling ? <Badge tone="warn">Магнус управляет компьютером · Стоп: Ctrl+Alt+Shift+K</Badge> : <Badge>Не управляет</Badge>}</p>
        {screen.controlling ? <Notice tone="info" testId="automat-input-active">По краю монитора видна оранжевая рамка, пока идёт управление. Окна Магнуса, Telegram, менеджеры паролей и поля пароля закрыты для мыши, клавиатуры и UI Automation; ваше собственное движение мыши или клавиш ставит Магнуса на паузу.</Notice> : null}
        {screen.paused !== '' ? <Notice tone="warn" live testId="automat-screen-paused">{screen.paused}</Notice> : null}
        {screen.ocr !== '' ? <Notice tone="warn" testId="automat-ocr">{screen.ocr}</Notice> : null}
        <LastShot bridge={bridge} version={screen.lastShot} />
        {screen.windows.length === 0 ? (
          <EmptyState title="Список окон появится при работе" description="Когда Магнус посмотрит на экран, здесь будут окна, которые он видит." />
        ) : (
          <ul className="ds-list" aria-label="Окна">
            {screen.windows.slice(0, 30).map((w) => <ItemRow key={w.hwnd} title={w.title === '' ? 'Без заголовка' : w.title} meta={w.process} />)}
          </ul>
        )}
        <Switch label="Облачной модели видеть экран" hint="Снимки уходят облачной модели с поддержкой картинок (внутри сеанса «Автомата»). Вне сеанса и в «Приватно» снимков для облака нет." checked={s.cloudScreen} onChange={(v) => void automat.setSettings({ cloudScreen: v })} />
        <Select label="Скорость действий" hint="Сколько действий в секунду самое большее." value={String(s.actionsPerSecond)} options={[2, 4, 8, 16, 30].map((n) => ({ value: String(n), label: `${n} в секунду` }))} onChange={(e) => void automat.setSettings({ actionsPerSecond: Number(e.target.value) })} />
        <Select label="Паузы между действиями" hint="Некоторые программы не успевают за слишком быстрым вводом." value={String(s.actionPauseMs)} options={[0, 50, 120, 300, 800].map((n) => ({ value: String(n), label: `${n} мс` }))} onChange={(e) => void automat.setSettings({ actionPauseMs: Number(e.target.value) })} />
        <Switch label="Перехват управления человеком" hint="Если вы двигаете мышь или нажимаете клавиши, Магнус встаёт на паузу и продолжает примерно через 3 секунды покоя." checked={s.takeover} onChange={(v) => void automat.setSettings({ takeover: v })} />
      </div>
    </Section>
  );
}
