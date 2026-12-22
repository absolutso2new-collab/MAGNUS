import { useState } from 'react';
import type { MagnusBridge } from '../../shared/chat.js';
import { DANGER_CATEGORIES, DANGER_LABEL, type AutomatPanel, type AutomatStep, type DangerCategory } from '../../shared/computer.js';
import type { AutomatApi } from '../useAutomat.js';
import { ScreenBlock } from './ScreenBlock.js';
import { Actions, Badge, Button, Checkbox, ConfirmDialog, EmptyState, ErrorState, Input, ItemRow, Notice, Page, Section, Select, Skeleton, Switch, Textarea, type Tone } from './ui/index.js';

const DECISION: Record<AutomatStep['decision'], { tone: Tone; badge: string }> = {
  auto: { tone: 'neutral', badge: 'сделано' },
  approved: { tone: 'ok', badge: 'вы одобрили' },
  denied: { tone: 'warn', badge: 'отказ' },
  error: { tone: 'danger', badge: 'ошибка' },
};
const clock = (ts: number): string => new Date(ts).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const limitOptions = (values: readonly number[], unit: string) => [...values.map((v) => ({ value: String(v), label: `${v} ${unit}` })), { value: 'none', label: 'Без лимита' }];
const fromChoice = (v: string): number | null => (v === 'none' ? null : Number(v));

/** "Автомат": the state of the session, its budget, what it does, what can be stopped and rolled back, the settings. Settings / Configuration. */
export function AutomatScreen({ bridge, automat, onOpenAccess }: { bridge: MagnusBridge; automat: AutomatApi; onOpenAccess: () => void }) {
  const { panel, error } = automat;
  if (panel === null) {
    if (error) return <Page title="Автомат" testId="automat-screen"><ErrorState title="Не удалось открыть раздел" reason={error} fix="Закройте этот экран и откройте снова." /></Page>;
    return <Page title="Автомат" testId="automat-screen"><Skeleton lines={4} label="Загружается" /></Page>;
  }
  return (
    <Page title="Автомат" testId="automat-screen">
      <Section title="Как это устроено" description="Уровень говорит, куда Магнусу можно. Режим говорит, спрашивать ли. В «Автомате» Магнус действует от вашего имени без вопросов; всегда остаются стоп-кран, защита самого Магнуса и журнал действий." />
      {panel.elevated ? <Notice tone="danger" testId="automat-admin-banner">Режим администратора: Магнус и всё, что он запускает, работают с правами администратора.</Notice> : null}
      {panel.checkpointTask !== null ? (
        <Section title="Продолжить задачу?" testId="automat-checkpoint" description={panel.checkpointTask}>
          <Actions>
            <Button variant="primary" onClick={() => void automat.decideCheckpoint(true)}>Продолжить задачу</Button>
            <Button onClick={() => void automat.decideCheckpoint(false)}>Не продолжать</Button>
          </Actions>
        </Section>
      ) : null}
      <SessionBlock panel={panel} automat={automat} onOpenAccess={onOpenAccess} />
      <FeedBlock panel={panel} />
      <ProcessBlock panel={panel} automat={automat} />
      <ScreenBlock bridge={bridge} panel={panel} automat={automat} />
      <SnapshotBlock panel={panel} automat={automat} />
      <DangerBlock panel={panel} automat={automat} />
      <AppsBlock panel={panel} automat={automat} />
      <FoldersBlock panel={panel} automat={automat} />
      <AdminBlock panel={panel} automat={automat} />
      {error ? <Notice tone="danger">{error}</Notice> : null}
    </Page>
  );
}

function SessionBlock({ panel, automat, onOpenAccess }: { panel: AutomatPanel; automat: AutomatApi; onOpenAccess: () => void }) {
  const s = panel.settings;
  return (
    <Section
      title="Сеанс"
      testId="automat-session"
      actions={panel.active ? <Button variant="danger" icon="stop" onClick={() => void automat.stop()}>Остановить сеанс</Button> : <Button variant="primary" disabled={!panel.level3} onClick={() => void automat.start()}>Включить Автомат</Button>}
    >
      <div className="ds-stack">
        {!panel.level3 ? (
          <Notice tone="warn" testId="automat-needs-level3">Режиму нужен уровень доступа 3: без него нет терминала и всего компьютера.</Notice>
        ) : null}
        {!panel.level3 ? <Actions><Button onClick={onOpenAccess}>Открыть окно доступа</Button></Actions> : null}
        {panel.active ? (
          <p data-testid="automat-budget">
            <Badge tone="warn">Автомат включён</Badge>{' '}
            {`Осталось: ${automat.left ?? 'без лимита'} · шагов ${panel.stepsUsed}${s.steps === null ? '' : ` из ${s.steps}`} · Claude Code ${panel.claudeUsed}${s.claudeCalls === null ? '' : ` из ${s.claudeCalls}`} · снимков экрана ${panel.capturesUsed} из ${s.captureBudget}`}
          </p>
        ) : (
          <Notice testId="automat-off">{panel.endedWhy !== '' ? panel.endedWhy : 'Сеанс не идёт: каждое действие на компьютере спрашивает вас в окне одобрения.'}</Notice>
        )}
        {panel.active || panel.endedWhy !== '' ? <Actions><Button onClick={() => void automat.extend()}>Продлить сеанс</Button></Actions> : null}
        <Select label="Длительность сеанса" value={s.minutes === null ? 'none' : String(s.minutes)} options={limitOptions([15, 30, 60, 120, 240, 480], 'минут')} onChange={(e) => void automat.setSettings({ minutes: fromChoice(e.target.value) })} />
        <Select label="Шагов за сеанс" value={s.steps === null ? 'none' : String(s.steps)} options={limitOptions([100, 300, 1000, 3000], 'шагов')} onChange={(e) => void automat.setSettings({ steps: fromChoice(e.target.value) })} />
        <Select label="Вызовов Claude Code за сеанс" value={s.claudeCalls === null ? 'none' : String(s.claudeCalls)} options={limitOptions([0, 1, 3, 5, 10, 30], 'вызовов')} onChange={(e) => void automat.setSettings({ claudeCalls: fromChoice(e.target.value) })} />
        <Select
          label="Разрешения для Claude Code"
          hint="Как Claude Code решает, что ему можно. «Классификатор» проверяет действия сам. Папки Магнуса закрыты для него отдельным правилом."
          value={s.claudeMode}
          options={[{ value: 'auto', label: 'Классификатор (auto)' }, { value: 'acceptEdits', label: 'Только правка файлов' }, { value: 'bypassPermissions', label: 'Без проверок' }]}
          onChange={(e) => void automat.setSettings({ claudeMode: e.target.value as AutomatPanel['settings']['claudeMode'] })}
        />
      </div>
    </Section>
  );
}

function FeedBlock({ panel }: { panel: AutomatPanel }) {
  return (
    <Section title="Шаги и команды" description="Что делал Магнус: инструмент, начало команды, итог. Вывод команд и содержимое экрана здесь не хранятся." testId="automat-steps">
      {panel.steps.length === 0 ? (
        <EmptyState title="Шагов пока нет" description="Когда Магнус запустит команду или программу, это появится здесь." />
      ) : (
        <ul className="ds-list" aria-label="Шаги">
          {[...panel.steps].reverse().slice(0, 50).map((s, i) => (
            <ItemRow key={`${s.at}-${i}`} testId="automat-step" title={s.tool} meta={`${clock(s.at)}${s.summary ? ` · ${s.summary}` : ''}${s.ms !== undefined ? ` · ${Math.round(s.ms / 100) / 10} с` : ''}`} tone={DECISION[s.decision].tone} badge={DECISION[s.decision].badge} />
          ))}
        </ul>
      )}
      {panel.notes.length > 0 ? (
        <ul className="ds-list" aria-label="Заметки сеанса" data-testid="automat-notes">
          {panel.notes.slice(-10).map((n, i) => <ItemRow key={i} title={n} />)}
        </ul>
      ) : null}
    </Section>
  );
}

function ProcessBlock({ panel, automat }: { panel: AutomatPanel; automat: AutomatApi }) {
  const running = panel.processes.filter((p) => p.running);
  return (
    <Section title="Запущенные процессы" description="Фоновые команды и программы, которые запустил Магнус. «Остановить всё» завершает их вместе со всем, что они запустили." testId="automat-processes">
      {running.length === 0 ? (
        <EmptyState title="Ничего не запущено" description="Здесь будут фоновые команды и программы Магнуса." />
      ) : (
        <ul className="ds-list" aria-label="Процессы">
          {running.map((p) => (
            <ItemRow key={p.id} title={p.label} meta={`PID ${p.pid ?? 'нет'} · с ${clock(p.startedAt)}`} tone="ok" badge="работает" actions={<Button size="sm" onClick={() => void automat.stopProcess(p.id)}>Остановить</Button>} />
          ))}
        </ul>
      )}
    </Section>
  );
}

function SnapshotBlock({ panel, automat }: { panel: AutomatPanel; automat: AutomatApi }) {
  const [ask, setAsk] = useState<{ folder: string; id: string; label: string } | null>(null);
  return (
    <Section title="Снимки и откат" description="Перед первым запуском сеанса Магнус сохраняет git-снимок рабочих папок. Откат возвращает папку к снимку; новые файлы в ней будут удалены. Репозиторий внутри папки git хранит только как ссылку: его файлы снимок не вернёт." testId="automat-snapshots" actions={<Button onClick={() => void automat.snapshot()}>Сделать снимок</Button>}>
      {panel.snapshots.length === 0 ? (
        <EmptyState title="Снимков пока нет" description="Для снимков нужен установленный git." />
      ) : (
        <ul className="ds-list" aria-label="Снимки">
          {[...panel.snapshots].reverse().slice(0, 20).map((s) => (
            <ItemRow key={`${s.folder}-${s.id}`} title={s.folder} meta={`${new Date(s.at).toLocaleString('ru-RU')} · ${s.label}`} actions={<Button size="sm" onClick={() => setAsk({ folder: s.folder, id: s.id, label: s.label })}>Откатить</Button>} />
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={ask !== null}
        title={`Откатить папку ${ask?.folder ?? ''}?`}
        description="Файлы вернутся к состоянию снимка, файлы новее него будут удалены."
        confirmLabel="Откатить папку"
        onCancel={() => setAsk(null)}
        onConfirm={() => {
          if (ask) void automat.rollback(ask.folder, ask.id);
          setAsk(null);
        }}
      />
    </Section>
  );
}

function DangerBlock({ panel, automat }: { panel: AutomatPanel; automat: AutomatApi }) {
  return (
    <Section title="Опасные действия" description="Даже в «Автомате» Магнус спрашивает о них в окне на компьютере. Галочка убирает вопрос: сначала откроется одно окно с предупреждением." testId="automat-danger">
      <div className="ds-stack">
        {DANGER_CATEGORIES.map((c: DangerCategory) => (
          <Checkbox key={c} label={`${DANGER_LABEL[c]}: не спрашивать`} checked={panel.settings.noAsk.includes(c)} onChange={(e) => void automat.setNoAsk({ category: c, noAsk: e.target.checked })} />
        ))}
        <Notice>Границы, которые не отключаются: стоп-кран, папка установки и данные Магнуса, хранилище ключей и учётные данные Windows, правила этого режима, журнал, бюджет сеанса, автозапуск и обход UAC.</Notice>
      </div>
    </Section>
  );
}

function AppsBlock({ panel, automat }: { panel: AutomatPanel; automat: AutomatApi }) {
  const [name, setName] = useState('');
  const [where, setWhere] = useState('');
  const valid = name.trim() !== '' && /^[A-Za-z]:\\.*\.exe$/i.test(where.trim());
  return (
    <Section title="Программы" description="То, что Магнус может запустить по имени (launch_app). Список собран из меню «Пуск» этого компьютера; его можно поправить." testId="automat-apps" actions={<Button onClick={() => void automat.findApps()}>Найти программы</Button>}>
      <div className="ds-stack">
        {panel.apps.length === 0 ? (
          <EmptyState title="Список пуст" description="Нажмите «Найти программы», чтобы собрать его." />
        ) : (
          <ul className="ds-list" aria-label="Программы">
            {panel.apps.slice(0, 100).map((a) => (
              <ItemRow key={a.name} title={a.name} meta={a.path} actions={<Button size="sm" variant="ghost" onClick={() => void automat.setApps(panel.apps.filter((x) => x !== a))}>Убрать</Button>} />
            ))}
          </ul>
        )}
        <Input label="Название новой программы" value={name} onChange={(e) => setName(e.target.value)} />
        <Input label="Путь к её файлу .exe" hint="Например C:\Games\game.exe" value={where} onChange={(e) => setWhere(e.target.value)} />
        <Actions>
          <Button
            disabled={!valid}
            onClick={() => {
              void automat.setApps([{ name: name.trim(), path: where.trim(), custom: true }, ...panel.apps]);
              setName('');
              setWhere('');
            }}
          >
            Добавить программу
          </Button>
        </Actions>
      </div>
    </Section>
  );
}

function FoldersBlock({ panel, automat }: { panel: AutomatPanel; automat: AutomatApi }) {
  const [work, setWork] = useState(panel.settings.workDir);
  const [dirs, setDirs] = useState(panel.settings.snapshotDirs.join('\n'));
  return (
    <Section title="Папки" testId="automat-folders">
      <div className="ds-stack">
        <Input label="Рабочая папка" hint="Здесь Магнус работает по умолчанию и сам создаёт подпапки с понятными именами. Создаётся при первом использовании." value={work} onChange={(e) => setWork(e.target.value)} onBlur={() => void automat.setSettings({ workDir: work.trim() })} />
        <Textarea label="Папки для снимков" hint="По одной на строку. Рабочая папка входит всегда." value={dirs} onChange={(e) => setDirs(e.target.value)} onBlur={() => void automat.setSettings({ snapshotDirs: dirs.split('\n').map((d) => d.trim()).filter(Boolean) })} />
      </div>
    </Section>
  );
}

function AdminBlock({ panel, automat }: { panel: AutomatPanel; automat: AutomatApi }) {
  const s = panel.settings;
  return (
    <Section title="Администратор" description="Окно UAC Windows рисуется на защищённом рабочем столе: программа не может его нажать, его нажимаете вы. Если вы не нажали за отведённое время, Магнус продолжает другим способом, без прав администратора." testId="automat-admin">
      <div className="ds-stack">
        <p data-testid="automat-admin-state">{panel.elevated ? <Badge tone="danger">Магнус работает от администратора</Badge> : <Badge>Обычные права</Badge>}</p>
        {panel.installWritable === true ? <Notice tone="warn" testId="automat-install-writable">Папка установки доступна на запись обычным программам: они могут подменить файлы Магнуса и при запуске от администратора получить его права. Надёжнее версия «для всех пользователей» в Program Files (см. INSTALL.md).</Notice> : null}
        {panel.buildHardened !== true ? <Notice tone="warn" testId="automat-fuses-warning">Эта сборка Магнуса без защитных переключателей Electron (fuses: целостность архива приложения, запрет запуска как обычного Node). Пока они не включены, программа с доступом к папке установки может подменить файлы Магнуса, а при перезапуске от администратора они получат его права. Пересоберите и переустановите версию из этой ветки (INSTALL.md) или запускайте от администратора осторожно.</Notice> : null}
        {!panel.elevated ? <Actions><Button onClick={() => void automat.restartAsAdmin()}>Перезапустить Магнус от администратора</Button></Actions> : null}
        <Notice>Команда через admin_run работает отдельно: обычный Магнус не может завершить процесс с правами администратора, поэтому у таких команд короткое ожидание. Для долгих задач используйте перезапуск от администратора: тогда «Остановить всё» завершает и эти процессы.</Notice>
        <Input label="Сколько ждать окно Windows, секунд" type="number" min={30} max={300} defaultValue={s.adminWaitSec} onBlur={(e) => { const v = Number(e.target.value); if (v >= 30 && v <= 300) void automat.setSettings({ adminWaitSec: v }); }} />
        <Input label="После отказа не спрашивать снова, минут" type="number" min={1} max={240} defaultValue={s.adminRetryMin} onBlur={(e) => { const v = Number(e.target.value); if (v >= 1 && v <= 240) void automat.setSettings({ adminRetryMin: v }); }} />
        <Switch label="Разрешить браузер Магнуса в режиме администратора" hint="По умолчанию выключено: страницы из интернета не должны открываться в программе с такими правами." warn={s.browserWhenAdmin ? 'Включено: браузер работает с правами администратора. Это опасно.' : null} checked={s.browserWhenAdmin} onChange={(v) => void automat.setSettings({ browserWhenAdmin: v })} />
      </div>
    </Section>
  );
}
