// the same local picture of the app as in the menu (bundled by the build, img-src 'self')
import logoUrl from '../../../../assets/icon-tray.png';
import { useRef, type ReactNode } from 'react';
import { LEVEL3_OFF_HINT } from '../../shared/access.js';
import { MAX_COMPACT_STAGE, useCompactStage } from '../useCompactStage.js';
import type { AppState } from '../../shared/chat.js';
import { PHASE_LABEL, PRIVATE_LABEL } from '../texts.js';
import type { useAccess } from '../useAccess.js';
import type { AutomatApi } from '../useAutomat.js';
import { AutoSwitch } from './AutoSwitch.js';

interface Props {
  /** The state main sends: the chip shows it as it is. */
  state: AppState;
  access: ReturnType<typeof useAccess>;
  onKillAll: () => void;
  /** The session of "Автомат" and the mode of administrator. */
  automat?: AutomatApi;
  /** The voice pill (always visible). */
  voiceSlot?: ReactNode;
  /** Provider and model of the last answer, or undefined (then the chip says "нет данных"). Only on the chat screen. */
  model?: string | undefined;
  /** The chat screen: the model chip is shown. */
  chat?: boolean;
  /** The middle of the bar: "Новый диалог" in a chat that is still empty; nothing once there are messages (the first question is in the thread, not twice). */
  title?: string | undefined;
  /** "Новый диалог": shown when the chat has messages. */
  onNewDialog?: (() => void) | undefined;
  newDialogDisabled?: boolean;
  /** The button of the right panel (chat only). */
  panelOpen?: boolean;
  onTogglePanel?: (() => void) | undefined;
}

const icon = (d: string) => (
  <svg className="icon icon--small" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <path d={d} />
  </svg>
);

/**
 * The bar over every screen: ONE row. Left: the mark, the model chip, the state. Middle: the name of the dialog (cut with an ellipsis).
 * Right: compact pills (voice, access level) and the red stop-all, which is always there and never shrinks.
 * The mark, the chips and the title are the drag area of the window; everything that can be clicked is no-drag.
 */
export function TopBar({ state, access, automat, onKillAll, voiceSlot, model, chat, title, onNewDialog, newDialogDisabled, panelOpen, onTogglePanel }: Props) {
  // while a task runs, the steps feed in the chat says what is going on; the bar only keeps the mark "Приватно"
  const chip = state.phase === 'thinking' ? (state.private ? PRIVATE_LABEL : null) : state.private && state.phase !== 'idle' ? `${PHASE_LABEL[state.phase]} · ${PRIVATE_LABEL}` : PHASE_LABEL[state.phase];
  const modelShown = chat === true;
  const barRef = useRef<HTMLElement>(null);
  const stage = useCompactStage(barRef);
  const folds = Array.from({ length: Math.min(stage, MAX_COMPACT_STAGE) }, (_, i) => `fold-${i + 1}`).join(' ');
  const level = access.state?.level ?? 1;
  const timerText = access.state?.unlimited ? 'без лимита' : access.left;
  // a build with the one switch "Авто": the levels and the timers are not shown, the switch says everything
  const simple = automat?.canAuto === true;
  return (
    <header ref={barRef} className={`topbar app-drag ${folds}${simple && automat?.auto ? ' topbar--auto' : ''}`.trim()} data-compact={stage}>
      <span className="topbar__brandbox">
        <img className="topbar__logo" src={logoUrl} alt="" width={24} height={24} draggable={false} />
        <span className="topbar__brand">M.A.G.N.U.S</span>
      </span>
      {modelShown ? (
        <span className={model ? 'topbar__model topbar__model--set' : 'topbar__model'} data-testid="model-badge" title={model ? `Модель, которая дала последний ответ: ${model}` : 'Модель появится после первого ответа'}>
          {model ?? 'модель: нет данных'}
        </span>
      ) : null}
      {chip === null ? null : (
        <span className={`chip-state chip--${state.phase}`} role="status" data-testid="state-chip">{chip}</span>
      )}
      <span className="topbar__title" title={title}>{title}</span>
      <div className="topbar__controls topbar__capsule app-nodrag" role="group" aria-label="Голос, доступ к файлам и аварийная остановка">
        {voiceSlot}
        {onNewDialog ? (
          <button
            type="button"
            className="pill pill--action"
            data-slot="new-dialog"
            disabled={newDialogDisabled}
            title="Начать чистый диалог. Прежние сообщения остаются в базе, но не показываются и не уходят модели. Память и настройки не меняются. Недоступно, пока идёт запрос или приложение остановлено"
            onClick={onNewDialog}
          >
            {icon('M12 5v14 M5 12h14')}
            <span className="pill__label">Новый диалог</span>
          </button>
        ) : null}
        {onTogglePanel ? (
          <button
            type="button"
            className={panelOpen ? 'pill pill--action pill--pressed' : 'pill pill--action'}
            data-testid="panel-toggle"
            aria-pressed={panelOpen === true}
            title={panelOpen ? 'Скрыть панель состояния' : 'Показать панель состояния: инструменты, провайдеры, права'}
            onClick={onTogglePanel}
          >
            {icon('M4 5h16v14H4z M15 5v14')}
            <span className="pill__label">Панель</span>
          </button>
        ) : null}
        {automat?.panel?.elevated ? (
          <span className="pill pill--static pill--danger" data-testid="admin-badge" title="Магнус и всё, что он запускает, работают с правами администратора">
            <span className="pill__label">Режим администратора</span>
          </span>
        ) : null}
        {simple && automat ? <AutoSwitch on={automat.auto} busy={automat.autoBusy} disabled={state.phase === 'stopped'} onChange={(on) => void automat.setAuto(on)} /> : null}
        {!simple && automat?.panel?.active ? (
          <span className="pill-group">
            <span className="pill pill--static pill--warn" data-testid="automat-left" role="timer" title="Сеанс режима «Автомат»: Магнус действует без вопросов. Стоп-кран: Ctrl+Alt+Shift+K">
              <span className="pill__label">{`Автомат: ${automat.left === null ? 'без лимита' : `осталось ${automat.left}`}`}</span>
            </span>
            <button type="button" className="pill pill--warn" data-testid="automat-stop" title="Остановить сеанс «Автомата» и текущую задачу" onClick={() => void automat.stop()}>
              <span className="pill__label">Стоп</span>
            </button>
          </span>
        ) : null}
        {!simple && access.state ? (
          <span className="pill-group">
            <button
              type="button"
              className={level === 3 ? 'pill pill--access pill--danger' : 'pill pill--access'}
              data-testid="access-badge"
              title={level === 3 ? 'Уровень 3: Магнус имеет доступ ко всему компьютеру. Нажмите, чтобы открыть окно доступа' : `Какие папки доступны агенту: уровень ${level}. Нажмите, чтобы открыть окно доступа`}
              onClick={access.open}
            >
              <svg className="icon icon--small header__lock" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                <path d="M7 11V8a5 5 0 0 1 10 0v3 M5 11h14v10H5z" />
              </svg>
              <span className="pill__label">
                <span className="pill__long">Доступ: </span>
                <span className="pill__full">{`уровень ${level}`}</span>
                <span className="pill__short" aria-hidden="true">{`ур. ${level}`}</span>
              </span>
            </button>
            {timerText !== null ? (
              <span className={access.state.unlimited ? 'pill pill--static pill--danger' : 'pill pill--static'} data-testid="access-left" role="timer" title={access.state.unlimited ? 'Уровень 3 включён без лимита времени: сам он не выключится' : 'Сколько осталось до возврата на уровень 1'}>
                <span className="pill__label">{timerText}</span>
              </span>
            ) : null}
            {access.state.level > 1 ? (
              <button type="button" className="pill pill--warn pill--off-access" data-testid="access-stop" title={`${LEVEL3_OFF_HINT} Это не «Остановить всё»: задача и запись не отменяются.`} onClick={access.stop}>
                <svg className="icon icon--small" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                  <path d="M12 3v9 M6.4 6.4a8 8 0 1 0 11.2 0" />
                </svg>
                <span className="pill__label">{`Выключить доступ уровня ${level}`}</span>
              </button>
            ) : null}
          </span>
        ) : null}
        <button type="button" className="topbar__kill" data-testid="kill-all" title={simple ? 'Аварийная остановка: Ctrl+Alt+Shift+K. Отменяет задачу, останавливает всё запущенное и выключает Авто' : 'Аварийная остановка: Ctrl+Alt+Shift+K. Отменяет задачу, закрывает запросы, выключает запись, возвращает уровень 1'} onClick={onKillAll}>
          <span className="topbar__killmark">■</span>{' '}
          <span className="topbar__killtext">Остановить всё</span>
        </button>
      </div>
    </header>
  );
}
