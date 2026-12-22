import type { ChatMessage, ToolNote } from '../../shared/chat.js';
import { parseAttachments } from '../../shared/attachment-view.js';
import { isCompactMarker, summaryOf } from '../../shared/compact.js';
import { looksLikeDoneClaim, looksLikePromise, looksLikeRefusal } from '../../shared/promise-text.js';
import { PRIVATE_LABEL, reasonText, toolsNoteText } from '../texts.js';
import { CopyButton } from './CopyButton.js';
import { Markdown } from './Markdown.js';
import { RememberNote } from './RememberNote.js';
import { StepsSummary } from './StepsFeed.js';

interface Props {
  message: Pick<ChatMessage, 'role' | 'text' | 'private' | 'status' | 'provider' | 'model' | 'fallbacks'> & { tools?: ToolNote[] | undefined; ts?: number; id?: number };
  /** The answer is still being written. */
  live?: boolean;
  /** "Запомнить" is offered only while no request runs (that run may still mark the question private). */
  canRemember?: boolean;
  /** The last message of the thread: its service line stays visible. */
  last?: boolean;
  onRetry?: (() => void) | undefined;
  /** The switch "Авто" is on: a refusal of the model is then not a fact about the access but a miss to repeat. */
  autoOn?: boolean;
}

function UserBody({ text }: { text: string }) {
  const { body, items } = parseAttachments(text);
  return (
    <>
      {body !== '' ? <p className="msg__plain">{body}</p> : null}
      {items.length > 0 ? (
        <ul className="msg__files" aria-label="Вложения">
          {items.map((a, i) => (
            <li key={`${a.file}-${i}`} className="msg__file">
              {a.image ? <img className="msg__thumb" src={`magnus://app/attachment/${encodeURIComponent(a.file)}`} alt={a.name} onError={(e) => (e.currentTarget.hidden = true)} /> : null}
              <span className="msg__filemeta">
                <span className="msg__filename">{a.name}</span>
                <span className="msg__filesize">{a.size}</span>
              </span>
              {a.seen ? (
                <details className="msg__seen">
                  <summary>Что прочитала модель зрения</summary>
                  <p>{a.seen}</p>
                </details>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

const clock = (ts: number): string => new Date(ts).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

/**
 * One message. Mine: a bubble on the right, as wide as the text. Magnus: plain text over the column, no card.
 * Always visible: only what the owner must not miss (private, stopped, error). The service line (copy, remember, model, time,
 * the note about tools) shows on hover or focus, and always under the last message.
 */
export function MessageCard({ message: m, live = false, canRemember = true, last = false, onRetry, autoOn = false }: Props) {
  if (isCompactMarker(m)) {
    return (
      <article className="msg msg--system msg--compact" data-testid="compact-row">
        <details className="msg__compactrow">
          <summary>Контекст сжат: модель теперь видит краткую сводку вместо прежних сообщений, они остались выше в ленте</summary>
          <p>{summaryOf(m.text)}</p>
        </details>
      </article>
    );
  }
  const cls = ['msg', `msg--${m.role}`, m.private ? 'msg--private' : '', m.status !== 'ok' ? `msg--${m.status}` : '', last ? 'msg--last' : ''].filter(Boolean).join(' ');
  const hasTools = m.role === 'assistant' && !live && m.tools !== undefined && m.tools.length > 0;
  const flags = m.private || m.status !== 'ok' || live;
  const noTools = m.role === 'assistant' && !live && m.status === 'ok' && (m.tools === undefined || m.tools.length === 0);
  const emptyPromise = noTools && looksLikePromise(m.text);
  const refusedInAuto = noTools && autoOn && !emptyPromise && looksLikeRefusal(m.text);
  const claimedDone = noTools && autoOn && !emptyPromise && !refusedInAuto && looksLikeDoneClaim(m.text);
  return (
    <article className={cls}>
      {m.role === 'assistant' && !live && m.provider ? (
        <p className="msg__chip" data-testid="answer-model" title="Модель, которая дала этот ответ">
          {m.model ? `${m.provider} · ${m.model}` : m.provider}
        </p>
      ) : null}
      <div className="msg__body">{m.role === 'assistant' ? <Markdown text={m.text} /> : <UserBody text={m.text} />}</div>
      {hasTools ? (
        <StepsSummary tools={m.tools!} />
      ) : null}
      {claimedDone ? (
        <div className="msg__honest" role="status" data-testid="claimed-done">
          <span>Магнус пишет, что всё сделано, но не вызвал ни одного инструмента: скорее всего, ничего не сделано.</span>
          {onRetry ? (
            <button type="button" className="btn" onClick={onRetry}>
              Повторить с полным набором инструментов
            </button>
          ) : null}
        </div>
      ) : null}
      {refusedInAuto ? (
        <div className="msg__honest" role="status" data-testid="auto-refusal">
          <span>Магнус ответил отказом, хотя режим «Авто» включён и инструменты доступны. Скорее всего, это промах модели, а не запрет.</span>
          {onRetry ? (
            <button type="button" className="btn" onClick={onRetry}>
              Повторить с полным набором инструментов
            </button>
          ) : null}
        </div>
      ) : null}
      {emptyPromise ? (
        <div className="msg__honest" role="status" data-testid="empty-promise">
          <span>Магнус пообещал действие, но не вызвал ни одного инструмента: ничего не сделано.</span>
          {onRetry ? (
            <button type="button" className="btn" onClick={onRetry}>
              Повторить с полным набором инструментов
            </button>
          ) : null}
        </div>
      ) : null}
      {flags ? (
        <p className="msg__flags">
          {m.private ? <span className="tag tag--private">{PRIVATE_LABEL}</span> : null}
          {m.status === 'stopped' ? <span className="tag tag--warn">Остановлено</span> : null}
          {m.status === 'error' ? <span className="tag tag--danger">Ошибка</span> : null}
          {live ? <span className="tag">пишет…</span> : null}
        </p>
      ) : null}
      {!live ? (
        <footer className="msg__actions">
          <CopyButton text={m.text} label="Копировать" />
          {m.role === 'user' && !m.private && canRemember && m.id !== undefined && m.id > 0 ? <RememberNote messageId={m.id} text={m.text} /> : null}
          {m.role === 'assistant' && !hasTools ? (
            <span className="msg__toolsnone" data-testid="tools-note">{toolsNoteText(m.tools)}</span>
          ) : null}
          {m.fallbacks?.map((f, i) => (
            <span className="tag tag--skip" key={i}>{`${f.provider}: ${reasonText(f.reason)}`}</span>
          ))}
          {m.ts !== undefined ? <time className="msg__time" dateTime={new Date(m.ts).toISOString()}>{clock(m.ts)}</time> : null}
        </footer>
      ) : null}
    </article>
  );
}
