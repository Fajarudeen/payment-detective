import { appendFile, chmod, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { WebhookEvent } from './types.js';

export interface SeenProblem { orderId: string; firstSeenAt: number; alertedAt?: number | undefined }

export interface RunState {
  /** Problem id → when it was first seen and alerted. */
  seen: Array<[string, SeenProblem]>;
}

/** Where webhook records and alert history live. Write your own to use Redis or a database. */
export interface Store {
  addWebhook(event: WebhookEvent): Promise<void>;
  /** Oldest first. */
  listWebhooks(): Promise<WebhookEvent[]>;
  loadState(): Promise<RunState | undefined>;
  saveState(state: RunState): Promise<void>;
}

const MAX_EVENTS = 20_000;

/** Keeps everything in memory. Simple, but forgotten when your app restarts. */
export function memoryStore(): Store {
  let events: WebhookEvent[] = [];
  let state: RunState | undefined;
  return {
    async addWebhook(event) {
      events.push(event);
      if (events.length > MAX_EVENTS) events = events.slice(-MAX_EVENTS / 2);
    },
    async listWebhooks() { return [...events]; },
    async loadState() { return state; },
    async saveState(next) { state = structuredClone(next); },
  };
}

const text = (value: unknown, max: number) => (typeof value === 'string' && value ? value.slice(0, max) : undefined);

function parseEvent(line: string): WebhookEvent | undefined {
  try {
    const raw = JSON.parse(line) as Record<string, unknown>;
    if (typeof raw['at'] !== 'number' || !['started', 'processed', 'failed', 'rejected'].includes(raw['outcome'] as string)) return undefined;
    return {
      at: raw['at'], outcome: raw['outcome'] as WebhookEvent['outcome'],
      paymentId: text(raw['paymentId'], 200), orderId: text(raw['orderId'], 200), type: text(raw['type'], 80),
      errorKind: text(raw['errorKind'], 20) as WebhookEvent['errorKind'], errorText: text(raw['errorText'], 300),
    };
  } catch { return undefined; }
}

/**
 * Keeps records in a private folder on disk, so they survive restarts. Your web app and a separate
 * worker on the same machine can share it.
 */
export function fileStore(folder: string, options: { maxBytes?: number } = {}): Store {
  if (typeof folder !== 'string' || !folder.trim()) throw new Error('fileStore needs a folder, e.g. fileStore(".payment-detective").');
  const maxBytes = options.maxBytes ?? 5_000_000;
  const current = join(folder, 'webhooks.jsonl');
  const previous = join(folder, 'webhooks.old.jsonl');
  const stateFile = join(folder, 'state.json');
  let ready: Promise<void> | undefined;
  const prepare = () => (ready ??= mkdir(folder, { recursive: true, mode: 0o700 })
    .then(() => chmod(folder, 0o700)).catch((error) => { ready = undefined; throw error; }));
  const read = async (path: string) => {
    try { return await readFile(path, 'utf8'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''; throw error; }
  };
  return {
    async addWebhook(event) {
      await prepare();
      await appendFile(current, `${JSON.stringify(event)}\n`, { mode: 0o600 });
      // Rename instead of rewriting, so a second process can keep adding without losing records.
      const size = await stat(current).then((s) => s.size, () => 0);
      if (size > maxBytes) await rename(current, previous).catch(() => undefined);
    },
    async listWebhooks() {
      const lines = `${await read(previous)}\n${await read(current)}`.split('\n');
      return lines.flatMap((line) => parseEvent(line) ?? []);
    },
    async loadState() {
      const raw = await read(stateFile);
      if (!raw) return undefined;
      try {
        const parsed = JSON.parse(raw) as RunState;
        const seen = (Array.isArray(parsed.seen) ? parsed.seen : []).filter((item) => Array.isArray(item)
          && typeof item[0] === 'string' && typeof item[1]?.firstSeenAt === 'number' && typeof item[1]?.orderId === 'string');
        return { seen };
      } catch { return undefined; }
    },
    async saveState(state) {
      await prepare();
      const temporary = `${stateFile}.${process.pid}.tmp`;
      await writeFile(temporary, JSON.stringify(state), { mode: 0o600 });
      await rename(temporary, stateFile);
    },
  };
}
