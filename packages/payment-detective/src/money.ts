// Amounts are compared as whole numbers of the smallest unit, never as floats.
const ZERO = new Set(['BIF','CLP','DJF','GNF','JPY','KMF','KRW','MGA','PYG','RWF','VND','VUV','XAF','XOF','XPF']);
const THREE = new Set(['BHD','IQD','JOD','KWD','LYD','OMR','TND']);

export function decimals(currency: string): number {
  if (ZERO.has(currency)) return 0;
  if (THREE.has(currency)) return 3;
  return 2;
}

/** "AED", "aed" → "AED". Anything that is not three letters → undefined. */
export function cleanCurrency(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const code = value.trim().toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : undefined;
}

/** Converts 200, "200.00" or "1,200.50" to the smallest unit. Returns undefined when it is not a clean amount. */
export function toMinor(value: unknown, currency: string): number | undefined {
  const places = decimals(currency);
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0 || value > 1e12) return undefined;
    const scaled = value * 10 ** places;
    const whole = Math.round(scaled);
    // Tolerates float noise (0.1 + 0.2) but not real extra decimals (200.005).
    return Math.abs(scaled - whole) < 1e-3 && Number.isSafeInteger(whole) ? whole : undefined;
  }
  if (typeof value !== 'string' || value.length > 32) return undefined;
  let text = value.trim();
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(text)) text = text.replaceAll(',', '');
  const match = /^(\d{1,13})(?:\.(\d+))?$/.exec(text);
  if (!match) return undefined;
  const fraction = match[2] ?? '';
  if (/[1-9]/.test(fraction.slice(places))) return undefined;
  const whole = Number(match[1]! + fraction.slice(0, places).padEnd(places, '0'));
  return Number.isSafeInteger(whole) ? whole : undefined;
}

export function formatMoney(minor: number, currency: string): string {
  const places = decimals(currency);
  const digits = String(minor).padStart(places + 1, '0');
  return places === 0 ? `${currency} ${digits}` : `${currency} ${digits.slice(0, -places)}.${digits.slice(-places)}`;
}
