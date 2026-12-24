// Used by both versions of the demo: the Node.js server and the Cloudflare Worker.
import { GATEWAYS, SCENARIOS, type ScenarioName } from './scenarios.js';

export const HEADERS = {
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY',
  'cross-origin-opener-policy': 'same-origin', 'cross-origin-resource-policy': 'same-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'strict-transport-security': 'max-age=31536000',
};

export class HttpError extends Error { constructor(readonly status: number, message: string) { super(message); } }

/** Accepts only known names. Nothing else a visitor sends is used. */
export function choice(body: unknown): { scenario: ScenarioName; gateway: (typeof GATEWAYS)[number]; fixed: boolean } {
  const input = (body !== null && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const { scenario, gateway } = input;
  if (typeof scenario !== 'string' || !Object.hasOwn(SCENARIOS, scenario)) throw new HttpError(400, 'Unknown problem.');
  const known = GATEWAYS.find((g) => g === gateway);
  if (!known) throw new HttpError(400, 'Unknown gateway.');
  return { scenario: scenario as ScenarioName, gateway: known, fixed: input['fixed'] === true };
}

/** Link previews need full addresses. */
export const siteTags = (site: string | undefined) => (site
  ? `<link rel="canonical" href="${site}/">\n<meta property="og:url" content="${site}/">\n<meta property="og:image" content="${site}/og.png">` : '');

export const robots = (site: string | undefined) => `User-agent: *\nAllow: /\nDisallow: /api/\n${site ? `Sitemap: ${site}/sitemap.xml\n` : ''}`;

export const sitemap = (site: string) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${site}/</loc></url></urlset>\n`;
