import { useEffect, useRef, useState } from 'react';
import type { Gauge } from '../../shared/context-gauge.js';

export function tokensLabel(n: number): string {
  if (n >= 1_000_000) return `${+(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${+(n / 1000).toFixed(1)}k`;
  return String(n);
}

const share = (tokens: number, window: number): number => (window > 0 ? Math.min(100, (tokens / window) * 100) : 0);
const pct = (tokens: number, window: number): string => `${share(tokens, window).toFixed(1).replace('.', ',')} %`;

const ROWS: Array<{ id: 'dialog' | 'system' | 'free'; label: string }> = [
  { id: 'dialog', label: 'Диалог' },
  { id: 'system', label: 'Системный запрос и инструменты' },
  { id: 'free', label: 'Свободно' },
];

export function ContextMeter({ gauge }: { gauge: Gauge }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  const level = gauge.percent >= 90 ? 'high' : gauge.percent >= 70 ? 'mid' : 'low';
  const prefix = gauge.measured ? '' : '≈ ';
  let offset = 0;
  const segments = gauge.parts
    .filter((p) => p.id !== 'free' && p.tokens > 0)
    .map((p) => {
      const width = share(p.tokens, gauge.window);
      const seg = { id: p.id, x: offset, width };
      offset += width;
      return seg;
    });

  return (
    <div className="ctxmeter" ref={root} data-testid="context-meter">
      <button type="button" className="ctxmeter__btn" aria-expanded={open} aria-haspopup="dialog" aria-label={`Контекст: ${prefix}${gauge.percent} %`} title="Контекст: сколько памяти модели занято" onClick={() => setOpen((v) => !v)}>
        <svg className="ctxmeter__mini" viewBox="0 0 100 5" preserveAspectRatio="none" aria-hidden="true" focusable="false">
          <rect className="ctxmeter__track" x="0" y="0" width="100" height="5" />
          <rect className="ctxmeter__fill" data-level={level} x="0" y="0" width={Math.max(gauge.percent, gauge.percent > 0 ? 4 : 0)} height="5" />
        </svg>
        <span>
          {prefix}
          {gauge.percent} %
        </span>
      </button>
      {open ? (
        <div className="ctxmeter__panel" role="dialog" aria-label="Контекст">
          <div className="ctxmeter__title">Контекст</div>
          <div className="ctxmeter__total">
            <strong>
              Использовано: {prefix}
              {gauge.percent} %
            </strong>
            <span>
              {tokensLabel(gauge.used)} / {tokensLabel(gauge.window)}
            </span>
          </div>
          <svg className="ctxmeter__bar" viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true" focusable="false">
            <rect className="ctxmeter__track" x="0" y="0" width="100" height="6" />
            {segments.map((seg) => (
              <rect key={seg.id} className="ctxmeter__seg" data-part={seg.id} x={seg.x} y="0" width={seg.width} height="6" />
            ))}
          </svg>
          <ul className="ctxmeter__rows">
            {ROWS.map((r) => {
              const part = gauge.parts.find((p) => p.id === r.id);
              const tokens = part?.tokens ?? 0;
              return (
                <li key={r.id}>
                  <span className="ctxmeter__dot" data-part={r.id} aria-hidden="true" />
                  <span className="ctxmeter__label">{r.label}</span>
                  <span className="ctxmeter__num">{tokensLabel(tokens)}</span>
                  <span className="ctxmeter__pct">{pct(tokens, gauge.window)}</span>
                </li>
              );
            })}
          </ul>
          <p className="ctxmeter__note">
            {gauge.measured ? 'Размер взят из последнего ответа модели; доля диалога оценена по числу символов.' : 'Пока модель не ответила, показана оценка по тексту диалога, без системного запроса и инструментов.'}
          </p>
          <p className="ctxmeter__note">
            <kbd>/compact</kbd> — сжать диалог в короткое резюме. <kbd>/clear</kbd> — начать новый диалог.
          </p>
        </div>
      ) : null}
    </div>
  );
}
