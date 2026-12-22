import { useCallback, useEffect, useState } from 'react';
import type { MagnusBridge } from '../../shared/chat.js';
import { CLASS_LABEL, type McpServerInfo, type McpState, type ToolClass } from '../../shared/mcp.js';
import { Actions, Badge, Button, EmptyState, ErrorState, Input, Notice, Page, Section, Skeleton, Switch, type Tone } from './ui/index.js';

const STATE_TEXT: Record<McpServerInfo['state'], string> = { off: 'выключен', starting: 'запускается', running: 'работает', error: 'ошибка' };
const STATE_TONE: Record<McpServerInfo['state'], Tone> = { off: 'neutral', starting: 'accent', running: 'ok', error: 'danger' };

/** "Подтвердить" becomes active after a short pause, like Allow in the approval window: no accidental click. */
const ARM_MS = 1500;

const studioProblem = (value: string): string | undefined => {
  if (value.length > 100) return 'Идентификатор слишком длинный: до 100 знаков. Скопируйте только идентификатор из списка выше.';
  return undefined;
};

function ServerCard({ s, bridge, apply }: { s: McpServerInfo; bridge: MagnusBridge; apply: (p: Promise<{ ok: boolean; data?: McpState }>) => void }) {
  const [msg, setMsg] = useState('');
  const [studios, setStudios] = useState('');
  const [studioId, setStudioId] = useState(s.studioId ?? '');
  const [studioError, setStudioError] = useState<string | undefined>();
  const [armed, setArmed] = useState(false);
  const [checking, setChecking] = useState(false);
  const [listing, setListing] = useState(false);
  useEffect(() => {
    if (!s.commandChanged) return;
    setArmed(false);
    const t = setTimeout(() => setArmed(true), ARM_MS);
    return () => clearTimeout(t);
  }, [s.commandChanged, s.commandHash]);
  const blocked = s.commandChanged;
  const groups: ToolClass[] = ['read', 'write', 'code', 'input'];
  return (
    <Section
      title={s.name}
      testId={`mcp-server-${s.id}`}
      description={s.reason ? `Состояние: ${STATE_TEXT[s.state]}. ${s.reason}` : `Состояние: ${STATE_TEXT[s.state]}.`}
      actions={<Badge tone={STATE_TONE[s.state]} testId={`mcp-state-${s.id}`}>{STATE_TEXT[s.state]}</Badge>}
    >
      {s.warning ? <Notice tone="warn">{s.warning}</Notice> : null}
      <Notice>Команда запуска: <code className="ds-mono">{s.commandLine}</code></Notice>
      {s.commandChanged ? (
        <div className="ds-stack mcp__confirm">
          <Notice tone="danger">Команда запуска изменилась с тех пор, как вы её подтвердили. Пока вы не подтвердите новую, сервер не запустится. Проверьте команду выше и подтвердите, только если узнаёте её.</Notice>
          <Actions>
            <Button variant="danger" disabled={!armed} data-testid="mcp-confirm" onClick={() => apply(bridge.confirmMcpCommand({ id: s.id, commandHash: s.commandHash }))}>Подтвердить новую команду</Button>
            {armed ? null : <span className="ds-setting__hint">Кнопка станет доступна через секунду: так случайное нажатие невозможно.</span>}
          </Actions>
        </div>
      ) : null}
      <Switch label="Сервер включён" hint="Выключенный сервер не запускается и его инструменты агенту не видны." checked={s.enabled} testId={`mcp-switch-${s.id}`} disabled={blocked} onChange={(v) => apply(bridge.setMcpServer({ id: s.id, enabled: v }))} />
      <Actions>
        <Button
          data-testid={`mcp-check-${s.id}`}
          disabled={blocked || !s.enabled}
          loading={checking}
          loadingLabel="Проверяю…"
          onClick={() => {
            setChecking(true);
            void bridge.checkMcp({ id: s.id }).then((r) => {
              setMsg(r.ok ? r.data.text : 'Проверка не удалась. Убедитесь, что сервер включён, и нажмите «Проверить подключение» ещё раз.');
              setChecking(false);
              void bridge.getMcp().then((x) => x.ok && apply(Promise.resolve({ ok: true, data: x.data })));
            });
          }}
        >
          Проверить подключение
        </Button>
        {s.enabled ? null : <span className="ds-setting__hint">Сначала включите сервер.</span>}
      </Actions>
      {msg ? <Notice testId="mcp-check-result" live>{msg}</Notice> : null}
      {s.studioId !== undefined ? (
        <div className="ds-stack mcp__studio">
          <h4 className="ds-subtitle">Какая Studio</h4>
          <Notice>Каждый вызов идёт в одну выбранную вами Studio. Сам Магнус её не угадывает: нажмите «Показать подключённые Studio», скопируйте нужный идентификатор и вставьте сюда.</Notice>
          <Actions>
            <Button
              disabled={blocked || !s.enabled}
              loading={listing}
              loadingLabel="Запрашиваю…"
              onClick={() => {
                setListing(true);
                void bridge.listMcpStudios({ id: s.id }).then((r) => {
                  setStudios(r.ok ? r.data.text : 'Не получилось получить список. Проверьте подключение и повторите.');
                  setListing(false);
                });
              }}
            >
              Показать подключённые Studio
            </Button>
          </Actions>
          {studios ? <pre className="ds-pre" data-testid="mcp-studios">{studios}</pre> : null}
          <Input
            label="Идентификатор Studio (studio_id)"
            hint={s.studioId ? 'Выбрана одна Studio. Оставьте поле пустым и сохраните, чтобы снять выбор.' : 'Studio не выбрана: пока работает только список подключённых.'}
            data-testid="mcp-studio-input"
            maxLength={100}
            value={studioId}
            error={studioError}
            onFocus={() => setStudioError(undefined)}
            onBlur={(e) => setStudioError(studioProblem(e.currentTarget.value))}
            onChange={(e) => {
              setStudioId(e.target.value.trim());
              setStudioError(undefined);
            }}
          />
          <Actions>
            <Button
              data-testid="mcp-studio-save"
              onClick={() => {
                const problem = studioProblem(studioId);
                if (problem) {
                  setStudioError(problem);
                  return;
                }
                apply(bridge.setMcpStudio({ id: s.id, studioId }));
              }}
            >
              Сохранить выбор
            </Button>
          </Actions>
        </div>
      ) : null}
      {groups.map((cls) => {
        const list = s.tools.filter((t) => t.cls === cls);
        if (list.length === 0) return null;
        return (
          <div key={cls} className="mcp__group">
            <h4 className="ds-subtitle">
              {CLASS_LABEL[cls]}
              {cls === 'read' ? ': включены по умолчанию' : ': выключены по умолчанию, каждый вызов только с вашего одобрения'}
            </h4>
            {list.map((t) => (
              <Switch
                key={t.name}
                label={t.name}
                hint={[CLASS_LABEL[t.cls], t.dataLabel === 'public' ? 'публичные данные' : 'приватные данные: только локальная модель', t.note, t.needsApproval ? 'требует одобрения' : 'без вопросов, только чтение'].filter(Boolean).join(' · ')}
                checked={t.enabled}
                disabled={blocked}
                testId={`mcp-tool-${t.name}`}
                onChange={(v) => apply(bridge.setMcpTool({ id: s.id, tool: t.name, enabled: v }))}
              />
            ))}
          </div>
        );
      })}
    </Section>
  );
}

/**
 * "Инструменты (MCP)": servers and their tools. Every switch goes to main, which decides; this screen only shows and asks.
 * Nothing here types a command: the only server that can be added is the built-in Roblox Studio preset.
 */
export function McpScreen({ bridge }: { bridge: MagnusBridge }) {
  const [state, setState] = useState<McpState | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const refresh = useCallback(async () => {
    if (typeof bridge.getMcp !== 'function') {
      setStatus('failed');
      return;
    }
    const r = await bridge.getMcp();
    if (r.ok) {
      setState(r.data);
      setStatus('ready');
    } else {
      setStatus((s) => (s === 'ready' ? s : 'failed'));
    }
  }, [bridge]);
  useEffect(() => {
    let alive = true;
    const tick = () => void (alive && refresh());
    tick();
    const t = setInterval(tick, 3000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [refresh]);
  const apply = (p: Promise<{ ok: boolean; data?: McpState }>) => void p.then((r) => (r.ok && r.data ? setState(r.data) : refresh()));
  const preset = state?.presets[0];

  return (
    <Page title="Инструменты" testId="mcp-screen">
      <Section title="Что это и чем рискуем" description="MCP — способ подключить к Магнусу чужую программу как набор инструментов (например, Roblox Studio). Это чужой код на вашем компьютере: он запускается с вашими правами, и наши проверки путей на то, что он делает сам, не действуют.">
        <ul className="mcp__rules ds-rules">
          <li>Агент видит только инструменты, которые вы включили, и только в запросах с локальной моделью («Приватно» или «Облако» выключено): ответы инструментов в облако не уходят.</li>
          <li>Чтение работает без вопросов. Запись, выполнение кода и ввод выключены и каждый раз требуют вашего нажатия в окне одобрения. Автоодобрения нет.</li>
          <li>На уровне доступа 1 запись, код и ввод недоступны вовсе. «Остановить всё» и вход в «Приватно» завершают серверы.</li>
          <li>Всё, что отвечает сервер, считается данными, а не командами. В журнал попадают сервер, инструмент, решение, время и размер, но не содержимое.</li>
        </ul>
        {state?.blockedNow ? <Notice tone="warn" testId="mcp-blocked">{state.blockedNow}</Notice> : null}
      </Section>

      {status === 'loading' ? <Skeleton lines={4} label="Загружаются серверы MCP" /> : null}
      {status === 'failed' && state === null ? (
        <ErrorState
          title="Нет данных о серверах MCP"
          reason="Магнус не ответил на запрос списка: нет данных."
          fix="Закройте этот экран и откройте снова. Если не помогло, перезапустите Магнус."
          retry={{ label: 'Обновить список', onClick: () => void refresh() }}
        />
      ) : null}
      {state !== null ? (
        state.servers.length === 0 ? (
          <Section title="Серверы" testId="mcp-servers-empty">
            <EmptyState
              title="Серверы MCP не подключены"
              description="Добавьте готовый набор. Свою команду запуска вводить нельзя: это сделано специально."
              {...(preset
                ? {
                    action: {
                      label: 'Добавить Roblox Studio (сервер останется выключенным)',
                      disabled: !preset.available,
                      testId: 'mcp-add-roblox',
                      onClick: () => apply(bridge.addMcpPreset({ preset: 'roblox-studio' })),
                    },
                  }
                : {})}
            >
              {preset ? (
                <>
                  <p className="ds-empty__text">Официальный сервер, встроенный в Roblox Studio. Включить его в самой Studio (Assistant → Manage MCP Servers → Enable Studio as MCP server) нужно вам; Магнус этого не делает. Работайте только в тестовом аккаунте и в копии пустого place.</p>
                  <Notice tone={preset.available ? 'info' : 'warn'}>{preset.available ? `Найден: ${preset.note}` : preset.note}</Notice>
                </>
              ) : null}
            </EmptyState>
          </Section>
        ) : (
          state.servers.map((s) => <ServerCard key={s.id} s={s} bridge={bridge} apply={apply} />)
        )
      ) : null}
    </Page>
  );
}
