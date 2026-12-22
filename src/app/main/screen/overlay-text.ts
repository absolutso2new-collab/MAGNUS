/** The text of the badge "Магнус управляет компьютером": pure formatting, used by overlay.ts (not tested: needs a real window). */
export function formatRemaining(ms: number | null): string {
  if (ms === null) return 'без ограничения';
  const total = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function badgeText(endsAt: number | null, now: number): string {
  const remaining = endsAt === null ? null : endsAt - now;
  return `Магнус управляет компьютером · Стоп: Ctrl+Alt+Shift+K · осталось ${formatRemaining(remaining)}`;
}
