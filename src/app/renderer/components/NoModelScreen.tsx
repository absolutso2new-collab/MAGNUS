import { useState } from 'react';
import type { MagnusBridge } from '../../shared/chat.js';
import { checkConnectionValue, MAX_SECRET_CHARS, type ConnectionId } from '../../shared/connections.js';
import { GEMINI_KEYS_URL, GROQ_KEYS_URL } from '../../shared/links.js';
import { errorText } from '../texts.js';
import { LocalModelFinder } from './LocalModelFinder.js';
import { SetupWizard } from './SetupWizard.js';
import { Actions, Button, Card, Input, Notice } from './ui/index.js';

interface CloudOption {
  id: Extract<ConnectionId, 'groq_key' | 'gemini_key'>;
  title: string;
  need: string;
  cloud: string;
  url: string;
  extra?: string;
}

const CLOUD: readonly CloudOption[] = [
  {
    id: 'groq_key',
    title: 'Подключить Groq',
    need: 'Нужен ключ доступа Groq. Его выдают на официальной странице: войдите там в свой аккаунт и создайте ключ.',
    cloud: 'Ваши запросы и результаты инструментов отправляются в облако Groq. Локальная модель работает на этом компьютере и ничего никуда не отправляет.',
    url: GROQ_KEYS_URL,
  },
  {
    id: 'gemini_key',
    title: 'Подключить Gemini',
    need: 'Нужен ключ доступа Gemini (Google AI Studio). Его выдают на официальной странице после входа в аккаунт Google.',
    cloud: 'Ваши запросы и результаты инструментов отправляются в облако Google. Локальная модель работает на этом компьютере и ничего никуда не отправляет.',
    url: GEMINI_KEYS_URL,
    extra: 'В некоторых странах Gemini не отвечает без прокси. Адрес прокси задаётся в разделе «Модели и ключи».',
  },
];

function CloudCard({ bridge, option, onSaved }: { bridge: MagnusBridge; option: CloudOption; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const save = async () => {
    const problem = checkConnectionValue(option.id, value);
    if (problem !== undefined) {
      setError(problem);
      return;
    }
    const typed = value;
    setValue('');
    setError(null);
    const r = await bridge.setConnection({ id: option.id, value: typed });
    if (!r.ok) setError(errorText(r.error));
    else {
      setSaved(true);
      onSaved();
    }
  };

  return (
    <Card>
      <div className="ds-stack" data-testid={`no-model-${option.id}`}>
        <h4 className="ds-subtitle">{option.title}</h4>
        <p className="ds-section__desc">{option.need}</p>
        <Notice tone="warn">{option.cloud}</Notice>
        {option.extra ? <p className="ds-section__desc">{option.extra}</p> : null}
        <Actions>
          <Button onClick={() => void bridge.openExternal(option.url)}>Открыть страницу получения ключа</Button>
          {!open ? <Button variant="primary" onClick={() => setOpen(true)}>Ввести ключ</Button> : null}
        </Actions>
        {open ? (
          <div className="ds-stack">
            <Input
              label="Ключ"
              type="password"
              autoComplete="off"
              spellCheck={false}
              maxLength={MAX_SECRET_CHARS}
              value={value}
              error={error ?? undefined}
              hint="Ключ вводится только здесь, хранится в хранилище ключей Windows на этом компьютере и обратно на экране не показывается."
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void save()}
            />
            <Actions>
              <Button variant="primary" onClick={() => void save()}>Сохранить ключ</Button>
            </Actions>
          </div>
        ) : null}
        {saved ? <Notice tone="ok" live>Ключ сохранён. Можно писать в чат.</Notice> : null}
      </div>
    </Card>
  );
}

/**
 * R2: shown in the chat while no model is connected. Three ways: a local model (found on this computer), Groq, Gemini.
 * Nothing is connected until the owner presses a button; keys are typed here and never shown again.
 */
export function NoModelScreen({ bridge, currentLocal, onConnected }: { bridge: MagnusBridge; currentLocal: string; onConnected: () => void }) {
  return (
    <section className="ds-stack" aria-label="Модель не подключена" data-testid="no-model">
      <h2 className="settings__title">Модель не подключена</h2>
      <p className="ds-section__desc">У вас пока не подключена ни одна модель. Выберите один из вариантов:</p>
      <SetupWizard bridge={bridge} onChanged={onConnected} />
      <Card>
        <div className="ds-stack" data-testid="no-model-local">
          <h4 className="ds-subtitle">Подключить локальную модель</h4>
          <p className="ds-section__desc">Локальная модель работает на этом компьютере: ваши данные никуда не отправляются. Она медленнее облачных и слабее в сложных задачах.</p>
          <LocalModelFinder bridge={bridge} current={currentLocal} onConnected={onConnected} />
        </div>
      </Card>
      {CLOUD.map((o) => (
        <CloudCard key={o.id} bridge={bridge} option={o} onSaved={onConnected} />
      ))}
      <Notice>Подключить модель можно в любой момент: раздел «Модели и ключи» слева.</Notice>
    </section>
  );
}
