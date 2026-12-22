import { useCallback, useEffect, useState } from 'react';
import { useBridge } from '../bridge-context.js';
import { errorText } from '../texts.js';
import { Notice, Section, Switch } from './ui/index.js';

interface State {
  available: boolean;
  enabled: boolean;
}

/** "Запускать вместе с Windows": off by default. Main decides (and only the installed app can turn it on); the window shows what main says. */
export function AutostartCard() {
  const bridge = useBridge();
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void bridge.getAutostart?.().then((r) => {
      if (!alive) return;
      if (r.ok) setState(r.data);
    });
    return () => {
      alive = false;
    };
  }, [bridge]);

  const toggle = useCallback(async () => {
    if (state === null || !state.available) return;
    setError(null);
    const r = await bridge.setAutostart({ value: !state.enabled });
    if (r.ok) setState(r.data);
    else setError(errorText(r.error));
  }, [bridge, state]);

  if (state === null) return null;
  return (
    <Section title="Запуск вместе с Windows" testId="settings-autostart">
      <Switch
        label="Запускать вместе с Windows"
        hint={state.available ? 'Включается только вами. Magnus запустится при входе в систему и сам ничего не делает без ваших одобрений. По умолчанию выключено.' : 'Доступно только в установленной версии (через установщик). В режиме разработки переключатель не действует.'}
        checked={state.enabled}
        disabled={!state.available}
        onChange={() => void toggle()}
      />
      {error ? <Notice tone="danger">{error}</Notice> : null}
    </Section>
  );
}
