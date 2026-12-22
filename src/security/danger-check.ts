import type { DangerCategory } from '../app/shared/computer.js';

/**
 * The categories that the "Автомат" mode still asks about through the window on the computer, until the owner turns the question off.
 * By words in the text: a safety net against mistakes, not a proof.
 */
const WINDOWS_SECURITY = [/\bset-mppreference\b/, /\badd-mppreference\b/, /\bdisablerealtimemonitoring\b/, /\bnetsh\s+(advfirewall|firewall)\b/, /\bset-netfirewall(profile|rule)\b/, /\bnew-netfirewallrule\b/, /\bbcdedit\b/, /\bsecedit\b/, /\bauditpol\b/, /\bmanage-bde\b/, /\bdisable-bitlocker\b/, /\bwindows defender\b.*\b(reg|set-item|disable)\b/, /\bdisableantispyware\b/, /\bset-executionpolicy\b.*\b(localmachine)\b/];
const MESSAGE = [/\bsend-mailmessage\b/, /\bsmtp\.(send|client)\b/, /\bsmtpclient\b/, /\bsendmail\b/, /\bsmtplib\b/, /api\.telegram\.org\/bot/, /\b(slack|discord)\.com\/api\/webhooks\b/];
const PASSWORD = [/\bnet\s+user\s+\S+\s+\S+/, /\bconvertto-securestring\b.*-asplaintext/, /\bset-localuser\b.*-password\b/, /\bnew-localuser\b.*-password\b/];
const PAYMENT_WORDS = [/\b(stripe|paypal)\.com\b.*\b(charge|payment)/, /\bcheckout\.(session|create)\b/];

/** Luhn check on a run of 13..19 digits with spaces or dashes between them. */
export function hasCardNumber(text: string): boolean {
  for (const m of text.matchAll(/\b\d(?:[ -]?\d){12,18}\b/g)) {
    const digits = m[0].replace(/\D/g, '');
    let sum = 0;
    for (let i = 0; i < digits.length; i++) {
      let d = Number(digits[digits.length - 1 - i]);
      if (i % 2 === 1) {
        d *= 2;
        if (d > 9) d -= 9;
      }
      sum += d;
    }
    if (sum % 10 === 0) return true;
  }
  return false;
}

export function classifyDanger(tool: string, args: unknown): DangerCategory | undefined {
  // a message in Telegram goes out under the owner's name: the category "message", whatever its text
  if (tool === 'telegram_send') return 'message';
  const a = (args ?? {}) as { command?: unknown; text?: unknown; task?: unknown };
  const raw = typeof a.command === 'string' ? a.command : typeof a.text === 'string' ? a.text : typeof a.task === 'string' ? a.task : '';
  if (raw === '') return undefined;
  if (hasCardNumber(raw)) return 'payment';
  const low = raw.toLowerCase().replace(/\s+/g, ' ');
  if (tool === 'shell_run' || tool === 'admin_run') {
    if (WINDOWS_SECURITY.some((re) => re.test(low))) return 'windows_security';
    if (MESSAGE.some((re) => re.test(low))) return 'message';
    if (PASSWORD.some((re) => re.test(low))) return 'password';
    if (PAYMENT_WORDS.some((re) => re.test(low))) return 'payment';
  }
  return undefined;
}
