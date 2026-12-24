import type { ErrorKind } from './types.js';

/** Removes control characters, so text can't forge log lines, colours or alert formatting. */
export function cleanText(value: unknown, max = 200): string {
  let text: string;
  try { text = typeof value === 'string' ? value : String(value); } catch { text = '[unreadable]'; }
  // Cut early so a huge string can't slow the patterns below.
  return text.slice(0, max * 4)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]+/g, ' ')
    .trim().slice(0, max);
}

const PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(?:sk|rk|pk|whsec)_[A-Za-z0-9_]{6,}/g, '[secret]'],
  [/\bsk-[A-Za-z0-9_-]{8,}/g, '[secret]'],
  [/\beyJ[A-Za-z0-9_-]{5,}(?:\.[A-Za-z0-9_-]+){0,2}/g, '[secret]'],
  [/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, '$1 [secret]'],
  [/\b(password|passwd|pwd|secret|token|api[_-]?key|authkey|authorization)(["']?\s*[:=]\s*["']?)[^\s"',;&]{1,200}/gi, '$1$2[secret]'],
  [/\b([a-z][a-z0-9+.-]{1,20}:\/\/)[^\s/@]{1,200}@/gi, '$1[secret]@'],
  [/[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){1,6}/g, '[email]'],
  [/\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){3,7}(?: ?[A-Z0-9]{1,3})?\b/g, '[iban]'],
  [/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[ip]'],
  // Cards, phone numbers, Emirates IDs: any run of 8 or more digits, with common separators.
  [/\+?\d(?:[ ().-]{0,2}\d){7,}/g, '[number]'],
];

/** Masks emails, phone and card numbers, IBANs, IPs and secrets. Names cannot be detected reliably. */
export function maskText(value: unknown, max = 300): string {
  let text = cleanText(value, max * 2);
  for (const [pattern, label] of PATTERNS) text = text.replace(pattern, label);
  return text.slice(0, max);
}

export function errorMessage(error: unknown): string {
  try {
    if (error instanceof Error) return `${error.name}: ${error.message}`;
    if (typeof error === 'string') return error;
    if (error && typeof error === 'object' && 'message' in error) return String((error as { message: unknown }).message);
    return String(error);
  } catch { return 'Unknown error'; }
}

/** Turns an error into one fixed label. Only this label, never the message, can reach the AI. */
export function classifyError(error: unknown): ErrorKind {
  const text = cleanText(errorMessage(error), 1000).toLowerCase();
  if (/signature|hmac|webhook secret/.test(text)) return 'signature';
  if (/timed? ?out|etimedout|deadline|aborterror/.test(text)) return 'timeout';
  if (/econnrefused|econnreset|enotfound|fetch failed|socket|network|eai_again/.test(text)) return 'network';
  if (/sql|duplicate entry|deadlock|mongo|prisma|knex|er_[a-z]|constraint|database|\bpool\b/.test(text)) return 'database';
  if (/validation|invalid|required|zod|schema/.test(text)) return 'validation';
  if (/typeerror|referenceerror|rangeerror|undefined|is not a function|null/.test(text)) return 'code_error';
  if (/\b[45]\d\d\b|http/.test(text)) return 'http_error';
  return 'unknown';
}

/** Returns a function that removes known secrets from any message. */
export function secretScrubber(secrets: ReadonlyArray<string | undefined>): (message: unknown) => string {
  const known = secrets.filter((s): s is string => typeof s === 'string' && s.length >= 4);
  return (message) => {
    let text = errorMessage(message).slice(0, 4000);
    for (const secret of known) text = text.split(secret).join('[secret]');
    return maskText(text);
  };
}
