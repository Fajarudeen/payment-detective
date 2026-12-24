// The demo on Cloudflare Workers. Cloudflare serves the page files; this handles the rest.
import { DurableObject } from 'cloudflare:workers';
import type { AiOptions } from 'payment-detective';
import { check, runScenario, type GATEWAYS, type CheckResult, type ScenarioName } from './scenarios.js';
import { choice, HEADERS, HttpError, robots, siteTags, sitemap } from './shared.js';

type GatewayName = (typeof GATEWAYS)[number];
interface Limit { limit(options: { key: string }): Promise<{ success: boolean }> }
type Answer = { summary: string; whatToCheck: string[] } | { status: number; error: string };
export interface Env {
  ASSETS: { fetch(request: Request | string): Promise<Response> };
  CHECK_LIMIT: Limit;
  AI_LIMIT: Limit;
  EXPLAINER: { idFromName(name: string): unknown; get(id: unknown): { explain(scenario: string, gateway: string): Promise<Answer> } };
  ANTHROPIC_API_KEY?: string;
  OPENAI_API_KEY?: string;
  AI_MODEL?: string;
  AI_BASE_URL?: string;
  REPO_URL?: string;
  DAILY_AI_LIMIT?: string;
}

/** The same settings as the Node.js version. */
function aiSettings(env: Env): AiOptions | undefined {
  const [claude, other, model, baseUrl] = [env.ANTHROPIC_API_KEY, env.OPENAI_API_KEY, env.AI_MODEL, env.AI_BASE_URL].map((value) => value?.trim() || undefined);
  if (claude) return { provider: 'anthropic', apiKey: claude, ...(model ? { model } : {}) };
  if (other && model) return { provider: 'openai', apiKey: other, model, ...(baseUrl ? { baseUrl } : {}) };
  return undefined;
}

/** One copy for the whole world. It saves each answer and counts the daily AI budget, so neither can be bypassed. */
export class Explainer extends DurableObject<Env> {
  private running = new Map<string, Promise<Answer>>();
  private failedAt = new Map<string, number>();

  async explain(scenario: string, gateway: string): Promise<Answer> {
    const key = `answer:${scenario}:${gateway}`;
    const saved = await this.ctx.storage.get<Answer>(key);
    if (saved) return saved;
    let job = this.running.get(key);
    if (!job) {
      job = this.ask(key, scenario as ScenarioName, gateway as GatewayName).finally(() => this.running.delete(key));
      this.running.set(key, job);
    }
    return job;
  }

  private async ask(key: string, scenario: ScenarioName, gateway: GatewayName): Promise<Answer> {
    const failed = { status: 502, error: 'The AI did not give an answer that passed the fact check, so it is not shown. The explanation above comes from fixed rules and still holds.' };
    if (Date.now() - (this.failedAt.get(key) ?? 0) < 30_000) return failed;
    const day = `used:${new Date().toISOString().slice(0, 10)}`;
    const used = (await this.ctx.storage.get<number>(day)) ?? 0;
    const limit = Number(this.env.DAILY_AI_LIMIT ?? 50);
    if (!(used < limit)) return { status: 429, error: 'The demo has used its AI budget for today. The explanation from the fixed rules is above.' };
    await this.ctx.storage.put(day, used + 1);
    try {
      const { detective, report } = await runScenario(scenario, gateway, { ai: aiSettings(this.env)! });
      const finding = report.findings[0];
      if (!finding) return { status: 400, error: 'There is no problem to explain.' };
      const { summary, whatToCheck } = await detective.explain(finding);
      const answer = { summary, whatToCheck };
      await this.ctx.storage.put(key, answer);
      return answer;
    } catch (error) {
      this.failedAt.set(key, Date.now());
      console.error('[demo]', error instanceof Error ? error.message.slice(0, 300) : 'AI error');
      return failed;
    }
  }
}

// The answers never change, so each one is worked out only once.
const checks = new Map<string, Promise<CheckResult>>();

async function readJson(request: Request): Promise<unknown> {
  if (!/^application\/json\b/.test(request.headers.get('content-type') ?? '')) throw new HttpError(415, 'Send JSON.');
  if (Number(request.headers.get('content-length') ?? 0) > 1000) throw new HttpError(413, 'Too much data.');
  const reader = request.body?.getReader();
  let text = '';
  const decoder = new TextDecoder();
  for (;;) {
    const part = await reader?.read();
    if (!part || part.done) break;
    text += decoder.decode(part.value, { stream: true });
    if (text.length > 1000) { void reader?.cancel(); throw new HttpError(413, 'Too much data.'); }
  }
  try { return JSON.parse(text); } catch { throw new HttpError(400, 'Not valid JSON.'); }
}

function reply(status: number, type: string, body: string | null, cache = 'no-store'): Response {
  return new Response(body, { status, headers: { ...HEADERS, 'content-type': `${type}; charset=utf-8`, 'cache-control': cache } });
}
const json = (status: number, body: unknown) => reply(status, 'application/json', JSON.stringify(body));

async function handle(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  // Cloudflare only sends requests for this site's own addresses here, so this can be trusted.
  const site = url.protocol === 'https:' ? url.origin : undefined;
  const aiOn = aiSettings(env) !== undefined;
  const visitor = request.headers.get('cf-connecting-ip') ?? 'unknown';
  if (request.method === 'GET' || request.method === 'HEAD') {
    switch (url.pathname) {
      case '/healthz': return json(200, { ok: true });
      case '/api/info': return json(200, { ai: aiOn, repoUrl: env.REPO_URL ?? null });
      case '/robots.txt': return reply(200, 'text/plain', robots(site), 'public, max-age=86400');
      case '/sitemap.xml': if (site) return reply(200, 'application/xml', sitemap(site), 'public, max-age=86400'); break;
      case '/': {
        const page = await (await env.ASSETS.fetch(new URL('/', url).href)).text();
        return reply(200, 'text/html', page.replace('<!-- site address -->', () => siteTags(site)), 'no-cache');
      }
      case '/index.html': return Response.redirect(new URL('/', url).href, 301);
    }
    throw new HttpError(404, 'Page not found.');
  }
  if (url.pathname !== '/api/check' && url.pathname !== '/api/explain') throw new HttpError(request.method === 'POST' ? 404 : 405, 'Not available.');
  if (request.method !== 'POST') throw new HttpError(405, 'Use POST.');
  const from = request.headers.get('sec-fetch-site');
  if (from !== null && from !== 'same-origin' && from !== 'none') throw new HttpError(403, 'Open the demo page to use this.');
  if (!(await env.CHECK_LIMIT.limit({ key: visitor })).success) throw new HttpError(429, 'Too many requests. Wait a minute and try again.');
  const { scenario, gateway, fixed } = choice(await readJson(request));
  if (url.pathname === '/api/check') {
    const key = `${scenario}:${gateway}:${fixed}`;
    let result = checks.get(key);
    if (!result) { result = check(scenario, gateway, fixed); checks.set(key, result); result.catch(() => checks.delete(key)); }
    return json(200, await result);
  }
  if (!aiOn) throw new HttpError(503, 'AI explanations are switched off on this copy of the demo.');
  if (!(await env.AI_LIMIT.limit({ key: visitor })).success) throw new HttpError(429, 'Too many AI requests. Wait a minute and try again.');
  const answer = await env.EXPLAINER.get(env.EXPLAINER.idFromName('demo')).explain(scenario, gateway);
  return 'error' in answer ? json(answer.status, { error: answer.error }) : json(200, answer);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try { return await handle(request, env); } catch (error) {
      if (error instanceof HttpError) return json(error.status, { error: error.message });
      console.error('[demo]', error instanceof Error ? error.message.slice(0, 300) : 'Unknown error');
      return json(500, { error: 'Something went wrong. Try again in a minute.' });
    }
  },
};
