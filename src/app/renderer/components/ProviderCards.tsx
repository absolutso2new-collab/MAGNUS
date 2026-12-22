import { useCallback, useEffect, useState } from 'react';
import type { MagnusBridge, ModelChoiceInfo, ToolProbeInfo } from '../../shared/chat.js';
import type { ProbeResult } from '../../shared/connections.js';
import { PROVIDER_INFO, type ProviderInfo } from '../../shared/provider-info.js';
import { USAGE_MAX_LIMIT, USAGE_MIN_LIMIT, type UsagePanel } from '../../shared/usage.js';
import { errorText } from '../texts.js';
import { Actions, Badge, Button, Input, Notice, Section, Select, Switch, useFieldCheck } from './ui/index.js';

const VERDICT_TEXT = { ok: '● работает', slow: '◐ медленно', fail: '○ не работает' } as const;
const num = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

/** The state of the cards: the consent, the models, the counter. Everything comes from main; a failure is shown in words. */
function useProviderCards(bridge: MagnusBridge) {
  const [consent, setConsentState] = useState<Record<string, boolean> | null>(null);
  const [models, setModels] = useState<ModelChoiceInfo | null>(null);
  const [usage, setUsage] = useState<UsagePanel | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reloadModels = useCallback(async () => {
    const r = await bridge.getModels();
    if (r.ok) setModels(r.data);
  }, [bridge]);

  useEffect(() => {
    let alive = true;
    void bridge.getConsent().then((r) => alive && (r.ok ? setConsentState(r.data) : setError(errorText(r.error))));
    void bridge.getModels().then((r) => alive && r.ok && setModels(r.data));
    void bridge.getUsage().then((r) => alive && r.ok && setUsage(r.data));
    return () => {
      alive = false;
    };
  }, [bridge]);

  return {
    consent,
    models,
    usage,
    error,
    reloadModels,
    async setConsent(provider: string, value: boolean) {
      setError(null);
      const r = await bridge.setConsent({ provider, value });
      if (r.ok) setConsentState(r.data);
      else setError(errorText(r.error));
    },
    async setModel(provider: string, model: string | null): Promise<boolean> {
      setError(null);
      const r = await bridge.setModel({ provider, model });
      if (!r.ok) {
        setError(errorText(r.error));
        return false;
      }
      setModels(r.data);
      return true;
    },
    async setLimit(provider: string, tokens: number | null): Promise<boolean> {
      setError(null);
      const r = await bridge.setUsageLimit({ provider, tokens });
      if (!r.ok) {
        setError(errorText(r.error));
        return false;
      }
      setUsage(r.data);
      return true;
    },
  };
}

const limitRule = (v: string): string | undefined => {
  if (v === '') return undefined;
  const n = Number(v);
  if (/^\d+$/.test(v) && n >= USAGE_MIN_LIMIT && n <= USAGE_MAX_LIMIT) return undefined;
  return `Лимит: целое число от ${num(USAGE_MIN_LIMIT)} до ${num(USAGE_MAX_LIMIT)} токенов. Впишите число в этих пределах.`;
};

function Card({ info, state, bridge }: { info: ProviderInfo; state: ReturnType<typeof useProviderCards>; bridge: MagnusBridge }) {
  const id = info.id;
  const agreed = state.consent?.[id] === true;
  const [probe, setProbe] = useState<ProbeResult | 'running' | undefined>();
  const [tool, setTool] = useState<ToolProbeInfo | 'running' | undefined>();
  const [problem, setProblem] = useState<string | null>(null);
  const [pick, setPick] = useState('');
  const [pickProblem, setPickProblem] = useState<string | undefined>();
  const [limit, setLimit] = useState('');
  const [limitEmpty, setLimitEmpty] = useState(false);
  const limitField = useFieldCheck(limitRule);

  const chosen = state.models?.chosen[id];
  const options = [...new Set([...(state.models?.lists[id] ?? []), ...(state.models?.known[id] ?? []), ...(chosen ? [chosen] : [])])].sort();
  const row = state.usage?.today.find((r) => r.provider === id);
  const cap = state.usage?.limits[id];

  const runProbe = async () => {
    setProblem(null);
    setProbe('running');
    const r = await bridge.probeConnection({ target: id });
    if (!r.ok) {
      setProbe(undefined);
      setProblem(errorText(r.error));
      return;
    }
    setProbe(r.data);
    if (r.data.models) await state.reloadModels();
  };
  const runTool = async () => {
    setProblem(null);
    setTool('running');
    const r = await bridge.probeTool({ target: id });
    if (!r.ok) {
      setTool(undefined);
      setProblem(errorText(r.error));
      return;
    }
    setTool(r.data);
  };
  const choose = () => {
    if (pick === '') {
      setPickProblem('Выберите модель из списка. Если список пуст, нажмите «Проверить»: он подгрузит модели провайдера.');
      return;
    }
    if (pick === chosen) {
      setPickProblem('Эта модель уже выбрана. Выберите другую или нажмите «Снять».');
      return;
    }
    setPickProblem(undefined);
    void state.setModel(id, pick);
  };
  const saveLimit = () => {
    if (limit === '') {
      setLimitEmpty(true);
      return;
    }
    if (!limitField.check(limit)) return;
    void state.setLimit(id, Number(limit)).then((ok) => ok && setLimit(''));
  };

  return (
    <Section title={info.title} testId={`provider-${id}`} actions={<Badge tone={agreed ? 'ok' : 'warn'}>{agreed ? 'Согласие дано' : 'Нет согласия'}</Badge>}>
      <Notice testId={`provider-${id}-data`}>{info.dataNote}</Notice>
      <Switch
        label={`Согласие: ${info.title}`}
        hint={`Понимаю и разрешаю отправку данных этому провайдеру. Без согласия ключ не передаётся агенту, ничего не отправляется и проверки не работают. Условия прочитаны ${info.checked}; это не юридическая консультация.`}
        checked={agreed}
        disabled={state.consent === null}
        labelOn="Разрешено"
        labelOff="Не разрешено"
        onChange={(v) => void state.setConsent(id, v)}
      />
      <Notice testId={`provider-${id}-consentnote`}>
        Отзыв согласия подействует после текущего запроса: если запрос уже идёт, он закончится с прежними настройками. Новые запросы после отзыва сюда не уходят.
      </Notice>
      {!agreed ? (
        <Notice tone="warn" testId={`provider-${id}-off`}>
          Пока нет согласия, {info.title} не используется: ключ из связки ключей агенту не передаётся. Включите переключатель выше, чтобы начать.
        </Notice>
      ) : (
        <div className="ds-stack provider__body">
          <Notice>Ключ вводится выше, в блоке «Ключи и прокси».</Notice>
          <Actions>
            <Button variant="primary" loading={probe === 'running'} loadingLabel="Проверяю…" title="Один короткий запрос с вашим ключом. Отправляется только по этой кнопке" onClick={() => void runProbe()}>
              {`Проверить ${info.title}`}
            </Button>
            <Button
              loading={tool === 'running'}
              loadingLabel="Проверяю инструмент…"
              disabled={id === 'openrouter' && !chosen}
              title="Один безопасный запрос: модели предлагают инструмент list_dir и смотрят, вызовет ли она его. Ничего не выполняется"
              onClick={() => void runTool()}
            >
              Тест вызова инструмента
            </Button>
          </Actions>
          {probe && probe !== 'running' ? (
            <Notice tone={probe.verdict === 'ok' ? 'ok' : probe.verdict === 'slow' ? 'warn' : 'danger'} testId={`provider-${id}-probe`} live>
              {VERDICT_TEXT[probe.verdict]}
              {probe.ms !== undefined ? ` · ${(probe.ms / 1000).toFixed(1).replace('.', ',')} с` : ''} · {probe.reason}
              {probe.modelsNote ? ` · ${probe.modelsNote}` : ''}
            </Notice>
          ) : null}
          {tool && tool !== 'running' ? (
            <Notice tone={tool.verdict === 'ok' ? 'ok' : 'danger'} testId={`provider-${id}-tool`} live>
              {tool.verdict === 'ok' ? '● инструменты работают' : '○ инструменты не работают'} · {tool.reason}
            </Notice>
          ) : null}

          <Select
            row
            label={`Модель: ${chosen ?? 'не выбрана'}`}
            hint="Модели берутся из списка, который отдаёт провайдер при проверке."
            value={pick}
            error={pickProblem}
            options={[{ value: '', label: '— выберите —' }, ...options.map((m) => ({ value: m, label: m }))]}
            onChange={(e) => {
              setPick(e.target.value);
              setPickProblem(undefined);
            }}
          />
          <Actions>
            <Button variant="primary" onClick={choose}>Выбрать</Button>
            {chosen ? <Button title="Снять выбор модели" onClick={() => void state.setModel(id, null)}>Снять</Button> : null}
          </Actions>
          {id === 'openrouter' && !chosen ? (
            <Notice tone="warn">У OpenRouter нет модели по умолчанию: нажмите «Проверить», выберите модель из списка. Пока она не выбрана, провайдер не используется.</Notice>
          ) : null}

          <Notice testId={`provider-${id}-usage`}>
            Сегодня: вызовов {row?.calls ?? 0}, ошибок {row?.errors ?? 0}, токенов {num(row?.tokens ?? 0)}. Дневной лимит: {cap !== undefined ? `${num(cap)} токенов` : 'нет'}.
          </Notice>
          <Input
            label="Дневной лимит, токенов"
            aria-label={`Дневной лимит токенов: ${info.title}`}
            hint={`Формат: число от ${num(USAGE_MIN_LIMIT)}. Когда токены за день дойдут до лимита, провайдер до завтра пропускается.`}
            inputMode="numeric"
            value={limit}
            error={limitField.error ?? (limitEmpty ? `Впишите дневной лимит: число от ${num(USAGE_MIN_LIMIT)} токенов.` : undefined)}
            onFocus={() => {
              limitField.onFocus();
              setLimitEmpty(false);
            }}
            onBlur={limitField.onBlur}
            onChange={(e) => {
              setLimit(e.target.value.replace(/[^\d]/g, ''));
              limitField.onInput(e);
              setLimitEmpty(false);
            }}
          />
          <Notice testId={`provider-${id}-softlimit`}>
            Мягкий лимит: он проверяется при старте запроса, уже идущий запрос может его превысить, а сам лимит меняете вы сами в любую сторону.
          </Notice>
          <Actions>
            <Button variant="primary" onClick={saveLimit}>Задать лимит</Button>
            {cap !== undefined ? <Button title="Убрать дневной лимит" onClick={() => void state.setLimit(id, null)}>Убрать лимит</Button> : null}
          </Actions>
        </div>
      )}
      {problem ? <Notice tone="danger">{problem}</Notice> : null}
    </Section>
  );
}

/** DeepSeek and OpenRouter: where the data goes, the consent, the check, the model, the counter and the daily cap. */
export function ProviderCards({ bridge }: { bridge: MagnusBridge }) {
  const state = useProviderCards(bridge);
  return (
    <>
      {PROVIDER_INFO.map((info) => (
        <Card key={info.id} info={info} state={state} bridge={bridge} />
      ))}
      {state.error ? <Notice tone="danger">{state.error}</Notice> : null}
    </>
  );
}
