import { useEffect, useRef, useState } from 'react';

/** Puts text on the clipboard. The page API first; if the page may not use it, the old way through a hidden field. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.className = 'sr-only';
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand('copy');
      area.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

const COPY_ICON = 'M9 9h10v11H9z M5 15V4h10';
const CHECK_ICON = 'M5 12.5l4.5 4.5L19 7.5';

interface Props {
  text: string;
  /** "Копировать" by default; a compact button may show only the icon (the name stays for screen readers and the tooltip). */
  label?: string;
  className?: string;
  iconOnly?: boolean;
}

/** "Копировать": the label changes to "Скопировано" for a moment. */
export function CopyButton({ text, label = 'Копировать', className = 'iconbtn', iconOnly = false }: Props) {
  const [done, setDone] = useState<boolean | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const shown = done === true ? 'Скопировано' : done === false ? 'Не удалось' : label;
  return (
    <button
      type="button"
      className={className}
      title={label}
      aria-label={label}
      onClick={() => {
        void copyText(text).then((ok) => {
          setDone(ok);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => setDone(null), 1600);
        });
      }}
    >
      <svg className="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d={done === true ? CHECK_ICON : COPY_ICON} />
      </svg>
      {iconOnly && done === null ? null : <span className="iconbtn__text">{shown}</span>}
    </button>
  );
}
