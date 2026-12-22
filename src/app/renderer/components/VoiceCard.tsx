import { useState } from 'react';
import { DEFAULT_VOICE, GEMINI_VOICES, type AwayPolicy, type ConfirmSound, type FallbackModeSetting, type VoiceDebugReport, type VoiceSettings } from '../../shared/voice.js';
import type { EdgeAnalysis } from '../../shared/voice-audio.js';
import { TTS_PROVIDERS } from '../../shared/voice-providers.js';
import type { useVoice } from '../useVoice.js';
import { timingText } from '../voice-timing-text.js';
import { VoiceProviderBlock } from './VoiceProviderBlock.js';
import { Actions, Badge, Button, Notice, Range, Section, Segmented, Select, Setting, Switch } from './ui/index.js';

const AWAY_OPTIONS: ReadonlyArray<{ value: AwayPolicy; label: string }> = [
  { value: 'finish', label: 'Договорить текущий ответ до конца' },
  { value: 'cut', label: 'Оборвать озвучку' },
];
const FALLBACK_OPTIONS: ReadonlyArray<{ value: FallbackModeSetting; label: string }> = [
  { value: 'retry', label: 'Повторить один раз, затем голос Windows' },
  { value: 'windows', label: 'Сразу голос Windows' },
  { value: 'silent', label: 'Молчать, только текст' },
];
const CONFIRM_OPTIONS: ReadonlyArray<{ value: ConfirmSound; label: string; testId: string }> = [
  { value: 'off', label: 'Выкл', testId: 'voice-confirm-off' },
  { value: 'quiet', label: 'Тихий', testId: 'voice-confirm-quiet' },
  { value: 'normal', label: 'Обычный', testId: 'voice-confirm-normal' },
];
const SPEED_OPTIONS = [
  { value: 'fast', label: 'Быстрый ответ', testId: 'voice-speed-fast' },
  { value: 'reliable', label: 'Надёжный', testId: 'voice-speed-reliable' },
] as const;

const edgeLine = (name: string, a: EdgeAnalysis): string =>
  `${name}: ${a.seconds} с, ${a.rate} Гц; начало ${a.startDb} дБ, конец ${a.endDb} дБ; постоянная составляющая ${a.dc}; шум ${a.noiseFloorDb} дБ; пик ${a.peakDb} дБ; первый отсчёт ${a.firstSample}, последний ${a.lastSample}`;

function analysisText(r: VoiceDebugReport): string {
  if (!r.available || !r.played) return 'Облачная озвучка ещё не говорила в этом запуске: анализировать нечего.';
  return [r.engine ? `Голос: ${r.engine}, кусков: ${r.pieces ?? 1}` : '', edgeLine('Как отдано окну (после очистки краёв)', r.played), r.rawFirst ? edgeLine('Первый кусок от облака (как пришёл)', r.rawFirst) : '', r.rawLast ? edgeLine('Последний кусок от облака (как пришёл)', r.rawLast) : ''].filter((x) => x !== '').join('\n');
}

/**
 * Настройки → Голос. The main switches come first (the one thing most people change), then five groups with their own headings:
 * Микрофон, Распознавание, Озвучка, Темп и тайминги, Отладка. Every group is a Section; a row is a name and a hint on the left, the control on the right.
 */
export function VoiceCard({ voice }: { voice: ReturnType<typeof useVoice> }) {
  const s = voice.state;
  const [timing, setTiming] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, setBusy] = useState<'timing' | 'analysis' | 'save' | null>(null);
  const set = (patch: Partial<VoiceSettings>) => void voice.setSettings(patch);
  const on = s.consent === 'granted';
  const providerLabel = TTS_PROVIDERS[s.ttsProvider].label;
  const groqState = s.groqKey ? 'есть' : 'нет';
  const modelState = s.localReady ? 'установлена' : 'не установлена (scripts\\setup-voice.ps1)';

  return (
    <div className="voice-settings ds-stack" data-testid="settings-voice">
      <Section
        title="Голос"
        description="Распознанная речь сразу идёт как обычная команда: с теми же проверками доступа и окнами одобрения. В «Приватно» аудио и текст остаются на этом компьютере."
        testId="voice-main"
        actions={<Badge tone={on ? 'ok' : 'warn'}>{on ? 'Разрешено' : 'Не разрешено'}</Badge>}
      >
        <Switch label="Голосовое управление" hint={on ? 'Разрешено.' : 'Не разрешено: микрофон не используется. Включите, чтобы пользоваться голосом.'} checked={on} onChange={(v) => void voice.setConsent(v)} testId="voice-consent-switch" />
        <Switch
          label="Слушать меня (микрофон)"
          hint={on ? 'Включено: микрофон открыт и ловит громкую речь. Выключено: микрофон закрыт полностью, в панели сверху «Микрофон выключен».' : 'Сначала разрешите голосовое управление.'}
          checked={s.alwaysListen}
          disabled={!on}
          onChange={(v) => set({ alwaysListen: v })}
          testId="voice-switch-listen"
        />
        <Switch
          label="Озвучивать ответы (колонки)"
          hint="Выключено по умолчанию: ответы только текстом. Включено: ответы читаются вслух; без облачной озвучки (ниже) говорит голос Windows. Выключить: звук обрывается сразу."
          checked={s.speakAnswers}
          disabled={!on}
          onChange={(v) => set({ speakAnswers: v })}
          testId="voice-switch-speak"
        />
        <Select
          row
          label="Если ушёл из чата"
          hint="Микрофон слушает только пока открыта вкладка «Чат» и окно видно. Здесь: что делать с ответом, который озвучивается в этот момент."
          value={s.awayPolicy}
          data-testid="voice-away-policy"
          options={AWAY_OPTIONS}
          disabled={!on}
          onChange={(e) => set({ awayPolicy: e.target.value as AwayPolicy })}
        />
        <Notice>Оба выбора запоминаются. После «Остановить всё» микрофон включается только кнопкой «Продолжить слушать» (в меню голоса сверху).</Notice>
      </Section>

      <Section title="Микрофон" testId="voice-group-mic">
        <Switch label="Режим наушников" hint="Можно перебивать Магнуса голосом. Без наушников Магнус не слышит вас, пока говорит (только слово «стоп»)." checked={s.headphones} onChange={(v) => set({ headphones: v })} />
        <Range
          label="Чувствительность"
          hint="1: нужна громкая речь, 5: реагирует на тихую. Если срабатывает на шум, уменьшите."
          min={1}
          max={5}
          step={1}
          value={s.sensitivity}
          format={(v) => String(v)}
          onChange={(v) => set({ sensitivity: v })}
          testId="voice-sensitivity"
        />
      </Section>

      <Section title="Распознавание" testId="voice-group-stt">
        <Switch label="Облачное распознавание (Groq)" hint="Аудио фразы уходит в Groq. Выключено или «Приватно»: только на этом компьютере (нужна локальная модель)." checked={s.cloudStt} onChange={(v) => set({ cloudStt: v })} />
        <Notice>
          Ключ Groq: {groqState} (задаётся в «Модели и ключи»). Локальная модель: {modelState}.
        </Notice>
      </Section>

      <Section title="Озвучка" testId="voice-group-tts">
        <Switch label={`Облачная озвучка (${providerLabel})`} hint="Текст ответа уходит выбранному сервису, чтобы получить голос. Выключено или ответ приватный: голос Windows." checked={s.cloudTts} onChange={(v) => set({ cloudTts: v })} />
        <Switch label="Тихая озвучка приватного" hint="Не читать вслух ответы на приватные запросы. Если выключить, они читаются голосом Windows, не в облаке." checked={s.quietPrivateTts} onChange={(v) => set({ quietPrivateTts: v })} />
        <Switch label="Короткие голосовые ответы" hint="К голосовому запросу добавляется просьба ответить одной-двумя короткими фразами. В текстовом чате ничего не меняется." checked={s.shortAnswers} onChange={(v) => set({ shortAnswers: v })} />
        <Select
          row
          label="Если облачный голос недоступен"
          hint="Внутри одного ответа голос не меняется без нужды. Если облако отказало на середине, остаток читает выбранный запасной вариант, и это видно в панели сверху."
          value={s.fallbackMode}
          data-testid="voice-fallback-mode"
          options={FALLBACK_OPTIONS}
          onChange={(e) => set({ fallbackMode: e.target.value as FallbackModeSetting })}
        />
        <Setting label="Звук подтверждения" hint="Короткий тон, когда команда принята. По умолчанию выключен: индикатор состояния в панели сверху остаётся. Тон не играет, пока Магнус говорит, и при «Продолжить слушать».">
          <Segmented label="Звук подтверждения" value={s.confirmSound} options={CONFIRM_OPTIONS} onChange={(v) => set({ confirmSound: v })} />
        </Setting>
        {s.ttsProvider === 'gemini' ? (
          <Select
            row
            label="Голос Gemini"
            hint="Мужские голоса. Charon: спокойный, низкий, информативный."
            value={s.voice}
            data-testid="voice-name"
            options={GEMINI_VOICES.map((v) => ({ value: v, label: v === DEFAULT_VOICE ? `${v} (по умолчанию)` : v }))}
            onChange={(e) => set({ voice: e.target.value as (typeof GEMINI_VOICES)[number] })}
          />
        ) : null}
        <VoiceProviderBlock voice={voice} />
        <Notice testId="voice-today">Сегодня ответов: облачным голосом {s.ttsToday.cloud}, запасным {s.ttsToday.fallback}.</Notice>
      </Section>

      <Section title="Темп и тайминги" testId="voice-group-tempo">
        <Range
          label="Темп речи"
          hint="Быстрее или медленнее: Gemini и OpenAI просят об этом в стиле, Yandex получает скорость, у голоса Windows это его скорость. По умолчанию чуть быстрее обычного."
          min={0.7}
          max={1.5}
          step={0.05}
          value={s.tempo}
          format={(v) => `${v.toFixed(2)}×`}
          onChange={(v) => set({ tempo: v })}
          testId="voice-tempo"
        />
        <Setting label="Конец фразы" hint="Быстрый ответ: фраза считается законченной после паузы 450 мс. Надёжный: 700 мс (меньше обрывов, если вы говорите с паузами).">
          <Segmented label="Конец фразы" value={s.responseSpeed} options={SPEED_OPTIONS} onChange={(v) => set({ responseSpeed: v })} />
        </Setting>
      </Section>

      <Section title="Отладка" description="Только числа и звук без текста: пришлите их после живого теста." testId="voice-group-debug">
        <Setting stacked label="Тайминги голоса" hint="Сколько миллисекунд занял каждый этап (только числа, без аудио и текста). Медиана и последние 10 обменов; пришлите этот текст после живого теста.">
          <Button
            data-testid="voice-timing-refresh"
            loading={busy === 'timing'}
            loadingLabel="Считаю…"
            onClick={() => {
              setBusy('timing');
              void voice.refreshTiming().then((t) => {
                setTiming(t ? timingText(t) : 'Нет данных');
                setBusy(null);
              });
            }}
          >
            Показать тайминги
          </Button>
          {timing ? <pre className="ds-pre" data-testid="voice-timing">{timing}</pre> : null}
        </Setting>
        <Setting
          stacked
          label="Края озвучки (шум в начале и конце)"
          hint="Звук последнего облачного ответа хранится только в памяти. «Показать анализ краёв» даёт числа: уровень первых и последних 300 мс, постоянную составляющую, шум. «Сохранить» кладёт файл WAV во временную папку (только звук, без текста и ключей). Пришлите числа или файл."
        >
          <Actions>
            <Button
              data-testid="voice-debug-analyze"
              loading={busy === 'analysis'}
              loadingLabel="Считаю…"
              onClick={() => {
                setBusy('analysis');
                void voice.debugReport().then((r) => {
                  setAnalysis(r ? analysisText(r) : 'Нет данных');
                  setBusy(null);
                });
              }}
            >
              Показать анализ краёв
            </Button>
            <Button
              data-testid="voice-debug-save"
              loading={busy === 'save'}
              loadingLabel="Сохраняю…"
              onClick={() => {
                setBusy('save');
                void voice.debugSave().then((t) => {
                  setSaved(t);
                  setBusy(null);
                });
              }}
            >
              Сохранить последнюю озвучку в WAV
            </Button>
          </Actions>
          {analysis ? <pre className="ds-pre" data-testid="voice-debug-analysis">{analysis}</pre> : null}
          {saved ? <Notice testId="voice-debug-saved" live>{saved}</Notice> : null}
        </Setting>
        <Notice>
          Состояние: ключ Groq {groqState}, ключ Gemini {s.geminiKey ? 'есть' : 'нет'}, локальная модель {modelState}. Горячие клавиши: Ctrl+Alt+M микрофон, Ctrl+Alt+Q стоп озвучке.
        </Notice>
        {s.notice ? <Notice tone="warn" testId="voice-notice">{s.notice}</Notice> : null}
        {voice.error ? <Notice tone="danger">{voice.error}</Notice> : null}
      </Section>
    </div>
  );
}
