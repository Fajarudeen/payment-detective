/** Thrown at start-up when a setting is missing or wrong. The message says how to fix it. */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export function requireKey(value: unknown, what: string, hint: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new ConfigError(`${what} is missing. ${hint}`);
  const key = value.trim();
  if (/\s/.test(key)) throw new ConfigError(`${what} contains a space or line break. Copy it again.`);
  return key;
}
