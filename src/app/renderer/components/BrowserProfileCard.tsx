import { useState } from 'react';
import { PROFILE_WARNING, type BrowserProfileInfo } from '../../shared/browser.js';
import { Actions, Button, ConfirmDialog, Input, Notice, Section, Switch, useFieldCheck } from './ui/index.js';

interface Props {
  info: BrowserProfileInfo | null;
  error: string | null;
  setEnabled: (enabled: boolean, accepted: boolean) => Promise<void>;
  openLogin: (url: string) => Promise<void>;
  clear: () => Promise<void>;
}

const URL_MESSAGE = 'Нужен адрес, который начинается с https (без логина и пароля в адресе).';
const checkUrl = (value: string): string | undefined => {
  try {
    const u = new URL(value.trim());
    return u.protocol === 'https:' && u.username === '' && u.password === '' ? undefined : URL_MESSAGE;
  } catch {
    return URL_MESSAGE;
  }
};

/** Браузер → «Входы в аккаунты»: the sign-ins of the owner in the browser of Magnus. Off by default, level 3 only. */
export function BrowserProfileCard({ info, error, setEnabled, openLogin, clear }: Props) {
  const [ask, setAsk] = useState<'on' | 'clear' | null>(null);
  const [url, setUrl] = useState('');
  const field = useFieldCheck(checkUrl, 'Укажите адрес сайта.');
  if (info === null) return null;
  const canTurnOn = info.level3 && info.encryption;
  const why = !info.encryption ? 'Системное шифрование (DPAPI) недоступно: входы нельзя хранить безопасно.' : !info.level3 ? 'Доступно только при включённом уровне 3.' : null;
  return (
    <Section
      title="Входы в аккаунты"
      description="Если нужно, чтобы Магнус открывал ваши чаты и аккаунты, вы входите на сайт сами, вручную, а он потом пользуется уже выполненным входом. Это отдельный браузер Магнуса, не профиль Chrome или Edge: ничего не копируется из ваших браузеров."
      testId="browser-profile"
    >
      <div className="ds-stack">
        <Switch
          label="Запоминать мои входы в браузере Магнуса"
          hint="Выключено по умолчанию. Входы хранятся в папке данных Магнуса в зашифрованном виде (шифрование Windows). Используются только пока включён уровень 3."
          warn={why}
          checked={info.enabled}
          disabled={!info.enabled && !canTurnOn}
          onChange={(v) => (v ? setAsk('on') : void setEnabled(false, false))}
          testId="browser-profile-switch"
        />
        <Input
          label="Адрес сайта для входа"
          hint="Откроется отдельное окно: вы входите вручную, агент в этом окне не работает. Агент пароли сам не вводит никогда."
          value={url}
          disabled={!info.enabled}
          error={field.error}
          onFocus={field.onFocus}
          onBlur={field.onBlur}
          onChange={(e) => {
            setUrl(e.target.value);
            field.onInput(e);
          }}
        />
        <Notice tone="warn">{PROFILE_WARNING}</Notice>
        <Notice>Действия в аккаунтах (отправить сообщение, удалить, купить, сменить настройки) всегда идут через окно одобрения. Ввод данных на страницах входа и оплаты Магнусу по-прежнему запрещён.</Notice>
        {error ? <Notice tone="danger">{error}</Notice> : null}
        <Actions>
          <Button
            variant="primary"
            disabled={!info.enabled || !info.level3}
            onClick={() => {
              if (field.check(url)) void openLogin(url.trim());
            }}
          >
            Открыть браузер для входа
          </Button>
          <Button variant="danger" disabled={!info.hasData} onClick={() => setAsk('clear')}>
            Выйти из всех сервисов (очистить профиль)
          </Button>
        </Actions>
      </div>
      <ConfirmDialog
        open={ask === 'on'}
        title="Запоминать ваши входы в браузере Магнуса?"
        description={PROFILE_WARNING}
        confirmLabel="Включить и запоминать"
        onCancel={() => setAsk(null)}
        onConfirm={() => {
          setAsk(null);
          void setEnabled(true, true);
        }}
      />
      <ConfirmDialog
        open={ask === 'clear'}
        title="Выйти из всех сервисов?"
        description="Все сохранённые входы будут стёрты, зашифрованный файл удалится. Чтобы Магнус снова пользовался вашими аккаунтами, придётся войти заново."
        confirmLabel="Очистить профиль"
        onCancel={() => setAsk(null)}
        onConfirm={() => {
          setAsk(null);
          void clear();
        }}
      />
    </Section>
  );
}
