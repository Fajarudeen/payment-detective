import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { AiOptions, Explanation } from 'payment-detective';
import { check, runScenario, type GATEWAYS, type ScenarioName } from './scenarios.js';
import { choice, HEADERS, HttpError, robots, siteTags, sitemap } from './shared.js';

export interface ServerOptions {
  publicDir: string;
  ai?: AiOptions | undefined;
  /** Most AI requests per day for all visitors together. */
  dailyAiLimit?: number;
  /** Number of trusted proxies in front, e.g. 1 on Render or Coolify. 0 means visitors connect directly. */
  trustedProxies?: number;
  repoUrl?: string | undefined;
  /** The public address, e.g. https://example.com. Link previews need it. */
  siteUrl?: string | undefined;
}

/** Counts requests per visitor per minute. Memory use is limited. */
function limiter(max: number, maxVisitors = 10_000) {
  let minute = 0;
  let counts = new Map<string, number>();
  return (visitor: string) => {
    const current = Math.floor(Date.now() / 60_000);
    if (current !== minute) { minute = current; counts = new Map(); }
    // When the table is full, new visitors share one entry instead of growing it.
    const key = counts.has(visitor) || counts.size < maxVisitors ? visitor : 'everyone else';
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    return count <= max;
  };
}

function visitorOf(request: IncomingMessage, trustedProxies: number): string {
  const direct = request.socket.remoteAddress ?? 'unknown';
  if (trustedProxies <= 0) return direct;
  // Read from the right: only entries added by your own proxies can be trusted.
  const chain = String(request.headers['x-forwarded-for'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return (chain.at(-trustedProxies) ?? direct).slice(0, 64);
}

function readBody(request: IncomingMessage): Promise<unknown> {
  if (!/^application\/json\b/.test(request.headers['content-type'] ?? '')) throw new HttpError(415, 'Send JSON.');
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > 1000) { reject(new HttpError(413, 'Too much data.')); request.pause(); } else chunks.push(chunk);
    });
    request.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new HttpError(400, 'Not valid JSON.')); }
    });
    request.on('error', () => reject(new HttpError(400, 'Request failed.')));
  });
}

export function createDemoServer(options: ServerOptions): Server {
  const { publicDir, ai, dailyAiLimit = 100, trustedProxies = 0 } = options;
  // Link previews need full addresses. They come from settings, never from the visitor's Host header.
  const site = options.siteUrl;
  const page = readFileSync(join(publicDir, 'index.html'), 'utf8').replace('<!-- site address -->', () => siteTags(site));
  const notFound = readFileSync(join(publicDir, '404.html'));
  const day1 = 'public, max-age=86400';
  const asset = (name: string, type: string, cache = day1) => [`/${name}`, { type, body: readFileSync(join(publicDir, name)), cache }] as const;
  // A fixed list of files, read once. No path from a visitor ever touches the disk.
  const font = createRequire(import.meta.url).resolve('@fontsource-variable/google-sans/files/google-sans-latin-wght-normal.woff2');
  const files = new Map<string, { type: string; body: Buffer; cache: string }>([
    ['/', { type: 'text/html; charset=utf-8', body: Buffer.from(page), cache: 'no-cache' }],
    ['/app.js', { type: 'text/javascript; charset=utf-8', body: readFileSync(join(publicDir, 'app.js')), cache: 'no-cache' }],
    ['/style.css', { type: 'text/css; charset=utf-8', body: readFileSync(join(publicDir, 'style.css')), cache: 'no-cache' }],
    asset('icon.svg', 'image/svg+xml'), asset('favicon.ico', 'image/x-icon'), asset('apple-touch-icon.png', 'image/png'),
    asset('icon-192.png', 'image/png'), asset('icon-512.png', 'image/png'), asset('icon-maskable-512.png', 'image/png'), asset('og.png', 'image/png'),
    asset('site.webmanifest', 'application/manifest+json'),
    ['/font.woff2', { type: 'font/woff2', body: readFileSync(font), cache: 'public, max-age=31536000, immutable' }],
    ['/robots.txt', { type: 'text/plain; charset=utf-8', body: Buffer.from(robots(site)), cache: day1 }],
    ...(site ? [['/sitemap.xml', { type: 'application/xml; charset=utf-8', body: Buffer.from(sitemap(site)), cache: day1 }] as const] : []),
  ]);
  const allowRequest = limiter(120);
  const allowAi = limiter(10);
  const answers = new Map<string, Promise<Explanation>>();
  let day = '';
  let usedToday = 0;

  function explain(scenario: ScenarioName, gateway: (typeof GATEWAYS)[number]): Promise<Explanation> {
    if (!ai) throw new HttpError(503, 'AI explanations are switched off on this copy of the demo.');
    const key = `${scenario}:${gateway}`;
    const saved = answers.get(key);
    if (saved) return saved;
    const today = new Date().toISOString().slice(0, 10);
    if (today !== day) { day = today; usedToday = 0; }
    if (usedToday >= dailyAiLimit) throw new HttpError(429, 'The demo has used its AI budget for today. The explanation from the fixed rules is above.');
    usedToday++;
    const answer = (async () => {
      const { detective, report } = await runScenario(scenario, gateway, { ai });
      const finding = report.findings[0];
      if (!finding) throw new HttpError(400, 'There is no problem to explain.');
      try { return await detective.explain(finding); }
      catch (error) {
        console.error('[demo]', error instanceof Error ? error.message.slice(0, 300) : 'AI error');
        throw new HttpError(502, 'The AI did not give an answer that passed the fact check, so it is not shown. The explanation above comes from fixed rules and still holds.');
      }
    })();
    answers.set(key, answer);
    // Forget failures after a short pause, so one error does not last forever or get repeated quickly.
    answer.catch(() => setTimeout(() => answers.delete(key), 30_000).unref());
    return answer;
  }

  // Hosts differ in how many proxies they use, so the first real visit reports the number to set.
  let proxiesReported = false;
  function reportProxies(request: IncomingMessage) {
    if (proxiesReported) return;
    proxiesReported = true;
    const found = String(request.headers['x-forwarded-for'] ?? '').split(',').filter((s) => s.trim()).length;
    console.log(found === trustedProxies ? `[demo] Proxy setting is correct (TRUSTED_PROXIES=${found}).`
      : `[demo] The first visit came through ${found} proxies, but TRUSTED_PROXIES is ${trustedProxies}. If that visit was yours, set TRUSTED_PROXIES=${found}.`);
  }

  const send = (response: ServerResponse, status: number, type: string, body: string | Buffer, extra: Record<string, string> = {}) => {
    response.writeHead(status, { ...HEADERS, 'content-type': type, 'content-length': Buffer.byteLength(body), ...extra });
    response.end(response.req.method === 'HEAD' ? undefined : body);
  };
  const sendJson = (response: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}) =>
    send(response, status, 'application/json; charset=utf-8', JSON.stringify(body), { 'cache-control': 'no-store', ...extra });

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const path = (request.url ?? '/').split('?', 1)[0]!;
    if (path === '/healthz') return sendJson(response, 200, { ok: true });
    if (path === '/') reportProxies(request);
    const visitor = visitorOf(request, trustedProxies);
    if (!allowRequest(visitor)) throw new HttpError(429, 'Too many requests. Wait a minute and try again.');
    if (request.method === 'GET' || request.method === 'HEAD') {
      if (path === '/api/info') return sendJson(response, 200, { ai: Boolean(ai), repoUrl: options.repoUrl ?? null });
      const file = files.get(path);
      if (!file) {
        if (path.startsWith('/api/')) throw new HttpError(404, 'Page not found.');
        return send(response, 404, 'text/html; charset=utf-8', notFound, { 'cache-control': 'no-store' });
      }
      // The sharing image is meant to be shown on other websites.
      return send(response, 200, file.type, file.body, { 'cache-control': file.cache, ...(path === '/og.png' ? { 'cross-origin-resource-policy': 'cross-origin' } : {}) });
    }
    if (path !== '/api/check' && path !== '/api/explain') throw new HttpError(request.method === 'POST' ? 404 : 405, 'Not available.');
    if (request.method !== 'POST') throw new HttpError(405, 'Use POST.');
    // Other websites must not be able to spend this demo's AI budget.
    const site = request.headers['sec-fetch-site'];
    if (site !== undefined && site !== 'same-origin' && site !== 'none') throw new HttpError(403, 'Open the demo page to use this.');
    const wanted = choice(await readBody(request));
    if (path === '/api/check') return sendJson(response, 200, await check(wanted.scenario, wanted.gateway, wanted.fixed));
    if (!allowAi(visitor)) throw new HttpError(429, 'Too many AI requests. Wait a minute and try again.');
    const { summary, whatToCheck } = await explain(wanted.scenario, wanted.gateway);
    return sendJson(response, 200, { summary, whatToCheck });
  }

  const server = createServer({ maxHeaderSize: 8192, requestTimeout: 10_000, headersTimeout: 5000, keepAliveTimeout: 5000, connectionsCheckingInterval: 5000 }, (request, response) => {
    handle(request, response).catch((error: unknown) => {
      const known = error instanceof HttpError;
      if (!known) console.error('[demo]', error instanceof Error ? error.message.slice(0, 300) : 'Unknown error');
      if (response.headersSent) return response.destroy();
      sendJson(response, known ? error.status : 500, { error: known ? error.message : 'Something went wrong. Try again in a minute.' }, known && error.status === 413 ? { connection: 'close' } : {});
    });
  });
  server.maxConnections = 1000;
  return server;
}
