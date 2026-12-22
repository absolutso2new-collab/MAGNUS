import { useEffect, useRef } from 'react';
import type { ChallengeBitmap } from '../../shared/challenge.js';

const SCALE = 6;

/**
 * F2: the code of the owner, drawn from bits on a canvas. There is no text and no image file in the page for a program to read, and the
 * window is hidden from screen capture by the main process. The owner reads the digits and types them in the field.
 */
export function ChallengeBox({ bitmap, value, onChange, onSubmit, inputRef, disabled }: { bitmap: ChallengeBitmap; value: string; onChange: (v: string) => void; onSubmit: () => void; inputRef?: React.RefObject<HTMLInputElement | null>; disabled?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = canvas.current;
    const ctx = c?.getContext('2d');
    if (!c || !ctx) return;
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.fillStyle = getComputedStyle(c).color;
    for (let y = 0; y < bitmap.h; y++) for (let x = 0; x < bitmap.w; x++) if (bitmap.bits[y * bitmap.w + x] === '1') ctx.fillRect(x * SCALE, y * SCALE, SCALE, SCALE);
  }, [bitmap]);
  return (
    <div className="ch-box" data-testid="challenge">
      <canvas ref={canvas} className="ch-canvas" width={bitmap.w * SCALE} height={bitmap.h * SCALE} aria-hidden="true" />
      <label className="ch-label">
        <span>Введите цифры с картинки, чтобы разрешить</span>
        <input
          ref={inputRef}
          className="ch-input"
          type="text"
          inputMode="numeric"
          autoComplete="off"
          spellCheck={false}
          maxLength={5}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 5))}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              if (value.length === 5) onSubmit();
            }
          }}
        />
      </label>
    </div>
  );
}
