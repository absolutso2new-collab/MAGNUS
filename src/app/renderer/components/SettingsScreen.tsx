import { useState } from 'react';
import type { PermissionKey, PermissionsState } from '../../../security/permission-settings.js';
import { loadAppearance, applyAppearance, saveAppearance, type Appearance } from '../appearance.js';
import { PERMISSION_LABEL } from '../texts.js';
import type { useAccess } from '../useAccess.js';
import type { useLimits } from '../useLimits.js';
import { AutostartCard } from './AutostartCard.js';
import type { useVoice } from '../useVoice.js';
import { VoiceCard } from './VoiceCard.js';
import { LimitsPanel } from './LimitsPanel.js';
import { Level3Settings } from './Level3Settings.js';
import { DefaultModelSet } from './DefaultModelSet.js';
import { LocalModelCard } from './LocalModelCard.js';
import { LocalVisionModelCard } from './LocalVisionModelCard.js';
import type { useLocalVisionModel } from '../useLocalVisionModel.js';
import type { useLocalModel } from '../useLocalModel.js';
import type { useModelSet } from '../useModelSet.js';
import { searchSettings, type SettingsTabId } from '../settings-index.js';
import { Actions, Button, ErrorState, Icon, ItemRow, Notice, Section, Segmented, Setting, Switch, Tabs } from './ui/index.js';

const RIGHTS: readonly PermissionKey[] = ['read', 'write', 'cloud'];

export type SettingsTab = SettingsTabId;

const TABS: ReadonlyArray<{ id: SettingsTab; label: string }> = [
  { id: 'voice', label: 'Голос' },
  { id: 'security', label: 'Безопасность' },
  { id: 'models', label: 'Модели' },
  { id: 'look', label: 'Внешний вид' },
  { id: 'limits', label: 'Лимиты запуска' },
];

interface Props {
  perms: PermissionsState | null;
  limits: ReturnType<typeof useLimits>;
  access: ReturnType<typeof useAccess>;
  /** The one voice hook of the app (the microphone is held there, not here). */
  voice?: ReturnType<typeof useVoice>;
  /** The open group (the app keeps it, so the voice pill can open "Голос"). Without it the screen keeps its own. */
  tab?: SettingsTab;
  onTab?: (tab: SettingsTab) => void;
  /** Opens the screen "Модели и ключи". */
  onOpenModels?: () => void;
  /** The choice of models (the default is set here). */
  modelSet?: ReturnType<typeof useModelSet>;
  /** The local model (the installed ones come from Ollama). */
  localModel?: ReturnType<typeof useLocalModel>;
  localVisionModel?: ReturnType<typeof useLocalVisionModel>;
}

const LEVEL_TEXT = {
  1: 'Только папка sandbox (и чтение docs).',
  2: 'Плюс папки, которые вы выбрали в окне доступа.',
  3: 'Все диски и папки компьютера, кроме границ Магнуса и хранилища ключей, на выбранное время.',
} as const;

const SCALES: ReadonlyArray<{ id: Appearance['scale']; label: string }> = [
  { id: 'md', label: 'Обычный' },
  { id: 'lg', label: 'Крупнее' },
  { id: 'xl', label: 'Ещё крупнее' },
];

/** Настройки → Внешний вид: text size and motion. Kept in this window only; no file, no key, nothing is sent. */
function LookCard() {
  const [look, setLook] = useState<Appearance>(() => loadAppearance());
  const change = (patch: Partial<Appearance>) => {
    const next = { ...look, ...patch };
    setLook(next);
    applyAppearance(next);
    saveAppearance(next);
  };
  return (
    <Section title="Внешний вид" description="Тема тёмная. Здесь размер текста и анимации. Это хранится только в этом окне и ничего никуда не отправляет." testId="settings-look">
      <Setting label="Размер текста" hint="Меняет шрифты во всём окне.">
        <Segmented radio label="Размер текста" value={look.scale} options={SCALES.map((x) => ({ value: x.id, label: x.label }))} onChange={(v) => change({ scale: v })} />
      </Setting>
      <Switch
        label="Меньше анимации"
        hint="Выключает плавные переходы и мигание. Если в Windows уже включено «Показывать анимацию: выкл.», это учитывается само."
        checked={look.motion === 'reduced'}
        onChange={(on) => change({ motion: on ? 'reduced' : 'system' })}
      />
    </Section>
  );
}

/**
 * The settings screen in five groups: Голос, Безопасность, Модели, Внешний вид, Лимиты запуска, with a search over all of them. The three switches (Чтение, Запись, Облако) stay
 * in the chat input (always in sight); here they are explained, so there is never a second switch for the same right.
 * Nothing here can raise the access level.
 */
export function SettingsScreen({ perms, limits, access, voice, tab, onTab, onOpenModels, modelSet, localModel, localVisionModel }: Props) {
  const [own, setOwn] = useState<SettingsTab>('voice');
  const [query, setQuery] = useState('');
  const found = searchSettings(query);
  const current = tab ?? own;
  const pick = (t: SettingsTab) => (onTab ? onTab(t) : setOwn(t));
  return (
    <div className="settings">
      <header className="page__head">
        <h2 className="settings__title">Настройки</h2>
        <div className="settings__search">
          <label className="ds-field__label" htmlFor="settings-search">Найти настройку</label>
          <div className="settings__searchbox">
            <Icon name="search" size="sm" />
            <input id="settings-search" type="search" className="ds-input settings__searchinput" placeholder="Например: микрофон, ключ, шрифт" value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off" />
            {query !== '' ? <Button size="sm" variant="ghost" onClick={() => setQuery('')}>Очистить</Button> : null}
          </div>
          {query.trim() !== '' ? (
            found.length > 0 ? (
              <ul className="settings__results" aria-label="Найденные настройки">
                {found.map((e) => (
                  <li key={e.title}>
                    <button type="button" className="settings__result" onClick={() => { pick(e.tab); setQuery(''); }}>
                      <span className="settings__resulttitle">{e.title}</span>
                      <span className="settings__resulttab">{`Вкладка «${TABS.find((t) => t.id === e.tab)?.label ?? ''}»`}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="settings__hint" role="status">Ничего не найдено. Попробуйте другое слово, например «голос» или «ключ».</p>
            )
          ) : null}
        </div>
      </header>
      <Tabs items={TABS} value={current} onChange={pick} label="Группы настроек" idPrefix="tab" />
      <div className="settings__panel" role="tabpanel" id="tab-panel" aria-labelledby={`tab-${current}`} tabIndex={-1}>
        {current === 'voice' ? (voice ? <VoiceCard voice={voice} /> : <ErrorState title="Нет данных о голосе" reason="Голосовой модуль не ответил: нет данных." fix="Закройте настройки и откройте снова." />) : null}

        {current === 'security' ? (
          <>
            <Section title="Права агента" description="Три права видны под полем ввода в чате. Здесь они объяснены; второго переключателя для того же права нет." testId="settings-rights">
              <ul className="ds-list">
                {RIGHTS.map((key) => {
                  const p = perms?.[key];
                  return (
                    <ItemRow
                      key={key}
                      testId={`right-${key}`}
                      title={PERMISSION_LABEL[key].name}
                      meta={
                        <>
                          {PERMISSION_LABEL[key].hint}
                          {p?.locked && p.reason ? <span className="ds-item__warn"> {p.reason}</span> : null}
                        </>
                      }
                      tone={p?.value ? 'ok' : 'neutral'}
                      badge={p === undefined ? 'нет данных' : p.value ? 'включено' : 'выключено'}
                    />
                  );
                })}
              </ul>
              <Notice>Переключатели Чтение, Запись и Облако находятся под полем ввода в чате. Любая запись всё равно требует вашего одобрения в отдельном окне.</Notice>
            </Section>

            <Section
              title="Приватно"
              description="Приватный запрос обрабатывает только локальная модель (Ollama): в облако он не уходит, а его вопрос и ответ не попадают в облачный контекст. Режим «Приватно» выбирается под полем ввода, справа от переключателей."
              testId="settings-private"
            />

            <Section title="Доступ к файлам" testId="settings-access">
              {access.state ? (
                <>
                  <p className="settings__text">
                    {`Сейчас уровень ${access.state.level}. ${LEVEL_TEXT[access.state.level]}`}
                    {access.state.level === 2 ? ` Папок: ${access.state.folders.length}.` : ''}
                    {access.state.level === 3 && access.left !== null ? ` Осталось ${access.left}.` : ''}
                    {access.state.level === 3 && access.state.unlimited ? ' Без лимита времени.' : ''}
                  </p>
                  <Actions>
                    <Button variant="primary" onClick={access.open}>Открыть окно доступа</Button>
                    {access.state.level > 1 ? <Button onClick={access.stop}>{`Выключить доступ уровня ${access.state.level}`}</Button> : null}
                  </Actions>
                  <Notice>Уровни 2 и 3 включаются только в окне доступа, отдельным подтверждением. Здесь уровень можно только посмотреть и выключить.</Notice>
                  <Level3Settings state={access.state} onSave={access.saveSettings} />
                </>
              ) : (
                <ErrorState title="Нет данных об уровне доступа" reason="Магнус не ответил на запрос об уровне доступа: нет данных." fix="Закройте настройки и откройте снова." />
              )}
            </Section>
          </>
        ) : null}

        {current === 'models' ? (
          <Section
            title="Модели"
            description="Какие модели отвечают и в каком порядке, ключи и проверка связи собраны в одном разделе меню."
            testId="settings-models"
            actions={onOpenModels ? <Button variant="primary" onClick={onOpenModels}>Открыть «Модели и ключи»</Button> : null}
          >
            {modelSet ? <DefaultModelSet state={modelSet.state} onSave={modelSet.save} /> : null}
            {localModel ? <LocalModelCard info={localModel.info} error={localModel.error} onChoose={(m) => void localModel.choose(m)} onRefresh={() => void localModel.refresh()} /> : <Notice tone="warn">Локальные модели медленнее и чаще ошибаются в сложных задачах.</Notice>}
            {localVisionModel ? <LocalVisionModelCard info={localVisionModel.info} error={localVisionModel.error} onChoose={(m) => void localVisionModel.choose(m)} onRefresh={() => void localVisionModel.refresh()} /> : null}
          </Section>
        ) : null}

        {current === 'limits' ? (
          <Section title="Лимиты запуска" description="Порядок моделей, ключи и проверка связи находятся в разделе «Модели и ключи» в меню слева." testId="settings-limits">
            <LimitsPanel part="limits" panel={limits.panel} error={limits.error} onSave={limits.save} />
          </Section>
        ) : null}

        {current === 'look' ? (
          <>
            <LookCard />
            <AutostartCard />
          </>
        ) : null}
      </div>
    </div>
  );
}
