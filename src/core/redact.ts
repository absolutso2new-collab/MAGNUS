/**
 * Strips secrets from text before it reaches the console or the action log.
 * Two layers: exact values we know (from env) and common key shapes.
 */
const PATTERNS: RegExp[] = [
  /AIza[0-9A-Za-z_-]{20,}/g, // Google API keys
  /gsk_[0-9A-Za-z]{20,}/g, // Groq keys
  /bot\d{6,}:[0-9A-Za-z_-]{20,}/g, // Telegram bot token inside a URL
  /\d{6,}:[0-9A-Za-z_-]{30,}/g, // bare Telegram token
  /sk-[0-9A-Za-z_-]{20,}/g,
  /(?<=\/\/)[^\s/:@]+:[^\s/@]+@/g, // user:password@ inside any URL (proxy credentials), even short passwords
  /Bearer\s+[0-9A-Za-z._~+/=-]{10,}/gi,
];

export function redact(text: string, secrets: readonly (string | undefined)[]): string {
  let out = text;
  for (const s of secrets) {
    if (s && s.length >= 6) out = out.split(s).join('[REDACTED]');
  }
  for (const re of PATTERNS) out = out.replace(re, '[REDACTED]');
  return out;
}
