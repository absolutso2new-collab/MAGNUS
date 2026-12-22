import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ChangeEvent,
  type FocusEvent,
  type InputHTMLAttributes,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';

export const ICONS = {
  chat: 'M4 5h16v11H9l-5 4z',
  memory: 'M12 3a6 6 0 0 0-6 6c0 3 2 4 2 7h8c0-3 2-4 2-7a6 6 0 0 0-6-6z M9 20h6',
  logs: 'M6 3h9l3 3v15H6z M9 11h6 M9 15h6',
  models: 'M12 3l9 5-9 5-9-5z M3 13l9 5 9-5',
  tools: 'M8 8h8v8H8z M12 3v5 M12 16v5 M3 12h5 M16 12h5',
  settings: 'M4 8h10 M18 8h2 M4 16h2 M10 16h10 M16 6v4 M8 14v4',
  help: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M9.6 9.4a2.5 2.5 0 1 1 3.6 2.2c-.8.4-1.2 1-1.2 1.9 M12 17.2h.01',
  globe: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M3 12h18 M12 3c2.5 2.6 3.7 5.6 3.7 9s-1.2 6.4-3.7 9c-2.5-2.6-3.7-5.6-3.7-9S9.5 5.6 12 3z',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z M20 20l-4-4',
  close: 'M6 6l12 12 M18 6L6 18',
  plus: 'M12 5v14 M5 12h14',
  check: 'M5 12l5 5 9-10',
  alert: 'M12 4l9 16H3z M12 10v4 M12 17.5h.01',
  info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M12 11v5 M12 7.5h.01',
  stop: 'M7 7h10v10H7z',
  mic: 'M12 4a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V7a3 3 0 0 1 3-3z M6 11a6 6 0 0 0 12 0 M12 17v3',
  lock: 'M7 11V8a5 5 0 0 1 10 0v3 M5 11h14v10H5z',
  key: 'M14 10a4 4 0 1 0-3.9 4H12l1 1h2v2h2v2h3v-3l-5-5z',
  trash: 'M4 7h16 M9 7V4h6v3 M6 7l1 13h10l1-13',
  panel: 'M4 5h16v14H4z M15 5v14',
  arrowDown: 'M12 5v14 M5 12l7 7 7-7',
  arrowUp: 'M12 19V5 M5 12l7-7 7 7',
  chevronRight: 'M9 6l6 6-6 6',
  chevronLeft: 'M15 6l-6 6 6 6',
} as const;

export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 'md' }: { name: IconName; size?: 'sm' | 'md' | 'lg' }) {
  return (
    <svg className={`ds-icon ds-icon--${size}`} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={ICONS[name]} />
    </svg>
  );
}

export function Spinner() {
  return <span className="ds-spinner" aria-hidden="true" />;
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="ds-kbd">{children}</kbd>;
}

export function Tooltip({ text, keys, children }: { text: string; keys?: string; children: ReactNode }) {
  const id = useId();
  return (
    <span className="ds-tip" data-tip-id={id}>
      {children}
      <span className="ds-tip__bubble" role="tooltip" id={id}>
        {text}
        {keys ? <Kbd>{keys}</Kbd> : null}
      </span>
    </span>
  );
}

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  variant?: ButtonVariant;
  size?: 'sm' | 'md';
  icon?: IconName;
  loading?: boolean;
  loadingLabel?: string;
  children: ReactNode;
}

export function Button({ variant = 'secondary', size = 'md', icon, loading = false, loadingLabel, disabled, className, children, type = 'button', ...rest }: ButtonProps) {
  const cls = ['ds-btn', `ds-btn--${variant}`, `ds-btn--${size}`, loading ? 'ds-btn--loading' : '', className ?? ''].filter(Boolean).join(' ');
  return (
    <button {...rest} type={type} className={cls} disabled={disabled === true || loading} aria-busy={loading || undefined}>
      {loading ? <Spinner /> : icon ? <Icon name={icon} size="sm" /> : null}
      <span className="ds-btn__label">{loading && loadingLabel ? loadingLabel : children}</span>
    </button>
  );
}

interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'aria-label'> {
  icon: IconName;
  label: string;
  keys?: string;
  active?: boolean;
}

export function IconButton({ icon, label, keys, active, className, type = 'button', ...rest }: IconButtonProps) {
  return (
    <Tooltip text={label} {...(keys ? { keys } : {})}>
      <button {...rest} type={type} className={['ds-iconbtn', active ? 'ds-iconbtn--on' : '', className ?? ''].filter(Boolean).join(' ')} aria-label={label} aria-pressed={active}>
        <Icon name={icon} />
      </button>
    </Tooltip>
  );
}

interface FieldShellProps {
  label: string;
  hint?: string | undefined;
  error?: string | undefined;
  id: string;
  row?: boolean | undefined;
  errorTestId?: string | undefined;
  children: ReactNode;
}

function FieldShell({ label, hint, error, id, row, errorTestId, children }: FieldShellProps) {
  const msg = error ? (
    <p className="ds-field__msg ds-field__msg--error" id={`${id}-msg`} role="alert" data-testid={errorTestId}>{error}</p>
  ) : hint ? (
    <p className="ds-field__msg" id={`${id}-msg`}>{hint}</p>
  ) : null;
  const cls = ['ds-field', error ? 'ds-field--error' : '', row ? 'ds-field--row' : ''].filter(Boolean).join(' ');
  if (row) {
    return (
      <div className={cls}>
        <div className="ds-field__text">
          <label className="ds-field__label" htmlFor={id}>{label}</label>
          {msg}
        </div>
        {children}
      </div>
    );
  }
  return (
    <div className={cls}>
      <label className="ds-field__label" htmlFor={id}>{label}</label>
      {children}
      {msg}
    </div>
  );
}

interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'id'> {
  label: string;
  hint?: string;
  error?: string;
  errorTestId?: string;
  row?: boolean;
}

export function Input({ label, hint, error, errorTestId, row, className, ...rest }: InputProps) {
  const id = useId();
  const described = error || hint ? `${id}-msg` : undefined;
  return (
    <FieldShell label={label} hint={hint} error={error} id={id} row={row} errorTestId={errorTestId}>
      <input {...rest} id={id} className={['ds-input', className ?? ''].filter(Boolean).join(' ')} aria-invalid={error ? true : undefined} aria-describedby={described} />
    </FieldShell>
  );
}

/**
 * Blur-first validation of one field. Nothing is shown while the field is untouched or being typed in; the first leave checks it;
 * the message goes away at once on focus and on the first corrective keystroke. `check` is for the main button: it shows the message
 * (the button is never disabled) and tells whether the value is fine.
 */
export function useFieldCheck(validate: (value: string) => string | undefined, requiredMessage?: string) {
  const [error, setError] = useState<string | undefined>(undefined);
  const validateRef = useRef(validate);
  validateRef.current = validate;
  const onBlur = useCallback((e: FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => setError(validateRef.current(e.currentTarget.value)), []);
  const onFocus = useCallback(() => setError(undefined), []);
  const onInput = useCallback((_e?: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setError(undefined), []);
  const check = useCallback((value: string): boolean => {
    const message = requiredMessage !== undefined && value.trim() === '' ? requiredMessage : validateRef.current(value);
    setError(message);
    return message === undefined;
  }, [requiredMessage]);
  const clear = useCallback(() => setError(undefined), []);
  return { error, onBlur, onFocus, onInput, check, clear };
}

interface TextareaProps extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'id'> {
  label: string;
  hint?: string;
  error?: string;
}

export function Textarea({ label, hint, error, className, ...rest }: TextareaProps) {
  const id = useId();
  const described = error || hint ? `${id}-msg` : undefined;
  return (
    <FieldShell label={label} hint={hint} error={error} id={id}>
      <textarea {...rest} id={id} className={['ds-input', 'ds-textarea', className ?? ''].filter(Boolean).join(' ')} aria-invalid={error ? true : undefined} aria-describedby={described} />
    </FieldShell>
  );
}

interface SelectProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, 'id' | 'children'> {
  label: string;
  hint?: string;
  error?: string;
  row?: boolean;
  options: ReadonlyArray<{ value: string; label: string }>;
}

export function Select({ label, hint, error, row, options, className, ...rest }: SelectProps) {
  const id = useId();
  const described = error || hint ? `${id}-msg` : undefined;
  return (
    <FieldShell label={label} hint={hint} error={error} id={id} row={row}>
      <select {...rest} id={id} className={['ds-input', 'ds-select', className ?? ''].filter(Boolean).join(' ')} aria-invalid={error ? true : undefined} aria-describedby={described}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
    </FieldShell>
  );
}

interface SwitchProps {
  label: string;
  hint?: string;
  warn?: string | null;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  labelOn?: string;
  labelOff?: string;
  testId?: string;
}

export function Switch({ label, hint, warn, checked, onChange, disabled, labelOn = 'Включено', labelOff = 'Выключено', testId }: SwitchProps) {
  const id = useId();
  const described = [hint ? `${id}-hint` : '', warn ? `${id}-warn` : ''].filter(Boolean).join(' ') || undefined;
  return (
    <div className="ds-switchrow">
      <span className="ds-switchrow__text">
        <label className="ds-switchrow__label" htmlFor={id}>{label}</label>
        {hint ? <span className="ds-switchrow__hint" id={`${id}-hint`}>{hint}</span> : null}
        {warn ? <span className="ds-switchrow__hint ds-switchrow__hint--warn" id={`${id}-warn`}>{warn}</span> : null}
      </span>
      <span className="ds-switchrow__state" aria-hidden="true">{checked ? labelOn : labelOff}</span>
      <button id={id} type="button" role="switch" aria-checked={checked} aria-describedby={described} disabled={disabled} data-testid={testId} className="ds-switch" onClick={() => onChange(!checked)}>
        <span className="ds-switch__knob" />
      </button>
    </div>
  );
}

interface SettingProps {
  label: string;
  hint?: string;
  warn?: string | null;
  htmlFor?: string;
  stacked?: boolean;
  children: ReactNode;
}

export function Setting({ label, hint, warn, htmlFor, stacked = false, children }: SettingProps) {
  const id = useId();
  const cls = stacked ? 'ds-setting ds-setting--stacked' : 'ds-setting';
  const name = htmlFor ? (
    <label className="ds-setting__label" htmlFor={htmlFor}>{label}</label>
  ) : (
    <span className="ds-setting__label" id={`${id}-label`}>{label}</span>
  );
  return (
    <div className={cls} {...(htmlFor ? {} : { role: 'group', 'aria-labelledby': `${id}-label` })}>
      <span className="ds-setting__text">
        {name}
        {hint ? <span className="ds-setting__hint">{hint}</span> : null}
        {warn ? <span className="ds-setting__hint ds-setting__hint--warn">{warn}</span> : null}
      </span>
      <div className="ds-setting__control">{children}</div>
    </div>
  );
}

interface SegmentedProps<T extends string> {
  label: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string; testId?: string }>;
  onChange: (next: T) => void;
  radio?: boolean;
  disabled?: boolean;
}

export function Segmented<T extends string>({ label, value, options, onChange, radio = false, disabled }: SegmentedProps<T>) {
  return (
    <div className="ds-seg" role={radio ? 'radiogroup' : 'group'} aria-label={label}>
      {options.map((o) => {
        const on = value === o.value;
        return (
          <button
            key={o.value}
            type="button"
            {...(radio ? { role: 'radio', 'aria-checked': on } : { 'aria-pressed': on })}
            data-testid={o.testId}
            disabled={disabled}
            className={on ? 'ds-seg__btn ds-seg__btn--on' : 'ds-seg__btn'}
            onClick={() => onChange(o.value)}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

interface RangeProps {
  label: string;
  hint?: string;
  min: number;
  max: number;
  step: number;
  value: number;
  format: (value: number) => string;
  onChange: (next: number) => void;
  testId?: string;
}

export function Range({ label, hint, min, max, step, value, format, onChange, testId }: RangeProps) {
  const id = useId();
  return (
    <Setting label={label} {...(hint ? { hint } : {})} htmlFor={id}>
      <span className="ds-range">
        <input id={id} type="range" min={min} max={max} step={step} value={value} data-testid={testId} onChange={(e) => onChange(Number(e.target.value))} />
        <span className="ds-range__value">{format(value)}</span>
      </span>
    </Setting>
  );
}

export function Notice({ tone = 'info', children, testId, live = false }: { tone?: 'info' | 'warn' | 'danger' | 'ok'; children: ReactNode; testId?: string; live?: boolean }) {
  const role = tone === 'danger' ? 'alert' : live ? 'status' : undefined;
  return (
    <p className={`ds-notice ds-notice--${tone}`} role={role} data-testid={testId}>
      {children}
    </p>
  );
}

export function Actions({ children, end = false }: { children: ReactNode; end?: boolean }) {
  return <div className={end ? 'ds-actions ds-actions--end' : 'ds-actions'}>{children}</div>;
}

interface ItemRowProps {
  title: ReactNode;
  meta?: ReactNode;
  tone?: Tone;
  badge?: string;
  actions?: ReactNode;
  testId?: string;
  muted?: boolean;
}

export function ItemRow({ title, meta, tone = 'neutral', badge, actions, testId, muted = false }: ItemRowProps) {
  return (
    <li className={muted ? 'ds-item ds-item--muted' : 'ds-item'} data-testid={testId}>
      <StatusDot tone={tone} />
      <span className="ds-item__text">
        <span className="ds-item__title">{title}</span>
        {meta ? <span className="ds-item__meta">{meta}</span> : null}
      </span>
      {badge ? <Badge tone={tone}>{badge}</Badge> : null}
      {actions ? <span className="ds-item__actions">{actions}</span> : null}
    </li>
  );
}

export function Page({ title, actions, wide = false, testId, children }: { title: string; actions?: ReactNode; wide?: boolean; testId?: string; children: ReactNode }) {
  return (
    <div className={wide ? 'settings settings--wide ds-page' : 'settings ds-page'} data-testid={testId}>
      <header className="page__head ds-page__head">
        <h2 className="settings__title">{title}</h2>
        {actions ? <div className="ds-page__actions">{actions}</div> : null}
      </header>
      {children}
    </div>
  );
}

interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'id'> {
  label: string;
  hint?: string;
}

export function Checkbox({ label, hint, className, ...rest }: CheckboxProps) {
  const id = useId();
  return (
    <div className={['ds-check', className ?? ''].filter(Boolean).join(' ')}>
      <input {...rest} id={id} type="checkbox" className="ds-check__box" aria-describedby={hint ? `${id}-hint` : undefined} />
      <label htmlFor={id} className="ds-check__label">{label}</label>
      {hint ? <span className="ds-check__hint" id={`${id}-hint`}>{hint}</span> : null}
    </div>
  );
}

export function Section({ title, description, actions, children, testId }: { title: string; description?: string; actions?: ReactNode; children?: ReactNode; testId?: string }) {
  const id = useId();
  return (
    <section className="ds-section" aria-labelledby={id} data-testid={testId}>
      <header className="ds-section__head">
        <div className="ds-section__titles">
          <h3 className="ds-section__title" id={id}>{title}</h3>
          {description ? <p className="ds-section__desc">{description}</p> : null}
        </div>
        {actions ? <div className="ds-section__actions">{actions}</div> : null}
      </header>
      {children ? <div className="ds-section__body">{children}</div> : null}
    </section>
  );
}

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={['ds-card', className ?? ''].filter(Boolean).join(' ')}>{children}</div>;
}

export interface TabItem<T extends string> {
  id: T;
  label: string;
}

interface TabsProps<T extends string> {
  items: ReadonlyArray<TabItem<T>>;
  value: T;
  onChange: (id: T) => void;
  label: string;
  idPrefix?: string;
}

export function Tabs<T extends string>({ items, value, onChange, label, idPrefix = 'tab' }: TabsProps<T>) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const onKey = (e: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    let next = -1;
    if (e.key === 'ArrowRight') next = (index + 1) % items.length;
    else if (e.key === 'ArrowLeft') next = (index - 1 + items.length) % items.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = items.length - 1;
    if (next < 0) return;
    e.preventDefault();
    const target = items[next];
    if (!target) return;
    onChange(target.id);
    refs.current[next]?.focus();
  };
  return (
    <div className="ds-tabs" role="tablist" aria-label={label}>
      {items.map((t, i) => (
        <button
          key={t.id}
          ref={(el) => {
            refs.current[i] = el;
          }}
          type="button"
          role="tab"
          id={`${idPrefix}-${t.id}`}
          aria-selected={value === t.id}
          aria-controls={`${idPrefix}-panel`}
          tabIndex={value === t.id ? 0 : -1}
          className={value === t.id ? 'ds-tabs__tab ds-tabs__tab--on' : 'ds-tabs__tab'}
          onClick={() => onChange(t.id)}
          onKeyDown={(e) => onKey(e, i)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

export type Tone = 'neutral' | 'accent' | 'ok' | 'warn' | 'danger';

export function Badge({ tone = 'neutral', children, testId }: { tone?: Tone; children: ReactNode; testId?: string }) {
  return <span className={`ds-badge ds-badge--${tone}`} data-testid={testId}>{children}</span>;
}

export function StatusDot({ tone = 'neutral' }: { tone?: Tone }) {
  return <span className={`ds-dot ds-dot--${tone}`} aria-hidden="true" />;
}

interface ToastProps {
  tone?: 'info' | 'ok' | 'warn' | 'danger';
  children: ReactNode;
  action?: { label: string; onClick: () => void };
  onClose?: () => void;
}

export function Toast({ tone = 'info', children, action, onClose }: ToastProps) {
  return (
    <div className={`ds-toast ds-toast--${tone}`} role={tone === 'danger' ? 'alert' : 'status'}>
      <Icon name={tone === 'ok' ? 'check' : tone === 'info' ? 'info' : 'alert'} />
      <span className="ds-toast__text">{children}</span>
      {action ? <Button size="sm" variant="ghost" onClick={action.onClick}>{action.label}</Button> : null}
      {onClose ? <IconButton icon="close" label="Закрыть уведомление" onClick={onClose} /> : null}
    </div>
  );
}

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

function useOverlay(open: boolean, onClose: () => void, initialSelector?: string) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) return undefined;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const node = ref.current;
    const first = initialSelector ? node?.querySelector<HTMLElement>(initialSelector) : null;
    (first ?? node?.querySelector<HTMLElement>(FOCUSABLE) ?? node)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeRef.current();
        return;
      }
      if (e.key !== 'Tab' || !node) return;
      const items = Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (items.length === 0) {
        e.preventDefault();
        return;
      }
      const head = items[0]!;
      const tail = items[items.length - 1]!;
      if (e.shiftKey && document.activeElement === head) {
        e.preventDefault();
        tail.focus();
      } else if (!e.shiftKey && document.activeElement === tail) {
        e.preventDefault();
        head.focus();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      trigger?.focus();
    };
  }, [open, initialSelector]);
  return ref;
}

interface DialogProps {
  open: boolean;
  title: string;
  onClose: () => void;
  children?: ReactNode;
  footer?: ReactNode;
  initialFocus?: string;
}

const EXIT_MS = 150;

/** Keeps a closed overlay on screen for the length of its exit animation. Without animation support (or with motion off) it leaves at once. */
export function usePresence(open: boolean): { mounted: boolean; closing: boolean } {
  const [mounted, setMounted] = useState(open);
  useEffect(() => {
    if (open) {
      setMounted(true);
      return undefined;
    }
    const animated = typeof window.matchMedia === 'function' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches && document.documentElement.dataset.motion !== 'reduced';
    if (!animated) {
      setMounted(false);
      return undefined;
    }
    const t = setTimeout(() => setMounted(false), EXIT_MS);
    return () => clearTimeout(t);
  }, [open]);
  return { mounted: open || mounted, closing: !open };
}

export function Dialog({ open, title, onClose, children, footer, initialFocus }: DialogProps) {
  const ref = useOverlay(open, onClose, initialFocus);
  const id = useId();
  const { mounted, closing } = usePresence(open);
  if (!mounted) return null;
  return (
    <div className="ds-scrim" data-state={closing ? 'closing' : 'open'} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="ds-dialog" role="dialog" aria-modal="true" aria-labelledby={id} ref={ref} tabIndex={-1}>
        <h2 className="ds-dialog__title" id={id}>{title}</h2>
        {children ? <div className="ds-dialog__body">{children}</div> : null}
        {footer ? <div className="ds-dialog__footer">{footer}</div> : null}
      </div>
    </div>
  );
}

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  cancelLabel?: string;
}

export function ConfirmDialog({ open, title, description, confirmLabel, onConfirm, onCancel, cancelLabel = 'Отмена' }: ConfirmDialogProps) {
  return (
    <Dialog
      open={open}
      title={title}
      onClose={onCancel}
      initialFocus="[data-cancel]"
      footer={
        <>
          <Button data-cancel="" variant="secondary" onClick={onCancel}>{cancelLabel}</Button>
          <Button variant="danger" onClick={onConfirm}>{confirmLabel}</Button>
        </>
      }
    >
      <p className="ds-dialog__text">{description}</p>
    </Dialog>
  );
}

interface DrawerProps {
  open: boolean;
  title: string;
  onClose: () => void;
  children?: ReactNode;
}

export function Drawer({ open, title, onClose, children }: DrawerProps) {
  const ref = useOverlay(open, onClose);
  const id = useId();
  const { mounted, closing } = usePresence(open);
  if (!mounted) return null;
  return (
    <aside className="ds-drawer" data-state={closing ? 'closing' : 'open'} role="dialog" aria-modal="false" aria-labelledby={id} ref={ref} tabIndex={-1}>
      <header className="ds-drawer__head">
        <h2 className="ds-drawer__title" id={id}>{title}</h2>
        <IconButton icon="close" label="Закрыть панель" keys="Esc" onClick={onClose} />
      </header>
      <div className="ds-drawer__body">{children}</div>
    </aside>
  );
}

interface EmptyStateProps {
  title: string;
  description: string;
  action?: { label: string; onClick: () => void; icon?: IconName; disabled?: boolean; testId?: string };
  secondary?: { label: string; onClick: () => void };
  icon?: IconName;
  children?: ReactNode;
}

export function EmptyState({ title, description, action, secondary, icon, children }: EmptyStateProps) {
  return (
    <div className="ds-empty" data-testid="ds-empty">
      {icon ? <Icon name={icon} size="lg" /> : null}
      <h3 className="ds-empty__title">{title}</h3>
      <p className="ds-empty__text">{description}</p>
      {children}
      {action || secondary ? (
        <div className="ds-empty__actions">
          {action ? <Button variant="primary" {...(action.icon ? { icon: action.icon } : {})} {...(action.disabled ? { disabled: true } : {})} data-testid={action.testId} onClick={action.onClick}>{action.label}</Button> : null}
          {secondary ? <Button variant="ghost" onClick={secondary.onClick}>{secondary.label}</Button> : null}
        </div>
      ) : null}
    </div>
  );
}

interface ErrorStateProps {
  title: string;
  reason: string;
  fix: string;
  retry?: { label: string; onClick: () => void };
}

export function ErrorState({ title, reason, fix, retry }: ErrorStateProps) {
  return (
    <div className="ds-error" role="alert" data-testid="ds-error">
      <Icon name="alert" />
      <div className="ds-error__text">
        <h3 className="ds-error__title">{title}</h3>
        <p className="ds-error__reason">{reason}</p>
        <p className="ds-error__fix">{fix}</p>
      </div>
      {retry ? <Button onClick={retry.onClick}>{retry.label}</Button> : null}
    </div>
  );
}

export function Skeleton({ lines = 3, label = 'Загружается' }: { lines?: number; label?: string }) {
  return (
    <div className="ds-skeleton" role="status" aria-label={label} data-testid="ds-skeleton">
      {Array.from({ length: lines }, (_, i) => (
        <span key={i} className={i === lines - 1 ? 'ds-skeleton__line ds-skeleton__line--short' : 'ds-skeleton__line'} />
      ))}
    </div>
  );
}
