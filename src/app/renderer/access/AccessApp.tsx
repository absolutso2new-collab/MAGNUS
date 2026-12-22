import { useCallback, useEffect, useRef, useState } from 'react';
import { LEVEL3_CANCEL_LABEL, LEVEL3_CONFIRM_LABEL, LEVEL3_CONSENT_TEXT, LEVEL3_UNLIMITED_WARNING, type AccessBridge, type AccessState, type EnableLevel, type EnableResult } from '../../shared/access.js';
import type { ChallengeBitmap } from '../../shared/challenge.js';
import { ChallengeBox } from '../challenge/ChallengeBox.js';
import { errorText } from '../texts.js';

const REFRESH_MS = 250;

const REFUSED: Record<string, string> = {
  too_early: 'Слишком рано: кнопка включается через 1,5 секунды после показа текста.',
  expired: 'Время подтверждения вышло. Начните заново.',
  no_request: 'Запроса на включение нет. Начните заново.',
  no_folders: 'Сначала выберите хотя бы одну папку.',
  journal_failed: 'Включение не состоялось: не удалось записать его в журнал. Уровень остался первым. Попробуйте позже.',
  stopped: 'Приложение остановлено кнопкой аварийной остановки. Нажмите «Продолжить» в главном окне.',
  code_required: 'Нужен код: введите цифры с картинки и нажмите «Включить».',
  bad_code: 'Код неверный. Посмотрите на картинку ещё раз.',
  locked: 'Три раза неверный код: запрос отменён. Начните заново.',
};

const clock = (ms: number): string => {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
};

type Reply<T> = { ok: true; data: T } | { ok: false; error: string };

/**
 * The access window. Levels 2 and 3 are turned on here and only here, by a real mouse click on a button that works
 * 1.5 s after the text appeared (by the main process clock). Enter and Space never confirm.
 * Level 3 (the whole disk except the forbidden list) lasts one hour; renewing it is a new request and a new click.
 * A folder path is never typed here: the system dialog is opened by the main process.
 */
export function AccessApp({ bridge }: { bridge: AccessBridge }) {
  const [state, setState] = useState<AccessState | null>(null);
  const [mainNow, setMainNow] = useState(0);
  const [marked, setMarked] = useState<string[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [challenge, setChallenge] = useState<ChallengeBitmap | null>(null);
  const [code, setCode] = useState('');
  const busyRef = useRef(false);
  const offsetRef = useRef(0);
  const cancelRef = useRef<HTMLButtonElement>(null);

  const accept = useCallback((s: AccessState) => {
    offsetRef.current = s.now - Date.now(); // the page clock is never trusted: the main clock is
    setState(s);
    setMainNow(s.now);
  }, []);

  useEffect(() => {
    let alive = true;
    void bridge.getState().then((r) => alive && r.ok && accept(r.data));
    void bridge.listMarked().then((r) => alive && r.ok && setMarked(r.data));
    const off = bridge.onUpdate((s) => alive && accept(s));
    const timer = setInterval(() => setMainNow(Date.now() + offsetRef.current), REFRESH_MS);
    return () => {
      alive = false;
      off();
      clearInterval(timer);
    };
  }, [bridge, accept]);

  const pending = state?.pending ?? null;
  const hasPending = pending !== null;
  const pendingKey = pending?.armedAt ?? 0;
  const loadChallenge = useCallback(async () => {
    const r = await bridge.getChallenge();
    setChallenge(r.ok ? r.data : null);
  }, [bridge]);
  useEffect(() => {
    setCode('');
    if (pendingKey === 0) setChallenge(null);
    else void loadChallenge();
  }, [pendingKey, loadChallenge]);
  useEffect(() => {
    if (hasPending) cancelRef.current?.focus(); // the safe answer is the focused one
  }, [hasPending]);

  // Enter never confirms: it is stopped everywhere except on the Cancel button itself
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && e.target !== cancelRef.current) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  /** Runs one call at a time; a failure becomes a note, a new state replaces the old one. */
  const run = async <T,>(call: () => Promise<Reply<T>>, onData: (data: T) => void) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setNote(null);
    try {
      const r = await call();
      if (!r.ok) setNote(errorText(r.error));
      else onData(r.data);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  const takeState = (s: AccessState) => accept(s);

  if (!state) {
    return (
      <div className="ac-shell">
        <p className="ac-empty">Загрузка…</p>
      </div>
    );
  }

  const pick = () =>
    run(
      () => bridge.pickFolder(),
      (r) => {
        if (!r.ok && r.reason === 'rejected') setNote(r.message ?? 'Эту папку выбрать нельзя.');
      },
    );
  const confirm = (level: EnableLevel) =>
    run(
      () => bridge.confirmEnable({ level, ...(challenge ? { code } : {}) }),
      (r: EnableResult) => {
        if (!r.ok) {
          setNote(REFUSED[r.reason] ?? 'Не включено.');
          if (r.reason === 'bad_code') setCode('');
          if (r.reason === 'code_required' || r.reason === 'bad_code') void loadChallenge();
        }
      },
    );

  const armed = pending !== null && pending.armedAt - mainNow <= 0;
  const toArm = pending ? pending.armedAt - mainNow : 0;
  const left = pending ? pending.expiresAt - mainNow : 0;
  const levelTwo = state.level === 2;
  const levelThree = state.level === 3;
  const wanted: EnableLevel = pending?.level ?? 2;
  const untilLeft = levelThree && state.until !== null ? state.until - mainNow : null;

  return (
    <div className="ac-shell">
      <header className="ac-banner">
        <strong>ДОСТУП К ФАЙЛАМ</strong>
        <span>Решает владелец. Модель включить уровень не может.</span>
      </header>
      <main className="ac-main">
        <p className="ac-level" data-testid="level">
          {`Сейчас: уровень ${state.level}`}
        </p>
        {untilLeft !== null ? (
          <p className="ac-countdown" data-testid="level-left" role="timer">
            {`Уровень 3 закончится через ${clock(untilLeft)}. Сам он не продлевается.`}
          </p>
        ) : null}
        <p className="ac-row">
          {levelThree
            ? 'Чтение и запись по всем дискам и папкам, кроме границ Магнуса и хранилища ключей. Каждая запись по-прежнему идёт через окно одобрения и только при включённом тумблере «Запись».'
            : levelTwo
              ? 'Чтение и запись в sandbox, чтение docs и выбранные ниже папки. Каждая запись по-прежнему идёт через окно одобрения.'
              : 'Чтение sandbox и docs, запись только в sandbox. Выбранные папки пока закрыты.'}
        </p>
        <p className="ac-row ac-dim">Чтение вне sandbox работает только в запуске на локальной модели (режим «Приватно», облако выключено или нет ключей).</p>

        <h2 className="ac-h">Выбранные папки</h2>
        {state.folders.length === 0 ? <p className="ac-row ac-dim">Папки не выбраны.</p> : null}
        <ul className="ac-folders">
          {state.folders.map((f) => (
            <li key={f} className="ac-folder">
              <code className="ac-mono">{f}</code>
              <button type="button" className="ac-btn ac-btn--small" disabled={busy} onClick={() => void run(() => bridge.removeFolder({ path: f }), takeState)}>
                Убрать
              </button>
            </li>
          ))}
        </ul>
        <button type="button" className="ac-btn" disabled={busy || state.folders.length >= state.maxFolders} onClick={() => void pick()}>
          Добавить папку…
        </button>
        {levelTwo ? <p className="ac-dim ac-row">Если добавить папку при включённом уровне 2, уровень вернётся на 1 и потребует нового подтверждения.</p> : null}
        <p className="ac-dim ac-row">Нельзя выбрать корень диска, весь профиль пользователя и папку, внутри которой лежит запретное (ключи, пароли, .git, данные приложения, системные каталоги).</p>

        <h2 className="ac-h">Файлы только для «Приватно»</h2>
        <p className="ac-row ac-dim">Файлы, записанные в запуске, где агент читал личные данные вне sandbox. Запуск с облачной моделью их не читает. Метку снимаете только вы.</p>
        {marked.length === 0 ? <p className="ac-row ac-dim">Помеченных файлов нет.</p> : null}
        <ul className="ac-folders" data-testid="marked">
          {marked.map((f) => (
            <li key={f} className="ac-folder">
              <code className="ac-mono">{f}</code>
              <button
                type="button"
                className="ac-btn ac-btn--small"
                disabled={busy}
                onClick={(e) => {
                  // detail 0 = activated from the keyboard (Enter, Space): never a confirmation
                  if (e.detail === 0) return;
                  void run(() => bridge.clearMark({ path: f }), setMarked);
                }}
              >
                Снять метку
              </button>
            </li>
          ))}
        </ul>

        {pending ? (
          <section className="ac-confirm" aria-label="Подтверждение">
            <h2 className="ac-h">Что откроется и на какой срок</h2>
            {wanted === 3 ? (
              <>
                <p className="ac-row" data-testid="consent-text">{LEVEL3_CONSENT_TEXT}</p>
                <p className="ac-row">Всегда закрыто: папка и исходники Магнуса, его данные, хранилище ключей и учётные данные Windows. Запись в системные папки закрыта, пока вы не разрешите её в «Настройках». Создавать программы и писать в автозагрузку вне sandbox нельзя.</p>
                <p className="ac-row">Запись не включается сама: нужен тумблер «Запись» в главном окне, и каждая запись идёт через окно одобрения. Чтение вне sandbox работает только в запуске на локальной модели.</p>
                {state.durationMinutes === null ? (
                  <p className="ac-row" data-testid="unlimited-warning">{LEVEL3_UNLIMITED_WARNING}</p>
                ) : (
                  <p className="ac-row">{`Срок: ${state.durationMinutes} мин с момента нажатия. За 5 минут до конца придёт уведомление. Сам уровень не продлевается: продлить можно только новым подтверждением. Раньше он закончится по кнопке «Выключить доступ уровня 3», «Остановить всё» или при перезапуске приложения (после перезапуска всегда уровень 1).`}</p>
                )}
              </>
            ) : (
              <>
                <p className="ac-row">{`Агент сможет читать файлы и (после вашего одобрения каждой записи) записывать файлы в выбранных папках (${state.folders.length}):`}</p>
                <ul className="ac-folders">
                  {state.folders.map((f) => (
                    <li key={f}>
                      <code className="ac-mono">{f}</code>
                    </li>
                  ))}
                </ul>
                <p className="ac-row">Запретный список (ключи, пароли, .git, данные приложения, системные каталоги) действует всегда. Создавать программы и писать в автозагрузку вне sandbox нельзя.</p>
                <p className="ac-row">Срок: пока вы не нажмёте «Выключить» или «Остановить всё» либо не перезапустите приложение. После перезапуска всегда уровень 1.</p>
              </>
            )}
            <p className="ac-countdown" data-testid="countdown" role="timer">
              {left > 0 ? `Запрос действует ещё ${clock(left)}` : 'Время вышло: запрос будет отменён'}
            </p>
            {challenge ? <ChallengeBox bitmap={challenge} value={code} onChange={setCode} onSubmit={() => armed && !busy && void confirm(wanted)} disabled={busy} /> : null}
            <div className="ac-buttons">
              <button ref={cancelRef} type="button" className="ac-btn ac-btn--cancel" disabled={busy} onClick={() => void run(() => bridge.cancelEnable(), takeState)}>
                {LEVEL3_CANCEL_LABEL}
              </button>
              <button
                type="button"
                className="ac-btn ac-btn--enable"
                disabled={!armed || busy || (challenge !== null && code.length !== 5)}
                onClick={(e) => {
                  // detail 0 = activated from the keyboard (Enter, Space): never a confirmation
                  if (e.detail === 0) return;
                  void confirm(wanted);
                }}
              >
                {wanted === 3
                  ? armed
                    ? LEVEL3_CONFIRM_LABEL
                    : `${LEVEL3_CONFIRM_LABEL} · ждите ${Math.ceil(toArm / 1000)} с`
                  : armed
                    ? `Включить уровень ${wanted}`
                    : `Включить уровень ${wanted} · ждите ${Math.ceil(toArm / 1000)} с`}
              </button>
            </div>
          </section>
        ) : null}

        {note ? <p className="ac-note" role="alert">{note}</p> : null}
      </main>
      <footer className="ac-footer">
        {state.level > 1 ? (
          <button type="button" className="ac-btn" disabled={busy} onClick={() => void run(() => bridge.disable(), takeState)}>
            Выключить (вернуть уровень 1)
          </button>
        ) : null}
        {pending ? null : (
          <>
            {levelTwo ? null : (
              <button type="button" className="ac-btn ac-btn--primary" disabled={busy || state.folders.length === 0} onClick={() => void run(() => bridge.requestEnable({ level: 2 }), takeState)}>
                Включить уровень 2…
              </button>
            )}
            <button type="button" className="ac-btn ac-btn--primary" disabled={busy} onClick={() => void run(() => bridge.requestEnable({ level: 3 }), takeState)}>
              {levelThree ? 'Продлить уровень 3…' : 'Включить уровень 3…'}
            </button>
          </>
        )}
      </footer>
    </div>
  );
}
