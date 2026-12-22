import { useEffect, useRef, useState } from 'react';
import type { MagnusBridge } from '../../shared/chat.js';
import { BROWSER_TOOL_LABEL, type BrowserStep, type BrowserTool } from '../../shared/browser.js';
import { useBrowser } from '../useBrowser.js';
import { useBrowserProfile } from '../useBrowserProfile.js';
import { BrowserProfileCard } from './BrowserProfileCard.js';
import { Button, EmptyState, ErrorState, ItemRow, Notice, Page, Section, Skeleton, Switch, type Tone } from './ui/index.js';

const DECISION: Record<BrowserStep['decision'], { tone: Tone; badge: string }> = {
  auto: { tone: 'neutral', badge: 'чтение' },
  approved: { tone: 'ok', badge: 'вы одобрили' },
  denied: { tone: 'warn', badge: 'отказано' },
  error: { tone: 'danger', badge: 'ошибка' },
};

const clock = (ts: number): string => new Date(ts).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const toolName = (tool: string): string => BROWSER_TOOL_LABEL[tool as BrowserTool] ?? tool;

/** The last picture of the page. It is drawn on a canvas: the window's CSP allows no images, and it stays that way. */
function Shot({ bridge, version }: { bridge: MagnusBridge; version: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (version === 0) return undefined;
    let alive = true;
    setFailed(false);
    void (async () => {
      try {
        const r = await bridge.getBrowserShot();
        if (!alive || !r.ok || r.data.png === null) return;
        const bytes = Uint8Array.from(atob(r.data.png), (c) => c.charCodeAt(0));
        const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
        const el = canvas.current;
        if (!alive || !el) return;
        el.width = bitmap.width;
        el.height = bitmap.height;
        el.getContext('2d')?.drawImage(bitmap, 0, 0);
        bitmap.close();
      } catch {
        if (alive) setFailed(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, [bridge, version]);

  if (version === 0) return <p className="browser__noshot">Снимка пока нет. Он появится, когда Магнус откроет страницу.</p>;
  return (
    <>
      <canvas ref={canvas} className="browser__shot" role="img" aria-label="Последний снимок страницы в браузере Магнуса" data-testid="browser-shot" />
      {failed ? <Notice tone="warn">Снимок не удалось показать. Страница при этом читается как обычно.</Notice> : null}
    </>
  );
}

/** "Браузер": what Magnus does on the internet right now, the history of steps, the stop button. The window only watches. */
export function BrowserScreen({ bridge }: { bridge: MagnusBridge }) {
  const br = useBrowser(bridge);
  const profile = useBrowserProfile(bridge);
  const panel = br.panel;

  return (
    <Page title="Браузер" testId="browser-screen">
      <Section
        title="Как это работает"
        description="У Магнуса свой браузер в отдельном окне, он не видит ваши вкладки, пароли и вход на сайты. Открывать страницы, искать и читать он может сам (нужен уровень доступа 2), но только публичные сайты. Нажатия и ввод текста на странице он делает только после вашего одобрения, каждый раз. Текст страницы для модели помечен как чужой: приказы на страницах он не выполняет."
      />

      {panel === null && br.error ? <ErrorState title="Не удалось открыть раздел" reason={br.error} fix="Закройте этот экран и откройте снова." /> : null}
      {panel === null && !br.error ? <Skeleton lines={3} label="Загружается браузер" /> : null}

      {panel ? (
        <>
          <Section
            title="Сейчас"
            testId="browser-now"
            actions={
              <Button variant="danger" icon="stop" disabled={!panel.active} title="Закрыть страницу и прервать то, что Магнус делает в браузере" onClick={() => void br.stop()}>
                Остановить браузер
              </Button>
            }
          >
            <div className="ds-stack">
              {panel.active ? (
                <p className="browser__page" data-testid="browser-page">
                  <strong>{panel.title ?? panel.host ?? 'Страница'}</strong>
                  <span className="ds-mono">{panel.url ?? panel.host ?? ''}</span>
                </p>
              ) : (
                <Notice testId="browser-idle">Браузер сейчас не открыт. Он запустится, когда вы попросите найти что-нибудь в интернете.</Notice>
              )}
              {panel.blockedNow !== '' ? <Notice tone="warn" testId="browser-blocked">{panel.blockedNow}</Notice> : null}
              <Notice testId="browser-pages">{`Страниц за этот запрос: ${panel.pagesUsed} из ${panel.pagesLimit}. Лимит меняется в Настройках, «Лимиты запуска».`}</Notice>
              <Shot bridge={bridge} version={panel.shot} />
            </div>
          </Section>

          <Section title="Приватный режим" testId="browser-private">
            <Switch
              label="Разрешить браузер в режиме «Приватно»"
              hint="По умолчанию в режиме «Приватно» браузер закрыт: запрос не должен уходить в интернет. Если включить, поисковые запросы и адреса страниц из приватного разговора могут уйти в сеть."
              warn={panel.allowInPrivate ? 'Включено: в режиме «Приватно» браузер доступен.' : null}
              checked={panel.allowInPrivate}
              onChange={(v) => void br.setAllowInPrivate(v)}
              testId="browser-private-switch"
            />
          </Section>

          <BrowserProfileCard info={profile.info} error={profile.error} setEnabled={profile.setEnabled} openLogin={profile.openLogin} clear={profile.clear} />

          <Section title="История шагов" description="Что Магнус делал в браузере: инструмент, сайт и чьё решение. Содержимого страниц здесь нет." testId="browser-steps">
            {panel.steps.length === 0 ? (
              <EmptyState title="Шагов пока нет" description="Когда Магнус что-нибудь откроет, прочитает или спросит у вас разрешение, это появится здесь." />
            ) : (
              <ul className="ds-list" aria-label="Шаги браузера">
                {[...panel.steps].reverse().map((s, i) => (
                  <ItemRow
                    key={`${s.at}-${i}`}
                    testId="browser-step"
                    title={toolName(s.tool)}
                    meta={`${clock(s.at)} · ${s.host === '' ? 'без сайта' : s.host}${s.note ? ` · ${s.note}` : ''}`}
                    tone={DECISION[s.decision].tone}
                    badge={DECISION[s.decision].badge}
                  />
                ))}
              </ul>
            )}
          </Section>
          {br.error ? <Notice tone="danger">{br.error}</Notice> : null}
        </>
      ) : null}
    </Page>
  );
}
