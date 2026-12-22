import type { PermissionsState } from '../../../security/permission-settings.js';
import type { AppState, Phase, ProviderRow } from '../../shared/chat.js';
import type { ToolInfo } from '../../shared/tools.js';
import { reasonText } from '../texts.js';
import type { useAccess } from '../useAccess.js';

const STATE_WORD: Record<Phase, string> = {
  idle: 'Готов',
  thinking: 'Работает',
  awaiting_approval: 'Ждёт одобрения',
  stopped: 'Остановлено',
};

const NO_DATA = 'нет данных';

const RIGHTS: ReadonlyArray<{ key: 'read' | 'write' | 'cloud'; name: string; hint: string }> = [
  { key: 'read', name: 'Чтение', hint: 'Агент может читать файлы в sandbox и docs' },
  { key: 'write', name: 'Запись', hint: 'Агент может просить запись; каждая запись требует вашего одобрения' },
  { key: 'cloud', name: 'Облако', hint: 'Облачные модели для неприватных запросов' },
];

interface Props {
  /** The state that main sends. */
  state: AppState;
  privateMode: boolean | null;
  perms: PermissionsState | null;
  /** The registry from main; null = no data. */
  tools: ToolInfo[] | null;
  /** The providers of the limits panel; null = no data. */
  providers: ProviderRow[] | null;
  access: ReturnType<typeof useAccess>;
  /** Provider and model of the last answer, or undefined. */
  model: string | undefined;
  /** Closes the panel (it is a drawer that the owner opens). */
  onClose?: () => void;
  /** The exit animation is running: the panel is still on screen but already closed. */
  closing?: boolean;
}

/** What a provider row says in words (a paused, switched-off or blocked provider is not shown as available). */
function providerState(p: ProviderRow): { text: string; tone: 'ok' | 'warn' | 'off' } {
  if (p.blocked) return { text: p.blocked, tone: 'off' };
  if (p.enabled === false) return { text: 'выключен', tone: 'off' };
  if (!p.available) return { text: `пауза: ${reasonText(p.cooldownKind ?? 'ожидание')}`, tone: 'warn' };
  return { text: p.kind === 'local' ? 'локальная, доступна' : 'доступна', tone: 'ok' };
}

const toolOn = (perms: PermissionsState | null, t: ToolInfo, stopped: boolean): boolean => !stopped && perms?.[t.needs]?.value === true;

/** The right panel of the chat. Everything here is read from the real state; a missing value says "нет данных". */
export function StatusPanel({ state, privateMode, perms, tools, providers, access, model, onClose, closing = false }: Props) {
  const stopped = state.phase === 'stopped';
  const available = tools === null ? null : tools.filter((t) => toolOn(perms, t, stopped)).length;
  const mode = privateMode === null ? NO_DATA : privateMode ? 'Приватно: только локальная модель' : perms?.cloud?.value === false ? 'Облако выключено' : perms ? 'Облако разрешено' : NO_DATA;
  const writeOn = perms?.write?.value === true;

  return (
    <aside className="status" data-state={closing ? 'closing' : 'open'} data-testid="status-panel" aria-label="Статус">
      <header className="status__head">
        <h2 className="status__heading">Состояние</h2>
        {onClose ? (
          <button type="button" className="iconbtn iconbtn--small" aria-label="Закрыть панель" title="Закрыть панель" onClick={onClose}>
            <svg className="icon icon--small" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path d="M6 6l12 12 M18 6L6 18" />
            </svg>
          </button>
        ) : null}
      </header>
      <section className="status__card">
        <div className="status__row status__row--first" data-testid="status-row-state">
          <span className="status__key">Статус</span>
          <span className={`status__val status__val--${state.phase}`}>{STATE_WORD[state.phase]}</span>
        </div>
        <div className="status__row" data-testid="status-row-model">
          <span className="status__key">Модель</span>
          <span className="status__val status__val--mono">{model ?? NO_DATA}</span>
        </div>
        <div className="status__row" data-testid="status-row-tools">
          <span className="status__key">Инструменты</span>
          <span className="status__val">{tools === null ? NO_DATA : `${tools.length} в реестре · доступно сейчас: ${available}`}</span>
        </div>
      </section>

      <section className="status__card">
        <h3 className="status__title">Инструменты</h3>
        {tools === null ? (
          <p className="status__empty">{NO_DATA}</p>
        ) : (
          <ul className="status__list">
            {tools.map((t) => {
              const on = toolOn(perms, t, stopped);
              return (
                <li key={t.id} data-tool={t.id} className="status__item">
                  <span className={on ? 'dot dot--ok' : 'dot dot--off'} aria-hidden="true" />
                  <span className="status__itemtext">
                    <span className="status__name">{t.id}</span>
                    <span className="status__note">{t.label}</span>
                    <span className={on ? 'status__flag status__flag--on' : 'status__flag'}>{on ? 'включён' : t.needs === 'write' ? 'выключен: нужна «Запись»' : 'выключен: нужно «Чтение»'}</span>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="status__card" data-testid="status-providers">
        <h3 className="status__title">Провайдеры</h3>
        {providers === null ? (
          <p className="status__empty">{NO_DATA}</p>
        ) : (
          <ul className="status__list">
            {providers.map((p) => {
              const s = providerState(p);
              return (
                <li key={p.id} className="status__item">
                  <span className={`dot dot--${s.tone}`} aria-hidden="true" />
                  <span className="status__itemtext">
                    <span className="status__name">{p.id}</span>
                    <span className="status__note">{p.model}</span>
                    <span className={s.tone === 'ok' ? 'status__flag status__flag--on' : 'status__flag'}>{s.text}</span>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="status__card" data-testid="status-sandbox">
        <h3 className="status__title">Песочница</h3>
        <p className="status__line"><span className="status__name">sandbox</span> — папка агента</p>
        <p className="status__line">
          {access.state ? `Доступ: уровень ${access.state.level}` : `Доступ: ${NO_DATA}`}
          {access.state?.level === 2 ? `, папок: ${access.state.folders.length}` : ''}
          {access.state?.level === 3 && access.left !== null ? `, осталось ${access.left}` : ''}
        </p>
      </section>

      <section className="status__card status__card--rights" data-testid="status-rights">
        <h3 className="status__title">Права</h3>
        {RIGHTS.map((r) => {
          const p = perms?.[r.key];
          const on = p?.value === true && !(r.key === 'write' && stopped);
          return (
            <div key={r.key} className="status__row" data-testid={`status-right-${r.key}`} title={r.hint}>
              <span className="status__key">{r.name}</span>
              <span className={on ? 'status__val status__val--on' : 'status__val'}>
                <span className={on ? 'dot dot--ok' : 'dot dot--off'} aria-hidden="true" /> {p ? (on ? 'включено' : p.locked ? 'выключено (заблокировано)' : 'выключено') : NO_DATA}
              </span>
            </div>
          );
        })}
        <div className="status__row" data-testid="status-row-mode">
          <span className="status__key">Режим</span>
          <span className="status__val">{mode}</span>
        </div>
        {writeOn ? <p className="status__line">Каждая запись только с вашего одобрения.</p> : null}
      </section>
    </aside>
  );
}
