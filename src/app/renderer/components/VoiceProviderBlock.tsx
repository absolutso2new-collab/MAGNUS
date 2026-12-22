import { useState } from 'react';
import { DEFAULT_STYLE, MAX_STYLE_CHARS, type VoiceTtsCheck } from '../../shared/voice.js';
import { PROVIDER_ID_RE, TTS_PROVIDER_IDS, TTS_PROVIDERS, YANDEX_FOLDER_RE, type OwnKeyProviderId, type TtsProviderId } from '../../shared/voice-providers.js';
import { KEY_EMPTY, keyFormatProblem } from '../field-copy.js';
import type { useVoice } from '../useVoice.js';
import { Actions, Badge, Button, ConfirmDialog, Input, Notice, Select, Setting, useFieldCheck } from './ui/index.js';

type Voice = ReturnType<typeof useVoice>;

const VOICE_ID_PROBLEM = 'Идентификатор голоса: только буквы, цифры и знаки _ . : - (без пробелов, до 80 знаков). Скопируйте его из кабинета сервиса.';
const FOLDER_PROBLEM = 'Идентификатор каталога: только буквы, цифры, _ и - (до 50 знаков). Скопируйте его из консоли Yandex Cloud.';

/** The key of the chosen service: "задан / не задан", never the value; replace and remove. */
function KeyField({ voice, provider }: { voice: Voice; provider: TtsProviderId }) {
  const info = TTS_PROVIDERS[provider];
  const [draft, setDraft] = useState('');
  const [replacing, setReplacing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [saving, setSaving] = useState(false);
  const field = useFieldCheck(keyFormatProblem, KEY_EMPTY);
  const own = provider === 'gemini' ? undefined : voice.keys?.[provider as OwnKeyProviderId];
  const isSet = provider === 'gemini' ? voice.state.geminiKey : own?.set === true;
  const fromEnv = own?.source === 'env';
  const showInput = !isSet || replacing;
  const stopEditing = () => {
    setReplacing(false);
    setDraft('');
    field.clear();
  };
  const save = async () => {
    const value = draft.trim();
    if (!field.check(value)) return;
    setSaving(true);
    const saved = await voice.saveKey(provider, value);
    setSaving(false);
    if (saved) stopEditing();
  };
  const status = isSet ? (fromEnv ? 'Задан (переменной окружения, менять здесь нельзя)' : 'Задан. Значение не показывается') : 'Не задан';
  return (
    <div data-testid={`voice-key-${provider}`}>
      <Setting
        label={info.keyLabel}
        hint={provider === 'gemini' ? `${info.keyHelp} Этот же ключ используется для ответов модели Gemini и меняется также в «Модели и ключи».` : info.keyHelp}
      >
        <Badge tone={isSet ? 'ok' : 'warn'} testId={`voice-key-status-${provider}`}>{status}</Badge>
      </Setting>
      {showInput ? (
        <div className="ds-stack">
          <Input
            label={isSet ? 'Новый ключ' : 'Ключ'}
            type="password"
            autoComplete="off"
            spellCheck={false}
            data-testid={`voice-key-input-${provider}`}
            value={draft}
            error={field.error}
            onFocus={field.onFocus}
            onBlur={field.onBlur}
            onChange={(e) => {
              setDraft(e.target.value);
              field.onInput(e);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void save();
            }}
          />
          <Actions>
            <Button variant="primary" data-testid={`voice-key-save-${provider}`} loading={saving} loadingLabel="Сохраняю…" onClick={() => void save()}>Сохранить ключ</Button>
            {replacing ? <Button onClick={stopEditing}>Отмена</Button> : null}
          </Actions>
        </div>
      ) : null}
      {isSet && !replacing && !fromEnv ? (
        <Actions>
          <Button data-testid={`voice-key-replace-${provider}`} onClick={() => setReplacing(true)}>Заменить ключ</Button>
          <Button variant="danger" data-testid={`voice-key-remove-${provider}`} onClick={() => setRemoving(true)}>Удалить ключ</Button>
        </Actions>
      ) : null}
      <ConfirmDialog
        open={removing}
        title={`Удалить ключ «${info.label}»?`}
        description="Ключ будет стёрт из связки ключей Windows. Озвучка этого сервиса перестанет работать, пока вы не вставите ключ снова."
        confirmLabel="Удалить ключ"
        onCancel={() => setRemoving(false)}
        onConfirm={() => {
          setRemoving(false);
          void voice.removeKey(provider);
        }}
      />
    </div>
  );
}

export function VoiceProviderBlock({ voice }: { voice: Voice }) {
  const s = voice.state;
  const provider = s.ttsProvider;
  const info = TTS_PROVIDERS[provider];
  const own = provider === 'gemini' ? undefined : (provider as OwnKeyProviderId);
  const [manual, setManual] = useState<string | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  const [check, setCheck] = useState<VoiceTtsCheck | { error: string } | 'running' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [folderProblem, setFolderProblem] = useState<string | null>(null);
  const set = (patch: Parameters<Voice['setSettings']>[0]) => void voice.setSettings(patch);
  const currentVoice = own ? s.ttsVoice[own] : s.voice;
  const knownVoice = info.voices.some((v) => v.id === currentVoice);

  const commitManual = () => {
    if (!own || manual === null) return;
    const v = manual.trim();
    if (v === '') {
      setManual(null);
      return;
    }
    if (!PROVIDER_ID_RE.test(v)) {
      setProblem(VOICE_ID_PROBLEM);
      return;
    }
    setProblem(null);
    set({ ttsVoice: { [own]: v } });
    setManual(null);
  };
  const commitFolder = () => {
    if (folder === null) return;
    const v = folder.trim();
    if (!YANDEX_FOLDER_RE.test(v)) {
      setFolderProblem(FOLDER_PROBLEM);
      return;
    }
    setFolderProblem(null);
    if (v !== s.yandexFolder) set({ yandexFolder: v });
    setFolder(null);
  };
  const runCheck = () => {
    setCheck('running');
    void voice.checkTts().then((r) => setCheck(r?.check ?? { error: r?.error ?? 'Проверка недоступна. Закройте окно настроек и откройте его снова.' }));
  };

  return (
    <>
      <Select
        row
        label="Сервис озвучки"
        hint="Кто превращает текст ответа в голос. Если он не сработает, говорит голос Windows. Приватные ответы в облако не уходят никогда."
        value={provider}
        data-testid="voice-provider"
        options={TTS_PROVIDER_IDS.map((id) => ({ value: id, label: `${TTS_PROVIDERS[id].label}${id === 'gemini' ? ' (по умолчанию)' : ''}` }))}
        onChange={(e) => {
          setCheck(null);
          setProblem(null);
          setFolderProblem(null);
          set({ ttsProvider: e.target.value as TtsProviderId });
        }}
      />

      <KeyField voice={voice} provider={provider} />

      <Notice tone="warn" testId="voice-provider-warning">
        Текст ваших ответов уходит сервису «{info.label}» (адрес {info.host}), чтобы получить голос. Это стоит денег по тарифу сервиса: {info.priceNote} Ключ хранится в связке ключей Windows и в приложении не показывается.
      </Notice>

      {own && info.voices.length > 0 ? (
        <Select
          row
          label={`Голос ${info.label}`}
          hint={own === 'elevenlabs' ? 'Нужен идентификатор голоса (voice_id): скопируйте его в кабинете ElevenLabs и вставьте ниже.' : 'Выберите из списка или введите идентификатор вручную.'}
          value={knownVoice ? currentVoice : ''}
          data-testid="voice-provider-voice"
          options={[...(knownVoice ? [] : [{ value: '', label: 'другой (введён вручную)' }]), ...info.voices.map((v) => ({ value: v.id, label: `${v.label}${v.id === info.defaultVoice ? ' (по умолчанию)' : ''}` }))]}
          onChange={(e) => {
            if (e.target.value !== '') set({ ttsVoice: { [own]: e.target.value } });
          }}
        />
      ) : null}
      {own && info.customVoice ? (
        <Input
          label="Свой идентификатор голоса"
          hint={own === 'elevenlabs' ? 'Формат: voice_id, например 21m00Tcm4TlvDq8ikWAM' : 'Если нужного голоса нет в списке'}
          data-testid="voice-custom-id"
          maxLength={80}
          value={manual ?? (knownVoice ? '' : currentVoice)}
          error={problem ?? undefined}
          errorTestId="voice-provider-problem"
          onFocus={() => setProblem(null)}
          onChange={(e) => {
            setManual(e.target.value);
            setProblem(null);
          }}
          onBlur={commitManual}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commitManual();
          }}
        />
      ) : null}

      {own && info.models.length > 0 ? (
        <Select
          row
          label={`Модель ${info.label}`}
          hint={own === 'openai' ? 'gpt-4o-mini-tts понимает «Стиль речи» ниже; у tts-1 и tts-1-hd стиль не действует.' : 'Если не уверены, оставьте «по умолчанию у сервиса».'}
          value={s.ttsModel[own]}
          data-testid="voice-provider-model"
          options={info.models.map((m) => ({ value: m.id, label: m.label }))}
          onChange={(e) => set({ ttsModel: { [own]: e.target.value } })}
        />
      ) : null}

      {provider === 'yandex' ? (
        <div data-testid="voice-yandex">
          <Select
            row
            label="Как вы входите в Yandex Cloud"
            hint="Рекомендуется API-ключ сервисного аккаунта с ролью ai.speechkit-tts.user: он не истекает и каталог указывать не нужно. IAM-токен живёт около 12 часов; для токена обычного аккаунта нужен идентификатор каталога (folderId)."
            value={s.yandexAuth}
            data-testid="voice-yandex-auth"
            options={[
              { value: 'apikey', label: 'API-ключ сервисного аккаунта' },
              { value: 'iam', label: 'IAM-токен' },
            ]}
            onChange={(e) => set({ yandexAuth: e.target.value as 'apikey' | 'iam' })}
          />
          <Input
            label="Идентификатор каталога (folderId)"
            hint="Нужен только для IAM-токена обычного аккаунта. Где взять: консоль Yandex Cloud → ваш каталог → его идентификатор в шапке страницы."
            data-testid="voice-yandex-folder"
            maxLength={50}
            disabled={s.yandexAuth !== 'iam'}
            value={folder ?? s.yandexFolder}
            error={folderProblem ?? undefined}
            onFocus={() => setFolderProblem(null)}
            onChange={(e) => {
              setFolder(e.target.value);
              setFolderProblem(null);
            }}
            onBlur={commitFolder}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitFolder();
            }}
          />
        </div>
      ) : null}

      {voice.keyError ? <Notice tone="danger" testId="voice-key-error">{voice.keyError}</Notice> : null}

      <StyleField voice={voice} />

      <Setting
        stacked
        label={`Проверить сервис «${info.label}»`}
        hint={`Одно короткое слово по тому же пути, что в работе (через защиту адресов, ключ из хранилища). Покажет, на каком этапе и почему не отвечает: нет ключа, ключ не принят, нет сети, лимит или успех с длительностью звука.${info.formatVerified ? '' : ' Формат не подтверждён документацией: проверьте кнопкой.'}`}
      >
        <Notice testId="voice-format-note">{info.formatNote}</Notice>
        <Actions>
          <Button data-testid="voice-tts-check" loading={check === 'running'} loadingLabel="Проверяю…" onClick={runCheck}>Проверить</Button>
        </Actions>
        {check !== null && check !== 'running' && 'error' in check ? <Notice tone="danger" testId="voice-tts-check-error">{check.error}</Notice> : null}
        {check !== null && check !== 'running' && 'rows' in check ? (
          <div className="ds-stack" data-testid="voice-tts-check-result">
            <Notice tone={check.ok ? 'ok' : 'warn'} testId="voice-tts-check-summary" live>{check.ok ? `Работает: ${check.working}` : `Не работает. ${check.summary}`}{check.viaProxy ? ' (через прокси)' : ''}</Notice>
            <ul className="ds-list">
              {check.rows.map((r) => (
                <li key={r.route} className="ds-setting__hint" data-testid="voice-tts-check-row" data-ok={r.ok}>
                  <strong>{r.ok ? '✓' : '✗'} {r.route}</strong>: {r.stage}. {r.reason}{r.ms !== undefined ? ` (${r.ms} мс)` : ''}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </Setting>
    </>
  );
}

function StyleField({ voice }: { voice: Voice }) {
  const [style, setStyle] = useState<string | null>(null);
  const s = voice.state;
  return (
    <div className="ds-stack">
      <Input
        label="Стиль речи"
        hint={`Как говорить (до ${MAX_STYLE_CHARS} знаков). Действует у Gemini и у OpenAI gpt-4o-mini-tts; уходит сервису вместе с текстом ответа.`}
        maxLength={MAX_STYLE_CHARS}
        value={style ?? s.style}
        data-testid="voice-style"
        onChange={(e) => setStyle(e.target.value)}
        onBlur={() => {
          if (style !== null && style.trim() !== '' && style !== s.style) void voice.setSettings({ style });
          setStyle(null);
        }}
      />
      <Actions>
        <Button
          onClick={() => {
            setStyle(null);
            void voice.setSettings({ style: DEFAULT_STYLE });
          }}
        >
          Вернуть стиль по умолчанию
        </Button>
      </Actions>
    </div>
  );
}
