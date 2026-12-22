import type { MagnusBridge } from '../../shared/chat.js';
import type { useLimits } from '../useLimits.js';
import { ConnectionsBox } from './ConnectionsBox.js';
import { LimitsPanel } from './LimitsPanel.js';
import { LocalModelFinder } from './LocalModelFinder.js';
import { LocalVisionModelCard } from './LocalVisionModelCard.js';
import { useLocalVisionModel } from '../useLocalVisionModel.js';
import { ModelPickCards } from './ModelPickCards.js';
import { ProviderCards } from './ProviderCards.js';
import { SetupWizard } from './SetupWizard.js';
import { ErrorState, ItemRow, Notice, Page, Section, Skeleton } from './ui/index.js';

/** Providers that are planned and not connected: visible, grey, with nothing to click or type. Each is a separate step with its own security check. */
const LATER: readonly string[] = ['Anthropic', 'OpenAI'];

interface Props {
  bridge: MagnusBridge;
  limits: ReturnType<typeof useLimits>;
}

/**
 * "Модели и ключи". The only place where keys and the proxy are typed (the same box as before: the value goes to main,
 * lands in the keyring and never comes back). The order, the switches and the cloud/private rules of the providers are here too.
 */
export function ModelsScreen({ bridge, limits }: Props) {
  const local = limits.panel?.providers.filter((p) => p.kind === 'local') ?? [];
  const vision = useLocalVisionModel(bridge);
  return (
    <Page title="Модели и ключи" testId="models-screen">
      <SetupWizard bridge={bridge} />
      <Section title="Провайдеры" description="Порядок моделей: кто отвечает первым, кто запасным. Включите нужных, остальных можно отключить." testId="models-order">
        <LimitsPanel part="order" panel={limits.panel} error={limits.error} onSave={limits.save} orderError={limits.orderError} onSaveOrder={limits.saveOrder} />
      </Section>

      <Section title="Локальные модели на этом компьютере" description="Магнус ищет Ollama и другие локальные серверы моделей только на этом компьютере (адрес 127.0.0.1). Если ключей облака нет и вы ничего не выбирали, подходящая найденная модель подключается сама; дальше выбор за вами." testId="models-discovery">
        <LocalModelFinder bridge={bridge} current={local.find((p) => p.available)?.model ?? ''} />
      </Section>

      <Section title="Локальная модель зрения (Xiaomi-OCR-0)" description="Служит «глазами» ассистента: читает экран, окна, документы и таблицы локально для screen_read без отправки в облако." testId="models-vision">
        <LocalVisionModelCard info={vision.info} error={vision.error} onChoose={(m) => void vision.choose(m)} onRefresh={() => void vision.refresh()} />
      </Section>

      <Section title="Приватный режим" description="Приватные запросы обслуживает только локальная модель; облачные провайдеры в «Приватно» не используются, как бы ни был задан порядок." testId="models-private">
        {limits.panel === null ? (
          limits.error ? (
            <ErrorState title="Не удалось получить список локальных моделей" reason={limits.error} fix="Закройте «Модели и ключи» и откройте снова. Если не помогло, перезапустите Магнус." />
          ) : (
            <Skeleton lines={2} label="Загружаются локальные модели" />
          )
        ) : (
          <ul className="ds-list">
            {local.map((p) => (
              <ItemRow key={p.id} title={p.id} meta={p.model} tone={p.available ? 'ok' : 'warn'} badge={p.available ? 'доступна' : 'недоступна'} />
            ))}
          </ul>
        )}
      </Section>

      <Section title="Ключи и прокси" description="Ключи вводятся только здесь. Значение уходит в связку ключей Windows и назад не возвращается." testId="models-keys">
        <ConnectionsBox bridge={bridge} />
      </Section>

      <ModelPickCards bridge={bridge} />
      <ProviderCards bridge={bridge} />

      <Section title="Другие провайдеры" testId="models-later">
        <ul className="ds-list">
          {LATER.map((name) => (
            <ItemRow key={name} muted title={name} meta="подключается отдельным шагом" badge="отключён" />
          ))}
        </ul>
        <Notice>Для них ключи не принимаются и ничего не отправляется: сначала нужен отдельный этап с проверкой безопасности.</Notice>
      </Section>
    </Page>
  );
}
