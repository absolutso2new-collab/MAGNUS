import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { MagnusBridge } from '../shared/chat.js';
import { buildGauge } from '../shared/context-gauge.js';
import { BridgeContext } from './bridge-context.js';
import { Composer } from './components/Composer.js';
import { CompactHint } from './components/CompactHint.js';
import { AutoHint } from './components/AutoHint.js';
import { looksLikeComputerAction } from '../shared/promise-text.js';
import { ModelSelector } from './components/ModelSelector.js';
import { StepsFeed } from './components/StepsFeed.js';
import { useModelSet } from './useModelSet.js';
import { useLocalModel } from './useLocalModel.js';
import { LogsScreen } from './components/LogsScreen.js';
import { HelpScreen } from './components/HelpScreen.js';
import { EmptyChat } from './components/EmptyChat.js';
import { NoModelScreen } from './components/NoModelScreen.js';
import { BrowserScreen } from './components/BrowserScreen.js';
import { AutomatScreen } from './components/AutomatScreen.js';
import { useAutomat, type AutomatApi } from './useAutomat.js';
import { McpScreen } from './components/McpScreen.js';
import { MemoryScreen } from './components/MemoryScreen.js';
import { ModelsScreen } from './components/ModelsScreen.js';
import { MessageCard } from './components/MessageCard.js';
import { SettingsScreen, type SettingsTab } from './components/SettingsScreen.js';
import { Sidebar, type ScreenId } from './components/Sidebar.js';
import { StatusPanel } from './components/StatusPanel.js';
import { useTools } from './useTools.js';
import { useNoteCount } from './useNoteCount.js';
import { TopBar } from './components/TopBar.js';
import type { Limits } from '../../security/limits.js';
import { useAccess } from './useAccess.js';
import { useChat, type Usage } from './useChat.js';
import { useKill } from './useKill.js';
import { useLimits } from './useLimits.js';
import { usePermissions } from './usePermissions.js';
import { useVoice } from './useVoice.js';
import { applyAppearance, loadAppearance } from './appearance.js';
import { isNearBottom } from './scroll-logic.js';
import { VoiceConsent } from './components/VoiceConsent.js';
import { VoiceIndicator } from './components/VoiceIndicator.js';
import { Welcome } from './components/Welcome.js';
import { Actions, Button, Icon, Notice, usePresence } from './components/ui/index.js';
import { nextStepFor, noModelFor } from './next-step.js';
import { markWelcomeSeen, welcomeSeen } from './welcome.js';

const num = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
function usageText(u: Usage, l: Limits | undefined): string {
  const of = (v: number | undefined) => (v === undefined ? '' : ` из ${num(v)}`);
  return `Шагов агента: ${u.steps}${of(l?.steps)} · Токенов: ${num(u.tokens)}${of(l?.tokens)} · Время: ${Math.round(u.elapsedMs / 1000)} с${l ? ` из ${Math.round(l.totalMs / 1000)} с` : ''}`;
}

/** The provider and model of the last answer that has them (the real ones from the record), or undefined. */
function lastModel(messages: ChatState['messages']): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role === 'assistant' && m.provider) return m.model ? `${m.provider} · ${m.model}` : m.provider;
  }
  return undefined;
}

type ChatState = ReturnType<typeof useChat>;
type LimitsState = ReturnType<typeof useLimits>;
type PermsState = ReturnType<typeof usePermissions>;
type VoiceApi = ReturnType<typeof useVoice>;
type ModelSetApi = ReturnType<typeof useModelSet>;

const NEAR_BOTTOM = 96;

/** The chat screen: the thread (a centred column), the "down" button, and the dock with the input. The title and the model are in the top bar. */
function ChatScreen({ bridge, chat, limits, perms, voice, models, automat, onGo, currentLocal, onModelConnected }: { bridge: MagnusBridge; chat: ChatState; limits: LimitsState; perms: PermsState; voice: VoiceApi; models: ModelSetApi; automat: AutomatApi; onGo: (id: ScreenId) => void; currentLocal: string; onModelConnected: () => void }) {
  const { messages, streaming, state, tool, steps, comments, usage, error, privateMode, send, stop } = chat;
  const gauge = useMemo(() => buildGauge({ messages, measured: chat.context }), [messages, chat.context]);
  const [hintOff, setHintOff] = useState(false);
  useEffect(() => setHintOff(false), [chat.epoch]);
  const lastMessage = messages[messages.length - 1];
  const lastUser = [...messages].reverse().find((m) => m.role === 'user');
  const threadRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const stick = useRef(true); // the owner is at the bottom: new text follows
  const [away, setAway] = useState(false); // scrolled up: show the "down" button
  const [draft, setDraft] = useState('');
  // a quick action only puts text into the input (after what is already written) and moves the cursor there
  const pick = (text: string) => {
    setDraft((d) => (d.trim() === '' ? text : `${d}\n${text}`));
    inputRef.current?.focus();
  };

  const toBottom = useCallback(() => {
    const el = threadRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    stick.current = true;
    setAway(false);
  }, []);

  const onScroll = () => {
    const el = threadRef.current;
    if (!el) return;
    const near = isNearBottom(el, NEAR_BOTTOM);
    stick.current = near;
    setAway(!near);
  };

  const last = messages[messages.length - 1];
  // my own message always brings the view down; other text follows only while the owner is at the bottom
  useLayoutEffect(() => {
    if (last?.role === 'user') toBottom();
  }, [last?.id, last?.role, toBottom]);
  useLayoutEffect(() => {
    if (stick.current) toBottom();
  }, [messages, streaming, tool, state.phase, toBottom]);

  // the window may change size (the input grows, a banner appears): stay at the bottom if we were there
  useEffect(() => {
    const el = threadRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, []);

  const working = state.phase === 'thinking' || state.phase === 'awaiting_approval';
  const empty = messages.length === 0 && !streaming;
  const next = nextStepFor(limits.panel?.providers);
  const noModel = noModelFor(limits.panel?.providers);
  const auto = automat.canAuto ? { on: automat.auto, busy: automat.autoBusy, disabled: state.phase === 'stopped', onChange: (on: boolean) => void automat.setAuto(on) } : undefined;

  return (
    <section className="chat" aria-label="Чат">
      <div className="thread" ref={threadRef} onScroll={onScroll}>
        <div className="thread__col" role="log" aria-live="polite">
          {empty && noModel ? <NoModelScreen bridge={bridge} currentLocal={currentLocal} onConnected={onModelConnected} /> : empty ? <EmptyChat onPick={pick} auto={auto} /> : null}
          {messages.map((m, i) => (
            <MessageCard key={m.id} message={m} canRemember={state.phase === 'idle'} last={i === messages.length - 1 && !streaming} autoOn={auto?.on === true} onRetry={i === messages.length - 1 && !streaming && state.phase === 'idle' && lastUser ? () => void send(lastUser.text, privateMode === true, [], { full: true }) : undefined} />
          ))}
          {streaming && streaming.text !== '' ? (
            <MessageCard live message={{ role: 'assistant', text: streaming.text, private: state.private, status: 'ok' }} />
          ) : null}
          {working ? <StepsFeed steps={steps} comments={comments} phase={state.phase} onStop={() => { voice.stopSpeaking(); void stop(); }} /> : null}
        </div>
      </div>
      <footer className="dock">
        {away ? (
          <button type="button" className="scrolldown" data-testid="scroll-down" aria-label="Вниз, к последнему сообщению" title="Вниз, к последнему сообщению" onClick={toBottom}>
            <svg className="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path d="M12 5v14 M5 12l7 7 7-7" />
            </svg>
          </button>
        ) : null}
        <div className="dock__col">
          {usage ? <p className="usage" data-testid="usage" title="Шаг агента — один обмен с моделью: подумать или вызвать инструмент. Токены — единицы текста, за которые платят облачные модели. Справа от «из» стоит предел одного запуска; дойдя до него, запуск остановится.">{usageText(usage, limits.panel?.current)}</p> : null}
          {next ? (
            <div className="nextstep" role="status" data-testid="next-step">
              <Icon name="info" />
              <span className="nextstep__text">
                <strong className="nextstep__title">{next.title}</strong>
                <span>{next.text}</span>
              </span>
              <Button variant="primary" onClick={() => onGo(next.target)}>{next.action}</Button>
            </div>
          ) : null}
          {voice.state.speakHint && !voice.state.speakAnswers ? (
            <div className="nextstep" role="status" data-testid="speak-hint">
              <Icon name="info" />
              <span className="nextstep__text">
                <strong className="nextstep__title">Озвучка выключена</strong>
                <span>Ответы приходят текстом. Включить озвучку?</span>
              </span>
              <Button variant="secondary" onClick={() => { void voice.ackHint(); }}>Не сейчас</Button>
              <Button variant="primary" onClick={() => { void voice.setSettings({ speakAnswers: true }); void voice.ackHint(); }}>Включить</Button>
            </div>
          ) : null}
          {state.phase === 'awaiting_approval' ? (
            <div className="banner banner--warn" role="status">
              <span>Агент ждёт вашего решения в окне одобрения. Решить можно только там.</span>
              <button type="button" className="btn" onClick={() => void bridge.showApprovals()}>
                Показать окно одобрения
              </button>
            </div>
          ) : null}
          {error ? <p className="banner banner--danger" role="alert">{error}</p> : null}
          {auto && automat.error ? <p className="banner banner--danger" role="alert" data-testid="auto-error">{automat.error}</p> : null}
          {auto && !auto.on && !streaming && state.phase === 'idle' && lastMessage?.role === 'assistant' && lastMessage.status === 'ok' && (lastMessage.tools === undefined || lastMessage.tools.length === 0) && lastUser && looksLikeComputerAction(lastUser.text) ? (
            <AutoHint busy={auto.busy} onEnable={() => void automat.setAuto(true).then(() => send(lastUser.text, privateMode === true))} />
          ) : null}
          <CompactHint gauge={gauge} canAct={state.phase === 'idle' && messages.length >= 2 && !hintOff} onCompact={() => void send('/compact', privateMode === true)} onDismiss={() => setHintOff(true)} />
          <Composer gauge={gauge} auto={auto} state={state} privateMode={privateMode} onPrivateChange={(v) => void chat.setPrivateMode(v)} perms={perms.state} permsError={perms.error} value={draft} onChange={setDraft} inputRef={inputRef} onSetPerm={(k, v) => void perms.set(k, v)} onSend={send} automatOn={automat.panel?.active === true} onAutomat={(on) => { if (on) { void automat.start(); if (automat.panel?.level3 === false) onGo('automat'); } else void automat.stop(); }} modelSlot={<ModelSelector state={models.state} rows={limits.panel?.providers ?? []} privateMode={privateMode} onSave={models.save} />} />
        </div>
      </footer>
    </section>
  );
}

function Shell({ bridge }: { bridge: MagnusBridge }) {
  const chat = useChat(bridge);
  const perms = usePermissions(bridge);
  const limits = useLimits(bridge);
  const kill = useKill(bridge);
  const access = useAccess(bridge);
  const automat = useAutomat(bridge);
  const [screen, setScreen] = useState<ScreenId>('chat');
  // the microphone and the speech live here; the microphone listens only while the "Чат" tab is shown (and the window is visible)
  const voice = useVoice(bridge, chat.state, undefined, screen === 'chat');
  const tools = useTools(bridge);
  const modelSet = useModelSet(bridge, chat.epoch);
  const localModel = useLocalModel(bridge);
  const refreshLocal = localModel.refresh;
  const providerRows = limits.panel?.providers;
  useEffect(() => {
    void refreshLocal();
  }, [providerRows, refreshLocal]);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('voice');
  const [welcomeOpen, setWelcomeOpen] = useState(() => !welcomeSeen());
  const closeWelcome = () => {
    markWelcomeSeen();
    setWelcomeOpen(false);
  };
  const [panelOpen, setPanelOpen] = useState(false); // the right panel is closed until the owner opens it
  const panelPresence = usePresence(panelOpen);
  const notes = useNoteCount(bridge, screen);
  const appStopped = kill.state?.stopped === true || chat.state.phase === 'stopped';
  const onChat = screen === 'chat';
  const hasMessages = chat.messages.length > 0 || chat.streaming !== null;

  // the owner's text size and motion choices (Настройки → Внешний вид), applied to the page as data attributes
  useEffect(() => applyAppearance(loadAppearance()), []);

  return (
    <div className={automat.canAuto && automat.auto ? 'app app--auto' : 'app'}>
      <TopBar
        state={chat.state}
        access={access}
        automat={automat}
        onKillAll={() => void kill.killAll()}
        voiceSlot={<VoiceIndicator voice={voice} appStopped={appStopped} onOpenVoiceSettings={() => { setSettingsTab('voice'); setScreen('settings'); }} />}
        model={onChat ? lastModel(chat.messages) : undefined}
        chat={onChat}
        title={onChat && !hasMessages ? 'Новый диалог' : undefined}
        onNewDialog={onChat && hasMessages ? () => void chat.newDialog() : undefined}
        newDialogDisabled={chat.state.phase !== 'idle'}
        panelOpen={panelOpen}
        onTogglePanel={onChat ? () => setPanelOpen((o) => !o) : undefined}
      />
      <Welcome open={welcomeOpen} onClose={closeWelcome} />
      <VoiceConsent voice={voice} />
      <Sidebar current={screen} onSelect={setScreen} info={{ notes }} />
      <div className="app__main">
        {voice.state.migrationNotice ? (
          <div className="ds-stack" data-testid="voice-migration">
            <Notice tone="info" live testId="voice-migration-notice">{voice.state.migrationNotice}</Notice>
            <Actions>
              <Button variant="secondary" onClick={() => { void voice.ackMigration(); }}>Понятно</Button>
              <Button variant="primary" onClick={() => { void voice.ackMigration(); setSettingsTab('voice'); setScreen('settings'); }}>Открыть настройки голоса</Button>
            </Actions>
          </div>
        ) : null}
        {automat.uacLeft !== null ? (
          <div className="banner banner--warn" data-testid="uac-banner" role="status">
            <span>{`Нужно подтвердить окно Windows (UAC) · осталось ${automat.uacLeft}. Его нажимаете вы: программа не может нажать его сама.`}</span>
          </div>
        ) : null}
        {kill.state?.stopped ? (
          <div className="banner banner--danger" data-testid="stopped-banner" role="status">
            <span>
              Приложение остановлено. Текущая задача отменена и не возобновится, ожидавшие запросы отклонены. Запись выключена: включите её снова вручную, когда она понадобится.
            </span>
            <button type="button" className="btn btn--primary" onClick={() => void kill.resume()}>
              Продолжить
            </button>
          </div>
        ) : null}
        {kill.state?.hotkey === 'unavailable' ? (
          <div className="banner banner--warn" data-testid="hotkey-banner" role="status">
            <span>
              Горячая клавиша аварийной остановки Ctrl+Alt+Shift+K не зарегистрирована (возможно, её заняла другая программа). Запись заблокирована, пока клавиша не заработает. Остановить всё можно кнопкой или из меню в трее.
            </span>
            <button type="button" className="btn" onClick={() => void kill.retryHotkey()}>
              Повторить
            </button>
            <button type="button" className="btn" onClick={() => void kill.continueWithoutHotkey()}>
              Продолжить без клавиши
            </button>
          </div>
        ) : null}
        {kill.error ? <p className="banner banner--danger" role="alert">{kill.error}</p> : null}
        <div className="app__screen" key={screen}>
          {screen === 'chat' ? (
            <div className="app__split">
              <ChatScreen bridge={bridge} chat={chat} limits={limits} perms={perms} voice={voice} models={modelSet} automat={automat} onGo={setScreen} currentLocal={localModel.info?.current ?? ''} onModelConnected={() => void localModel.refresh()} />
              {panelPresence.mounted ? <StatusPanel closing={panelPresence.closing} state={chat.state} privateMode={chat.privateMode} perms={perms.state} tools={tools} providers={limits.panel?.providers ?? null} access={access} model={lastModel(chat.messages)} onClose={() => setPanelOpen(false)} /> : null}
            </div>
          ) : screen === 'settings' ? (
            <SettingsScreen perms={perms.state} limits={limits} access={access} voice={voice} tab={settingsTab} onTab={setSettingsTab} onOpenModels={() => setScreen('models')} modelSet={modelSet} localModel={localModel} />
          ) : screen === 'models' ? (
            <ModelsScreen bridge={bridge} limits={limits} />
          ) : screen === 'mcp' ? (
            <McpScreen bridge={bridge} />
          ) : screen === 'browser' ? (
            <BrowserScreen bridge={bridge} />
          ) : screen === 'automat' ? (
            <AutomatScreen bridge={bridge} automat={automat} onOpenAccess={access.open} />
          ) : screen === 'memory' ? (
            <MemoryScreen bridge={bridge} />
          ) : screen === 'help' ? (
            <HelpScreen onShowWelcome={() => setWelcomeOpen(true)} />
          ) : (
            <LogsScreen bridge={bridge} />
          )}
        </div>
      </div>
    </div>
  );
}

export function App({ bridge }: { bridge: MagnusBridge | undefined }) {
  if (!bridge) {
    return (
      <div className="shell">
        <p className="banner banner--danger" role="alert">Мост к приложению не найден. Запустите приложение через npm run app:start.</p>
      </div>
    );
  }
  return (
    <BridgeContext.Provider value={bridge}>
      <Shell bridge={bridge} />
    </BridgeContext.Provider>
  );
}
