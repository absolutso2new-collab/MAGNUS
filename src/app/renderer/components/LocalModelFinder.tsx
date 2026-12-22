import { useState } from 'react';
import type { MagnusBridge } from '../../shared/chat.js';
import type { DiscoveredServer } from '../../shared/discovery.js';
import { OLLAMA_DOWNLOAD_URL, OLLAMA_LIBRARY_URL } from '../../shared/links.js';
import { useDiscovery } from '../useDiscovery.js';
import { Actions, Button, ItemRow, Notice, Skeleton } from './ui/index.js';

export const HOW_TO_STEPS: readonly string[] = [
  'Откройте страницу Ollama кнопкой выше, скачайте установщик для Windows и установите его (администратор не нужен).',
  'Запустите Ollama: значок появится в области уведомлений рядом с часами.',
  'Откройте библиотеку моделей на сайте Ollama, выберите модель по размеру из совета ниже (проверьте на сайте: список меняется) и скачайте её командой из карточки модели. Команду вводят в окне «Терминал» или «PowerShell».',
  'Вернитесь сюда и нажмите «Искать снова»: Магнус найдёт модель и предложит её подключить.',
];

function Found({ server, current, onConnect, onStart, busy }: { server: DiscoveredServer; current: string; onConnect: (m: string) => void; onStart: () => void; busy: boolean }) {
  if (server.state === 'absent') return null;
  if (server.state === 'installed') {
    return (
      <ItemRow
        tone="warn"
        title={`${server.label} установлен, но не запущен`}
        meta="Запустите его, и Магнус найдёт ваши модели."
        actions={server.id === 'ollama' ? <Button variant="primary" onClick={onStart}>Запустить</Button> : null}
      />
    );
  }
  if (server.models.length === 0) {
    return <ItemRow tone="warn" title={`${server.label} запущен, но моделей в нём нет`} meta="Скачайте модель (шаги ниже) и нажмите «Искать снова»." />;
  }
  return (
    <>
      {server.models.map((m) => (
        <ItemRow
          key={`${server.id}:${server.port}:${m}`}
          tone="ok"
          title={`Нашли локальную модель ${m} (${server.label})`}
          meta={server.note ?? (m === current ? 'Эта модель уже подключена.' : 'Работает на этом компьютере, данные никуда не отправляются.')}
          actions={server.canConnect ? <Button variant="primary" disabled={busy || m === current} onClick={() => onConnect(m)}>{m === current ? 'Подключена' : 'Подключить'}</Button> : null}
        />
      ))}
    </>
  );
}

/**
 * R3: the local models found on this computer. Nothing is connected by the search; every connection is a press of "Подключить".
 * Used on the screen "Модель не подключена" and in Settings → Модели.
 */
export function LocalModelFinder({ bridge, current, onConnected }: { bridge: MagnusBridge; current: string; onConnected?: () => void }) {
  const d = useDiscovery(bridge, onConnected);
  const [how, setHow] = useState(false);
  const servers = d.info?.servers ?? [];
  const anything = servers.some((s) => s.state !== 'absent');
  const runningWithModels = servers.some((s) => s.state === 'running' && s.models.length > 0);
  const checking = d.fit === 'checking';

  return (
    <div className="ds-stack" data-testid="local-finder">
      {d.info === null && d.loading ? <Skeleton lines={2} label="Ищу модели на этом компьютере" /> : null}
      {d.info !== null ? (
        <ul className="ds-list" aria-label="Найденные локальные модели">
          {servers.map((s) => (
            <Found key={`${s.id}:${s.port}`} server={s} current={current} onConnect={(m) => void d.connect(m)} onStart={() => void d.startOllama()} busy={checking} />
          ))}
        </ul>
      ) : null}
      {d.info !== null && !anything ? <Notice tone="warn">Локальных моделей на этом компьютере не нашли. Ниже сказано, как поставить Ollama и скачать модель.</Notice> : null}
      {checking ? <Notice live>Проверяю модель коротким запросом…</Notice> : null}
      {d.fit !== null && d.fit !== 'checking' ? (
        <Notice tone={d.fit.result.verdict === 'good' ? 'ok' : d.fit.result.verdict === 'weak' ? 'warn' : 'danger'} live testId="fit-result">
          {`Модель ${d.fit.model} подключена. ${d.fit.result.text}`}
        </Notice>
      ) : null}
      {d.message ? <Notice live>{d.message}</Notice> : null}
      {d.error ? <Notice tone="danger">{d.error}</Notice> : null}
      <Actions>
        <Button loading={d.loading} loadingLabel="Ищу…" onClick={() => void d.scan(true)}>Искать снова</Button>
        {!runningWithModels ? <Button onClick={() => void bridge.openExternal(OLLAMA_DOWNLOAD_URL)}>Открыть страницу Ollama</Button> : null}
        {!runningWithModels ? <Button variant="ghost" aria-expanded={how} onClick={() => setHow((v) => !v)}>Как это сделать</Button> : null}
      </Actions>
      {how ? (
        <ol className="ds-steps" data-testid="how-to">
          {HOW_TO_STEPS.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
      ) : null}
      {d.info !== null ? (
        <Notice>
          {d.info.advice.text}
          <Actions>
            <Button variant="ghost" onClick={() => void bridge.openExternal(OLLAMA_LIBRARY_URL)}>Открыть библиотеку моделей</Button>
          </Actions>
        </Notice>
      ) : null}
    </div>
  );
}
