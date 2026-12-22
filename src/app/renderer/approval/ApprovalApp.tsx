import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ApprovalBridge, ApprovalSnapshot, ApprovalView } from '../../shared/approval.js';
import { ChallengeBox } from '../challenge/ChallengeBox.js';
import { errorText } from '../texts.js';

const REFRESH_MS = 250;

const REFUSED: Record<string, string> = {
  too_early: 'Слишком рано: кнопка «Разрешить» включается через 1,5 секунды после показа запроса.',
  closed: 'Запрос уже закрыт: на него ответили или время вышло.',
  unknown: 'Такого запроса уже нет.',
  not_allowable: 'Это действие разрешить нельзя: защита отклонила аргументы.',
  code_required: 'Нужен код: введите цифры с картинки и нажмите «Разрешить».',
  bad_code: 'Код неверный. Посмотрите на картинку ещё раз.',
  locked: 'Три раза неверный код: запрос отклонён.',
};

const clock = (ms: number): string => {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
};

function Details({ view }: { view: ApprovalView }) {
  const p = view.preview;
  return (
    <section className="ap-details">
      <h1 className="ap-title">{p.title}</h1>
      {view.private ? <p className="ap-tag">Приватная задача (только локальная модель)</p> : null}
      {p.path ? (
        <p className="ap-row">
          <span className="ap-label">Файл</span>
          <code className="ap-mono">{p.path}</code>
        </p>
      ) : null}
      {p.outsideSandbox ? <p className="ap-tag" role="note">Вне sandbox: это настоящий путь на диске (ссылки раскрыты)</p> : null}
      {p.mode ? <p className="ap-row">{p.mode === 'create' ? 'Новый файл' : 'Перезапись существующего файла'}</p> : null}
      {p.backupNote ? <p className="ap-row ap-mono">{p.backupNote}</p> : null}
      {p.bytes !== undefined ? <p className="ap-row">{`Размер: ${p.bytes} байт`}</p> : null}
      {p.contentSha256 ? <p className="ap-row ap-mono">{`SHA-256: ${p.contentSha256}`}</p> : null}
      {p.pathError ? <p className="ap-problem" role="alert">{p.pathError}</p> : null}
      {p.contentPreview !== undefined ? (
        <>
          <p className="ap-label">Начало содержимого</p>
          <pre className="ap-content">{p.contentPreview}</pre>
          {p.truncated ? <p className="ap-row">{`Обрезано: показана только часть текста (${p.contentPreview.length} символов).`}</p> : null}
        </>
      ) : null}
      {p.rawArgs !== undefined ? (
        <>
          <p className="ap-label">Аргументы</p>
          <pre className="ap-content">{p.rawArgs}</pre>
        </>
      ) : null}
      <p className="ap-ids ap-mono">{`Запрос: ${view.id} · Задача: ${view.runId} · Хэш аргументов: ${view.hashShort}`}</p>
    </section>
  );
}

/**
 * The approval window. It shows what the main process built from the real arguments, as text only.
 * Protection against an accidental click: Decline has the focus, Enter never approves, Allow turns on 1.5 s
 * after the request appeared (by the main process clock) and only reacts to a real mouse click.
 */
export function ApprovalApp({ bridge }: { bridge: ApprovalBridge }) {
  const [state, setState] = useState<{ snapshot: ApprovalSnapshot; offset: number } | null>(null);
  const [mainNow, setMainNow] = useState(0);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState('');
  const busyRef = useRef(false);
  const declineRef = useRef<HTMLButtonElement>(null);
  const offsetRef = useRef(0);

  const accept = useCallback((snapshot: ApprovalSnapshot) => {
    const offset = snapshot.now - Date.now(); // the page clock is never trusted: the main clock is
    offsetRef.current = offset;
    setState({ snapshot, offset });
    setMainNow(snapshot.now);
  }, []);

  const refresh = useCallback(async () => {
    const r = await bridge.getSnapshot();
    if (r.ok) accept(r.data);
  }, [bridge, accept]);

  useEffect(() => {
    let alive = true;
    void bridge.getSnapshot().then((r) => alive && r.ok && accept(r.data));
    const off = bridge.onUpdate((s) => alive && accept(s));
    const timer = setInterval(() => setMainNow(Date.now() + offsetRef.current), REFRESH_MS);
    return () => {
      alive = false;
      off();
      clearInterval(timer);
    };
  }, [bridge, accept]);

  const views = state ? [...state.snapshot.views].sort((a, b) => a.createdAt - b.createdAt) : [];
  const current = views[0];

  // A layout effect on purpose: it runs in the same commit that shows the request, so there is no moment in which the
  // request is visible and the focus is still on the page or on the "Разрешить" of the previous request.
  useLayoutEffect(() => {
    setNote(null);
    setCode('');
    declineRef.current?.focus(); // the safe answer is the focused one
  }, [current?.id]);

  // Enter never approves: it is stopped everywhere except on the Decline button itself
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && e.target !== declineRef.current) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // the emergency stop: one click, no question; it closes this window itself
  const killAll = async () => {
    setNote(null);
    const r = await bridge.killAll();
    if (!r.ok) setNote(errorText(r.error));
  };

  const decide = async (decision: 'allow' | 'decline') => {
    if (!current || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setNote(null);
    try {
      const r = await bridge.decide({ id: current.id, decision, ...(decision === 'allow' && current.challenge ? { code } : {}) });
      if (!r.ok) setNote(errorText(r.error));
      else if (!r.data.ok) {
        setNote(REFUSED[r.data.reason] ?? 'Решение не принято.');
        if (r.data.reason === 'bad_code') setCode('');
        if (r.data.reason !== 'too_early' && r.data.reason !== 'not_allowable') await refresh();
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  if (!current) {
    return (
      <div className="ap-shell">
        <p className="ap-empty">Нет запросов на одобрение.</p>
      </div>
    );
  }

  const left = current.expiresAt - mainNow;
  const toArm = current.armedAt - mainNow;
  const armed = toArm <= 0;
  const canAllow = armed && current.preview.allowable && !busy && (!current.challenge || code.length === 5);

  return (
    <div className="ap-shell">
      <header className="ap-banner">
        <strong>ЗАПРОС НА ОДОБРЕНИЕ</strong>
        <span>Это спрашивает приложение, а не модель. Решайте по данным ниже.</span>
      </header>
      <main className="ap-main">
        <Details view={current} />
      </main>
      <footer className="ap-footer">
        <p className="ap-countdown" data-testid="countdown" role="timer">
          {left > 0 ? `Осталось ${clock(left)}` : 'Время вышло: запрос будет отклонён'}
        </p>
        {views.length > 1 ? <p className="ap-queue">{`Ещё ${views.length - 1} в очереди`}</p> : null}
        {current.challenge ? <ChallengeBox bitmap={current.challenge} value={code} onChange={setCode} onSubmit={() => canAllow && void decide('allow')} disabled={busy} /> : null}
        {note ? <p className="ap-note" role="alert">{note}</p> : null}
        <div className="ap-buttons">
          <button ref={declineRef} type="button" className="ap-btn ap-btn--decline" disabled={busy} onClick={() => void decide('decline')}>
            Отклонить
          </button>
          <button
            type="button"
            className="ap-btn ap-btn--allow"
            disabled={!canAllow}
            onClick={(e) => {
              // detail 0 = activated from the keyboard (Enter, Space): never an approval
              if (e.detail === 0) return;
              void decide('allow');
            }}
          >
            {armed ? 'Разрешить' : `Разрешить · ждите ${Math.ceil(toArm / 1000)} с`}
          </button>
        </div>
        <button type="button" className="ap-btn ap-btn--kill" onClick={() => void killAll()}>
          Остановить всё
        </button>
      </footer>
    </div>
  );
}
