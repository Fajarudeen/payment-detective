export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export class GatewayError extends Error {
  constructor(message: string, readonly code: 'auth' | 'rate_limit' | 'unavailable' | 'bad_response') {
    super(message);
    this.name = 'GatewayError';
  }
}

const MAX_BYTES = 1_000_000;

async function readLimited(response: Response): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new GatewayError('The reply was too large.', 'bad_response');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export interface JsonReply { status: number; body: unknown }

/** One request with a time limit, a size limit, no redirects and gentle retries. */
export async function requestJson(
  fetcher: FetchLike, name: string, url: string, init: RequestInit,
  options: { timeoutMs?: number; retries?: number; wait?: (ms: number) => Promise<void> } = {},
): Promise<JsonReply> {
  const { timeoutMs = 15_000, retries = 2 } = options;
  const wait = options.wait ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  for (let attempt = 0; ; attempt++) {
    let failure: GatewayError;
    let pause = 500 * 2 ** attempt;
    try {
      // A redirect could carry the key to another site, so it is never followed. ("manual" also works on Cloudflare; "error" does not.)
      const response = await fetcher(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
      if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
        throw new GatewayError(`${name} tried to redirect the request, so it was stopped.`, 'bad_response');
      }
      const text = await readLimited(response);
      if (response.status === 401 || response.status === 403) {
        throw new GatewayError(`${name} refused the key (HTTP ${response.status}). Check the key, its permissions, and that test/live and country match.`, 'auth');
      }
      if (response.status === 429 || response.status >= 500) {
        const after = Number(response.headers.get('retry-after'));
        if (Number.isFinite(after) && after > 0) pause = Math.min(after * 1000, 10_000);
        failure = new GatewayError(`${name} answered HTTP ${response.status}.`, response.status === 429 ? 'rate_limit' : 'unavailable');
      } else {
        try { return { status: response.status, body: JSON.parse(text) }; }
        catch { throw new GatewayError(`${name} sent a reply that is not JSON (HTTP ${response.status}).`, 'bad_response'); }
      }
    } catch (error) {
      if (error instanceof GatewayError && error.code !== 'unavailable' && error.code !== 'rate_limit') throw error;
      const timedOut = error instanceof Error && error.name === 'TimeoutError';
      failure = error instanceof GatewayError ? error
        : new GatewayError(timedOut ? `${name} did not answer in ${timeoutMs / 1000} seconds.` : `Could not reach ${name}.`, 'unavailable');
    }
    if (attempt >= retries) throw failure;
    await wait(pause);
  }
}

export function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
