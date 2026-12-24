import { readFileSync } from 'node:fs';
import { request as rawRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { connect } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AiOptions } from 'payment-detective';
import { check, GATEWAYS, SCENARIOS, type ScenarioName } from '../src/scenarios.js';
import { createDemoServer, type ServerOptions } from '../src/server.js';

const publicDir = fileURLToPath(new URL('../public', import.meta.url));
let stop: (() => void) | undefined;
afterEach(() => stop?.());
async function run(options: Partial<ServerOptions> = {}) {
  const server = createDemoServer({ publicDir, ...options });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  stop = () => { server.closeAllConnections(); server.close(); };
  const port = (server.address() as AddressInfo).port;
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) => fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  return { port, post, url: `http://127.0.0.1:${port}` };
}
const good = { scenario: 'server_down', gateway: 'stripe' };
const fakeAi = (calls: { n: number }, fail = false): AiOptions => ({ provider: 'anthropic', apiKey: 'demo-key-1', fetch: async () => {
  calls.n++;
  if (fail) return new Response('{"error":"demo-key-1"}', { status: 400 });
  return Response.json({ content: calls.n % 2 ? [{ type: 'tool_use', id: 'a', name: 'get_order', input: {} }] : [{ type: 'tool_use', id: 'b', name: 'submit_explanation', input: { summary: 'ORDER_1 is still unpaid in the shop.', what_to_check: ['The webhook address.'], evidence_ids: ['order_1'] } }] });
} });

describe('page', () => {
  it('the menu and the list offer exactly the same problems as the server', () => {
    const html = readFileSync(`${publicDir}/index.html`, 'utf8'); const script = readFileSync(`${publicDir}/app.js`, 'utf8');
    const wanted = Object.keys(SCENARIOS).sort();
    expect([...html.matchAll(/name="scenario" value="(\w+)"/g)].map((m) => m[1]).sort()).toEqual(wanted);
    expect([...html.split('id="pick"')[1]!.split('id="gateway"')[0]!.matchAll(/data-value="(\w+)"/g)].map((m) => m[1]).sort()).toEqual(wanted);
    expect([...html.split('id="gateway"')[1]!.matchAll(/data-value="(\w+)"/g)].map((m) => m[1])).toEqual([...GATEWAYS]);
    for (const name of wanted) expect(script).toContain(`  ${name}: {`);
  });
});

describe('sharing and icons', () => {
  it('serves every file the page and the manifest point to', async () => {
    const { url } = await run({ siteUrl: 'https://example.com' });
    const html = await (await fetch(url)).text();
    const manifest = await (await fetch(`${url}/site.webmanifest`)).json() as { icons: Array<{ src: string }> };
    const links = [...html.matchAll(/(?:href|src)="(\/[^"]+)"/g)].map((m) => m[1]!).concat(manifest.icons.map((i) => i.src), '/og.png', '/robots.txt', '/sitemap.xml');
    expect(links.length).toBeGreaterThan(10);
    for (const link of links) { const r = await fetch(url + link); expect([link, r.status]).toEqual([link, 200]); expect((await r.arrayBuffer()).byteLength).toBeGreaterThan(50); }
  });
  it('uses the configured address, never the Host header', async () => {
    const { url, port } = await run({ siteUrl: 'https://example.com' });
    expect(await (await fetch(url)).text()).toContain('<meta property="og:image" content="https://example.com/og.png">');
    const body = await new Promise<string>((done) => rawRequest({ host: '127.0.0.1', port, path: '/', headers: { host: 'evil.com', 'x-forwarded-host': 'evil.com' } }, (r) => { let s = ''; r.on('data', (c) => { s += c; }).on('end', () => done(s)); }).end());
    expect(body).not.toContain('evil.com');
  });
  it('works without an address, and shows a friendly page for wrong links', async () => {
    const { url } = await run();
    const html = await (await fetch(url)).text();
    expect(html).not.toContain('og:image" '); expect(html).not.toContain('site address');
    const missing = await fetch(`${url}/nope`);
    expect(missing.status).toBe(404); expect(await missing.text()).toContain('This page doesn’t exist');
  });
});

describe('scenarios', () => {
  const kinds: Record<ScenarioName, string | null> = {
    server_down: 'still says unpaid', database_error: 'still says unpaid', wrong_secret: 'still says unpaid', ignored_event: 'still says unpaid', paid_late: 'was cancelled',
    fake_success: 'no payment succeeded', changed_price: 'AED 1.00 was paid', charged_twice: 'charged 2 times', healthy: null,
  };
  for (const gateway of GATEWAYS) for (const name of Object.keys(SCENARIOS) as ScenarioName[]) it(`${gateway}: ${name}`, async () => {
    const result = await check(name, gateway, false);
    expect(result.ordersChecked).toBe(12);
    if (kinds[name] === null) expect(result.finding).toBeNull(); else expect(result.finding?.title).toContain(kinds[name]);
    if (result.canFix) expect((await check(name, gateway, true)).finding).toBeNull();
  });
});

describe('server under attack', () => {
  it('sends protective headers on every answer', async () => {
    const { url } = await run();
    for (const path of ['/', '/app.js', '/nope']) {
      const r = await fetch(url + path);
      expect(r.headers.get('content-security-policy')).toContain("default-src 'none'"); expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    }
    expect((await fetch(url)).headers.get('content-security-policy')).not.toContain('unsafe');
  });
  it.each(['/../package.json', '/..%2f..%2fetc/passwd', '/%2e%2e/src/main.ts', '/.env', '//etc/passwd', '/constructor', '/__proto__', '/server.ts'])('does not serve %s', async (path) => {
    const { port } = await run();
    const status = await new Promise((done) => rawRequest({ host: '127.0.0.1', port, path }, (r) => { r.resume(); done(r.statusCode); }).end());
    expect(status).toBe(404);
  });
  it.each([[{}], [null], [[]], ['{'], ['5'], [{ ...good, scenario: '__proto__' }], [{ ...good, scenario: 'constructor' }], [{ ...good, scenario: ['server_down'] }], [{ ...good, gateway: 'http://evil' }], [{ scenario: '<script>', gateway: 'stripe' }]])('refuses %j', async (body) => {
    const { post } = await run();
    const r = await post('/api/check', body);
    expect(r.status).toBe(400); expect(await r.text()).not.toMatch(/script|evil|at |node/);
  });
  it('refuses big bodies, wrong types, wrong methods and other websites', async () => {
    const { post, url } = await run();
    expect((await post('/api/check', 'x'.repeat(5000))).status).toBe(413);
    expect((await post('/api/check', good, { 'content-type': 'text/plain' })).status).toBe(415);
    expect((await fetch(`${url}/api/check`, { method: 'PUT' })).status).toBe(405);
    expect((await fetch(`${url}/`, { method: 'DELETE' })).status).toBe(405);
    expect((await post('/api/nope', good)).status).toBe(404);
    const crossSite = await new Promise((done) => { const r = rawRequest(`${url}/api/explain`, { method: 'POST', headers: { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' } }, (x) => { x.resume(); done(x.statusCode); }); r.end(JSON.stringify(good)); });
    expect(crossSite).toBe(403);
  });
  it('limits each visitor, and a fake address header does not help', async () => {
    const { post } = await run();
    let last = 0;
    for (let i = 0; i < 125; i++) last = (await post('/api/check', good, { 'x-forwarded-for': `1.1.1.${i}` })).status;
    expect(last).toBe(429);
  });
  it('behind a proxy, only the address added by the proxy counts', async () => {
    const { post } = await run({ trustedProxies: 1 });
    let last = 0;
    for (let i = 0; i < 125; i++) last = (await post('/api/check', good, { 'x-forwarded-for': `9.9.9.${i}, 5.5.5.5` })).status;
    expect(last).toBe(429);
    expect((await post('/api/check', good, { 'x-forwarded-for': '6.6.6.6' })).status).toBe(200);
  });
  it('reports the right proxy setting, without logging addresses', async () => {
    const lines: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line); });
    const { url } = await run({ trustedProxies: 1 });
    await fetch(url, { headers: { 'x-forwarded-for': '5.5.5.5, 6.6.6.6, 10.0.0.1' } });
    await fetch(url);
    log.mockRestore();
    expect(lines).toHaveLength(1); expect(lines[0]).toContain('set TRUSTED_PROXIES=3'); expect(lines[0]).not.toContain('5.5.5.5');
  });
  it('uses the direct address when the proxy setting is too high', async () => {
    const { post } = await run({ trustedProxies: 3 });
    let last = 0;
    for (let i = 0; i < 125; i++) last = (await post('/api/check', good, { 'x-forwarded-for': `1.1.1.${i}` })).status;
    expect(last).toBe(429);
  });
  it('closes slow connections', async () => {
    const { port } = await run();
    const socket = connect(port, '127.0.0.1');
    socket.write('POST /api/check HTTP/1.1\r\nHost: x\r\n');
    await new Promise<void>((done) => { socket.on('close', () => done()); socket.resume(); });
  }, 45_000);
});

describe('AI budget', () => {
  it('asks the AI once per problem, however many people click', async () => {
    const calls = { n: 0 };
    const { post } = await run({ ai: fakeAi(calls) });
    const replies = await Promise.all(Array.from({ length: 8 }, () => post('/api/explain', good)));
    expect(replies.every((r) => r.status === 200)).toBe(true);
    expect(await replies[0]!.json()).toEqual({ summary: 'Order 1052 is still unpaid in the shop.', whatToCheck: ['The webhook address.'] });
    expect(calls.n).toBe(2);
  });
  it('stops at the daily limit', async () => {
    const calls = { n: 0 };
    const { post } = await run({ ai: fakeAi(calls), dailyAiLimit: 1 });
    expect((await post('/api/explain', good)).status).toBe(200);
    expect((await post('/api/explain', { ...good, scenario: 'fake_success' })).status).toBe(429);
    expect((await post('/api/explain', good)).status).toBe(200); // saved answer still works
  });
  it('does not leak the key or repeat a failing call', async () => {
    const calls = { n: 0 };
    const { post, url } = await run({ ai: fakeAi(calls, true) });
    for (let i = 0; i < 3; i++) { const r = await post('/api/explain', good); expect(r.status).toBe(502); expect(await r.text()).not.toContain('demo-key-1'); }
    expect(calls.n).toBe(1);
    expect(await (await fetch(`${url}/api/info`)).text()).toBe('{"ai":true,"repoUrl":null}');
  });
  it('is clear when AI is off, and does not crash on a normal payment', async () => {
    const off = await run();
    expect((await off.post('/api/explain', good)).status).toBe(503); stop?.();
    const on = await run({ ai: fakeAi({ n: 0 }) });
    expect((await on.post('/api/explain', { ...good, scenario: 'healthy' })).status).toBe(400);
  });
});
