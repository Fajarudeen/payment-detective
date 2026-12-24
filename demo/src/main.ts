import { fileURLToPath } from 'node:url';
import type { AiOptions } from 'payment-detective';
import { createDemoServer } from './server.js';

// Spaces around a pasted value are a common mistake.
const env = Object.fromEntries(Object.entries(process.env).map(([name, value]) => [name, value?.trim()]));
function whole(name: string, fallback: number, max: number): number {
  const text = env[name];
  if (text === undefined || text === '') return fallback;
  const value = Number(text);
  if (!Number.isInteger(value) || value < 0 || value > max) { console.error(`${name} must be a whole number from 0 to ${max}.`); process.exit(1); }
  return value;
}
const model = env['AI_MODEL'] || undefined;
let ai: AiOptions | undefined;
if (env['ANTHROPIC_API_KEY']) ai = { provider: 'anthropic', apiKey: env['ANTHROPIC_API_KEY'], ...(model ? { model } : {}) };
else if (env['OPENAI_API_KEY'] && model) ai = { provider: 'openai', apiKey: env['OPENAI_API_KEY'], model, ...(env['AI_BASE_URL'] ? { baseUrl: env['AI_BASE_URL'] } : {}) };
else if (env['OPENAI_API_KEY']) console.error('OPENAI_API_KEY is set but AI_MODEL is not, so AI explanations are off.');

const repoUrl = env['REPO_URL'] && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/?$/.test(env['REPO_URL']) ? env['REPO_URL'] : undefined;
// Render sets RENDER_EXTERNAL_URL by itself. SITE_URL wins, for example with your own domain.
function siteAddress(): string | undefined {
  const text = env['SITE_URL'] || env['RENDER_EXTERNAL_URL'];
  if (!text) { console.log('SITE_URL is not set, so shared links will have no picture.'); return undefined; }
  try {
    const url = new URL(text);
    if (url.protocol === 'https:' && !url.username && url.pathname === '/' && !url.search) return url.origin;
  } catch { /* reported below */ }
  console.error('SITE_URL must look like https://example.com, with nothing after it.');
  return undefined;
}
const port = whole('PORT', 3000, 65_535);
const server = createDemoServer({
  publicDir: fileURLToPath(new URL('../public', import.meta.url)), ai, repoUrl, siteUrl: siteAddress(),
  dailyAiLimit: whole('DAILY_AI_LIMIT', 100, 100_000), trustedProxies: whole('TRUSTED_PROXIES', 0, 5),
});
server.listen(port, () => console.log(`Demo is running at http://localhost:${port} (AI explanations: ${ai ? 'on' : 'off'})`));
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 5000).unref(); });
