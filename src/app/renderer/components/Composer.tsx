import { useLayoutEffect, useRef, useState, type ClipboardEvent, type DragEvent, type ReactNode, type RefObject } from 'react';
import type { PermissionKey, PermissionsState } from '../../../security/permission-settings.js';
import type { Gauge } from '../../shared/context-gauge.js';
import type { AppState } from '../../shared/chat.js';
import { addFiles, filesOf, sizeLabel } from '../attach-files.js';
import { clampComposerHeight } from '../scroll-logic.js';
import { ContextMeter } from './ContextMeter.js';
import { ModeSelector } from './ModeSelector.js';
import { PermissionsBar } from './PermissionsBar.js';

interface Props {
  state: AppState;
  privateMode: boolean | null;
  onPrivateChange: (value: boolean) => void;
  perms: PermissionsState | null;
  permsError: string | null;
  onSetPerm: (key: PermissionKey, value: boolean) => void;
  value: string;
  onChange: (text: string) => void;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
  onSend: (text: string, isPrivate: boolean, files?: File[]) => Promise<boolean>;
  modelSlot?: ReactNode;
  automatOn?: boolean;
  onAutomat?: (on: boolean) => void;
  auto?: { on: boolean; busy: boolean; disabled: boolean; onChange: (on: boolean) => void } | undefined;
  gauge?: Gauge | undefined;
}

const MAX_LINES = 6;
const LONG_PASTE_CHARS = 4000;

const COMMANDS = [
  { name: '/compact', hint: 'сжать диалог в короткое резюме' },
  { name: '/clear', hint: 'начать новый диалог' },
];

export function Composer({ state, privateMode, onPrivateChange, perms, permsError, onSetPerm, value, onChange, inputRef, onSend, modelSlot, automatOn, onAutomat, auto, gauge }: Props) {
  const [files, setFiles] = useState<File[]>([]);
  const [fileError, setFileError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const canSend = privateMode !== null && state.phase === 'idle' && (value.trim() !== '' || files.length > 0);
  const own = useRef<HTMLTextAreaElement>(null);
  const field = inputRef ?? own;
  const typing = value.trim().toLowerCase();
  const suggestions = files.length === 0 && /^\/[a-z]*$/.test(typing) ? COMMANDS.filter((c) => c.name.startsWith(typing) && c.name !== typing) : [];

  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = 'auto';
    const line = parseFloat(getComputedStyle(el).lineHeight);
    const lineHeight = Number.isFinite(line) && line > 0 ? line : 22;
    el.style.height = `${clampComposerHeight({ scrollHeight: el.scrollHeight, lineHeight, maxLines: MAX_LINES, minLines: 1 })}px`;
  }, [value, field]);

  const take = (incoming: File[]) => {
    if (incoming.length === 0) return;
    const r = addFiles(files, incoming);
    setFiles(r.files);
    setFileError(r.error);
  };

  const submit = async () => {
    if (!canSend) return;
    const sent = value;
    const sentFiles = files;
    onChange('');
    setFiles([]);
    setFileError(null);
    const ok = sentFiles.length > 0 ? await onSend(sent, privateMode === true, sentFiles) : await onSend(sent, privateMode === true);
    if (!ok) {
      onChange(sent);
      setFiles(sentFiles);
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = filesOf(e.clipboardData);
    if (pasted.length === 0) {
      const text = typeof e.clipboardData?.getData === 'function' ? e.clipboardData.getData('text/plain') : '';
      if (text.length > LONG_PASTE_CHARS) {
        e.preventDefault();
        take([new File([text], 'pasted-text.txt', { type: 'text/plain' })]);
      }
      return;
    }
    e.preventDefault();
    take(pasted);
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    take(filesOf(e.dataTransfer));
  };

  const hasFiles = (e: DragEvent<HTMLDivElement>) => Array.from(e.dataTransfer?.types ?? []).includes('Files');

  return (
    <div
      className="composer"
      data-auto={auto?.on === true ? 'on' : undefined}
      data-dragging={dragging ? 'true' : undefined}
      data-testid="composer"
      onDragEnter={(e) => {
        if (hasFiles(e)) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragOver={(e) => {
        if (hasFiles(e)) e.preventDefault();
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={onDrop}
    >
      {files.length > 0 ? (
        <ul className="composer__files" aria-label="Вложения">
          {files.map((f, i) => (
            <li key={`${f.name}-${i}`} className="composer__file" title={f.name}>
              <span className="composer__filename">{f.name || (f.type.startsWith('image/') ? 'Изображение' : 'Файл')}</span>
              <span className="composer__filesize">{sizeLabel(f.size)}</span>
              <button type="button" className="composer__fileremove" aria-label={`Убрать вложение ${f.name}`} onClick={() => setFiles((list) => list.filter((_, j) => j !== i))}>
                ×
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {fileError ? (
        <p className="composer__fileerror" role="alert">
          {fileError}
        </p>
      ) : null}
      {suggestions.length > 0 ? (
        <ul className="composer__commands" aria-label="Команды">
          {suggestions.map((c) => (
            <li key={c.name}>
              <button type="button" onClick={() => onChange(c.name)}>
                <kbd>{c.name}</kbd> {c.hint}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <textarea
        ref={field}
        className="composer__input"
        aria-label="Сообщение"
        placeholder={auto?.on ? 'Что сделать? Например: открой Telegram и напиши маме, что буду в семь' : 'Напишите сообщение…'}
        title="Enter отправляет, Shift+Enter новая строка. Файлы и картинки можно вставить (Ctrl+V) или перетащить сюда"
        rows={1}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onPaste={onPaste}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void submit();
          }
        }}
      />
      <div className="composer__bar">
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          data-testid="composer-file-input"
          onChange={(e) => {
            take(Array.from(e.target.files ?? []));
            e.target.value = '';
          }}
        />
        <button type="button" className="composer__attach" aria-label="Приложить файл" title="Приложить файл, картинку или архив (можно и вставить из буфера)" onClick={() => picker.current?.click()}>
          <svg className="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <path d="M21 11.5l-8.6 8.6a5 5 0 0 1-7-7l8.8-8.8a3.3 3.3 0 0 1 4.7 4.7l-8.8 8.8a1.7 1.7 0 0 1-2.4-2.4l8-8" />
          </svg>
        </button>
        {auto ? null : <PermissionsBar state={perms} error={permsError} onSet={onSetPerm} />}
        <ModeSelector privateMode={privateMode} onPrivateChange={onPrivateChange} {...(auto ? { simple: true } : {})} {...(automatOn !== undefined ? { automatOn } : {})} {...(onAutomat ? { onAutomat } : {})} />
        {modelSlot}
        {gauge ? <ContextMeter gauge={gauge} /> : null}
        <span className="composer__hint" title="Enter — отправить, Shift+Enter — новая строка. Ctrl+Alt+Shift+K — остановить всё, Ctrl+Alt+M — микрофон, Ctrl+Alt+Q — остановить озвучку">
          <kbd>Enter</kbd> отправить · <kbd>Shift+Enter</kbd> перенос
        </span>
        <button type="button" className="sendbtn" aria-label="Отправить" title="Отправить сообщение (Enter)" disabled={!canSend} onClick={() => void submit()}>
          <svg className="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <path d="M12 19V5 M5 12l7-7 7 7" />
          </svg>
        </button>
      </div>
    </div>
  );
}
