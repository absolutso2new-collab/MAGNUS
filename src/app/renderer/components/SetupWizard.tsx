import type { MagnusBridge } from '../../shared/chat.js';
import type { SetupPlan } from '../../shared/setup.js';
import { useSetup } from '../useSetup.js';
import { Actions, Button, Card, ItemRow, Notice } from './ui/index.js';

const gbText = (n: number): string => `${+n.toFixed(1)}`.replace('.', ',');

export function hardwareLine(hw: SetupPlan['hardware']): string {
  if (hw.gpu === undefined) return `Видеокарта не определена, памяти ${hw.ramGb} ГБ.`;
  return `Ваш компьютер: ${hw.gpu}${hw.vramGb !== undefined ? ` (${hw.vramGb} ГБ видеопамяти)` : ''}, памяти ${hw.ramGb} ГБ.`;
}

/**
 * First run on a new computer: finds out what is missing (Ollama, a main model that fits this video card, the model that reads
 * pictures) and offers to install each, or to do it later. Nothing is downloaded until a button is pressed.
 */
export function SetupWizard({ bridge, onChanged }: { bridge: MagnusBridge; onChanged?: () => void }) {
  const s = useSetup(bridge, onChanged);
  const plan = s.plan;
  if (plan === null) return null;

  const ollamaUp = plan.ollama === 'running';
  const jobRunning = plan.job?.state === 'running';
  const missing = !ollamaUp || !plan.chat.has || !plan.vision.has;
  if (!missing && !jobRunning) return null;

  if (s.later && !jobRunning) {
    return (
      <Notice tone="warn" testId="setup-later">
        <span>Установка локальных моделей отложена.</span>{' '}
        <Button size="sm" onClick={() => s.setLater(false)}>
          Продолжить установку
        </Button>
      </Notice>
    );
  }

  const job = plan.job;
  const rec = plan.chat.recommended;
  const busy = jobRunning;

  return (
    <Card>
      <div className="ds-stack" data-testid="setup-wizard">
        <h4 className="ds-subtitle">Подготовка Магнуса к работе на этом компьютере</h4>
        <p className="ds-section__desc">{hardwareLine(plan.hardware)} Магнус предложит то, чего не хватает. Каждое скачивание начинается только по вашей кнопке.</p>

        {plan.ollama === 'absent' ? (
          <ItemRow
            tone="warn"
            testId="setup-ollama"
            title="Ollama не найдена"
            meta="Ollama запускает модели на вашем компьютере: без неё локальный ассистент не работает. Устанавливается для вашего пользователя, администратор не нужен."
            actions={
              <>
                <Button variant="primary" disabled={busy} onClick={() => void s.act('install_ollama')}>
                  Установить
                </Button>
                <Button disabled={busy} onClick={() => s.setLater(true)}>
                  Позже
                </Button>
              </>
            }
          />
        ) : plan.ollama === 'installed' ? (
          <ItemRow
            tone="warn"
            testId="setup-ollama"
            title="Ollama установлена, но не запущена"
            meta="Запустите её, и Магнус продолжит подготовку."
            actions={
              <Button variant="primary" onClick={() => void s.startOllama()}>
                Запустить
              </Button>
            }
          />
        ) : (
          <ItemRow tone="ok" testId="setup-ollama" title="Ollama работает" />
        )}

        {plan.chat.has ? (
          <ItemRow tone="ok" testId="setup-chat" title={`Основная модель: ${plan.chat.model ?? ''}`} />
        ) : (
          <ItemRow
            tone="warn"
            testId="setup-chat"
            title="У вас нет локальной основной модели"
            meta={`Рекомендуем «${rec.model}» (около ${gbText(rec.sizeGb)} ГБ). ${rec.text}`}
            actions={
              <>
                <Button variant="primary" disabled={busy || !ollamaUp} onClick={() => void s.act('pull_chat')}>
                  Скачать и подключить
                </Button>
                <Button disabled={busy} onClick={() => s.setLater(true)}>
                  Позже
                </Button>
              </>
            }
          />
        )}

        {plan.vision.has ? (
          <ItemRow tone="ok" testId="setup-vision" title={`Модель зрения: ${plan.vision.model ?? ''}`} />
        ) : (
          <ItemRow
            tone="warn"
            testId="setup-vision"
            title={`Нужна модель зрения ${plan.vision.offered.label}`}
            meta={`Около ${gbText(plan.vision.offered.sizeGb)} ГБ. Она читает картинки, сканы, документы и экран: без неё Магнус не прочитает приложенные файлы и не увидит окна.`}
            actions={
              <>
                <Button variant="primary" disabled={busy || !ollamaUp} onClick={() => void s.act('pull_vision')}>
                  Скачать и подключить
                </Button>
                <Button disabled={busy} onClick={() => s.setLater(true)}>
                  Позже
                </Button>
              </>
            }
          />
        )}

        {plan.describe.has ? null : (
          <ItemRow
            tone="neutral"
            testId="setup-describe"
            title="Описание фотографий (по желанию)"
            meta={`Xiaomi-OCR-0 только читает текст. Чтобы Магнус понимал, что на фото (кот, комната, человек), нужна ещё одна модель: «${plan.describe.recommended.model}», около ${gbText(plan.describe.recommended.sizeGb)} ГБ. ${plan.describe.recommended.text}`}
            actions={
              <Button disabled={busy || !ollamaUp} onClick={() => void s.act('pull_describe')}>
                Скачать и подключить
              </Button>
            }
          />
        )}

        {job ? (
          <div className="ds-stack" data-testid="setup-job">
            {job.state === 'running' ? (
              <>
                <progress className="setup__progress" max={100} value={job.percent} aria-label="Ход установки" />
                <p className="ds-section__desc">
                  {job.text} ({job.percent} %)
                </p>
                <Actions>
                  <Button onClick={() => void s.act('cancel')}>Отмена</Button>
                </Actions>
              </>
            ) : job.state === 'error' ? (
              <Notice tone="danger" live>
                {job.text}
              </Notice>
            ) : (
              <Notice tone="ok" live>
                Готово: {job.kind === 'ollama' ? 'Ollama установлена' : job.kind === 'chat' ? `модель ${job.model ?? ''} скачана и подключена` : job.kind === 'describe' ? `модель описания фото ${job.model ?? ''} скачана и подключена` : 'модель зрения скачана и подключена'}.
              </Notice>
            )}
          </div>
        ) : null}

        {s.message ? <Notice tone="warn">{s.message}</Notice> : null}
        <Actions>
          <Button onClick={() => void s.refresh()}>Проверить снова</Button>
        </Actions>
      </div>
    </Card>
  );
}
