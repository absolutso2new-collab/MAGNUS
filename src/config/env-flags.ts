/** Tiny helpers for on/off environment variables. No Node imports: the app window (renderer) type-checks against this folder too. */
export const isOff = (v: string | undefined) => v !== undefined && ['0', 'false', 'off', 'no'].includes(v.trim().toLowerCase());
