import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cases } from '../evals/cases.js';
import { runCase } from '../evals/world.js';
import { requestJson } from '../src/http.js';
import { classifyError, cleanText, maskText, secretScrubber } from '../src/mask.js';
import { formatMoney, toMinor } from '../src/money.js';
import { fileStore, memoryStore, myfatoorah, slackAlert, stripe, telr } from '../src/index.js';
import { fakeGateway, type SentRequest } from '../testing/fakes.js';

describe('labelled incidents', () => {
  it.each(cases.map((c) => [c.story, c] as const))('%s', async (_story, c) => {
    const report = await runCase(c);
    expect(report.problems).toEqual([]);
    const got = Object.fromEntries(report.findings.map((f) => [f.orderId, Array.isArray(c.expect[f.orderId]) ? [f.kind, f.cause] : f.kind]));
    expect(got).toEqual(c.expect);
  });
});

describe('money', () => {
  it.each([
    [200, 'AED', 20000], ['200.00', 'AED', 20000], ['1,200.50', 'AED', 120050], [0.1 + 0.2, 'AED', 30], [19.99, 'AED', 1999],
    ['12.750', 'KWD', 12750], [5000, 'JPY', 5000], ['10.000', 'AED', 1000], [0, 'AED', 0], [1.005, 'AED', undefined],
    ['200.005', 'AED', undefined], [-5, 'AED', undefined], [NaN, 'AED', undefined], [Infinity, 'AED', undefined],
    ['abc', 'AED', undefined], ['', 'AED', undefined], ['1e5', 'AED', undefined], ['0x10', 'AED', undefined], [null, 'AED', undefined],
    [{}, 'AED', undefined], ['1,20,0', 'AED', undefined], ['9'.repeat(40), 'AED', undefined],
  ])('%s %s → %s', (value, currency, want) => expect(toMinor(value, currency)).toBe(want));
  it('formats', () => {
    expect(formatMoney(5, 'AED')).toBe('AED 0.05');
    expect(formatMoney(12750, 'KWD')).toBe('KWD 12.750');
    expect(formatMoney(5000, 'JPY')).toBe('JPY 5000');
  });
});

describe('masking', () => {
  it.each([
    'fatima.ali+shop@example.co.ae', '+971 50 123 4567', '0501234567', '4508 7500 1575 1019', '784-1990-1234567-1', 'AE07 0331 2345 6789 0123 456',
    'sk_live_abcdef123456', 'whsec_abcdef123456', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc123', 'Bearer abcdef1234567890',
    'password=hunter2secret', '"api_key": "abc123def"', 'mysql://root:pa55word@db.internal/shop', '10.0.12.7', 'sk-ant-api03-abcdefgh',
  ])('hides %s', (secret) => {
    const out = maskText(`error for ${secret} at checkout`);
    const pieces = (secret.match(/[A-Za-z0-9]{5,}/g) ?? [secret]).filter((p) => !['mysql', 'password', 'example', 'internal', 'Bearer'].includes(p));
    for (const piece of pieces) expect(out).not.toContain(piece);
    expect(out).toMatch(/\[(email|number|iban|ip|secret)\]/);
  });
  it('keeps useful text', () => expect(maskText('ER_DUP_ENTRY: Duplicate entry for key orders.id, HTTP 500')).toBe('ER_DUP_ENTRY: Duplicate entry for key orders.id, HTTP 500'));
  it('removes control characters, colours and hidden direction marks', () => expect(cleanText('a\n[FAKE] b\u001b[31m\u202Ec')).toBe('a [FAKE] b [31m c'));
  it('is fast on hostile input', () => {
    const start = performance.now();
    for (const s of ['a@'.repeat(50_000), '1 '.repeat(50_000), 'a'.repeat(100_000), 'token='.repeat(20_000), 'AE07'.repeat(20_000), 'x://'.repeat(20_000)]) maskText(s);
    expect(performance.now() - start).toBeLessThan(500);
  });
  it('labels errors', () => {
    expect(classifyError(new Error('connect ECONNREFUSED'))).toBe('network');
    expect(classifyError(new TypeError('x is not a function'))).toBe('code_error');
    expect(classifyError({ get message() { throw new Error('no'); } })).toBe('unknown');
  });
  it('removes known keys of any shape', () => expect(secretScrubber(['oddKeyShape'])(new Error('bad oddKeyShape here'))).not.toContain('oddKeyShape'));
});

describe('gateways', () => {
  const all = (log: SentRequest[]) => [
    [stripe({ apiKey: 'sk_test_SECRETKEY1', fetch: fakeGateway('stripe', [{ id: 'pi_1', state: 'paid', amount: '5.00', currency: 'AED' }], { log }) }), 'pi_1'],
    [myfatoorah({ apiKey: 'SECRETKEY2', country: 'AE', fetch: fakeGateway('myfatoorah', [{ id: '77', state: 'paid', amount: '5.00', currency: 'AED' }], { log }) }), '77'],
    [telr({ storeId: 1, authKey: 'SECRETKEY3', test: true, fetch: fakeGateway('telr', [{ id: 'REF12345', state: 'paid', amount: '5.00', currency: 'AED' }], { log }) }), 'REF12345'],
  ] as const;
  it('only ever sends read requests, to the official hosts', async () => {
    const log: SentRequest[] = [];
    for (const [gateway, id] of all(log)) expect(await gateway.lookup(id)).toMatchObject({ status: 'paid', amountMinor: 500, currency: 'AED' });
    expect(log.map((r) => `${r.method} ${r.url}`)).toEqual([
      'GET https://api.stripe.com/v1/payment_intents/pi_1?expand[]=latest_charge',
      'POST https://api-ae.myfatoorah.com/v2/GetPaymentStatus',
      'POST https://secure.telr.com/gateway/order.json',
    ]);
    expect(JSON.parse(log[2]!.body).method).toBe('check');
  });
  it('drops customer details from the answer', async () => {
    for (const [gateway, id] of all([])) expect(JSON.stringify(await gateway.lookup(id))).not.toMatch(/fatima|971|450875/i);
  });
  it.each(['pi_1/../../refunds', 'pi_1?x=1', '../balance', 'pi_1\r\nX: y', 'ch_1', '7 OR 1=1', '{"$ne":1}', ''])('refuses a hostile payment id: %j', async (id) => {
    const log: SentRequest[] = [];
    for (const [gateway] of all(log)) await expect(gateway.lookup(id)).rejects.toThrow(/This is not a/);
    expect(log).toEqual([]);
  });
  it('never shows keys in output', () => {
    for (const [gateway] of all([])) expect(JSON.stringify(gateway) + Object.values(gateway).map(String).join()).not.toContain('SECRETKEY');
  });
  it('explains setup mistakes', () => {
    expect(() => stripe({ apiKey: undefined })).toThrow(/STRIPE_KEY/);
    expect(() => myfatoorah({ apiKey: 'a', country: 'XX' as never })).toThrow(/country must be one of/);
    expect(() => myfatoorah({ apiKey: 'a', country: '__proto__' as never })).toThrow(/country must be one of/);
    expect(() => telr({ storeId: 'abc', authKey: 'a', test: true })).toThrow(/numeric/);
    expect(() => stripe({ apiKey: 'sk_test\nabc' })).toThrow(/line break/);
  });
  it('reads Stripe checkout sessions', async () => {
    const g = stripe({ apiKey: 'rk_test_1', fetch: async () => Response.json({ id: 'cs_test_1', payment_intent: { id: 'pi_1', status: 'succeeded', amount: 700, amount_received: 700, currency: 'aed', livemode: false, latest_charge: { created: 1, amount_refunded: 0 } } }) });
    expect(await g.lookup('cs_test_1')).toMatchObject({ paymentId: 'cs_test_1', status: 'paid', amountMinor: 700 });
  });
  it('does not guess when a reply is strange', async () => {
    for (const body of [{}, [], null, { IsSuccess: true }, { IsSuccess: true, Data: {} }, { order: { status: { code: 99 } } }]) {
      const fetch = async () => Response.json(body);
      await expect(myfatoorah({ apiKey: 'a', country: 'TEST', fetch }).lookup('1')).rejects.toThrow();
      await expect(telr({ storeId: 1, authKey: 'a', test: true, fetch }).lookup('REF12345')).rejects.toThrow();
    }
  });
});

describe('http', () => {
  const quick = { wait: async () => undefined };
  it('retries a busy gateway, then succeeds', async () => {
    let n = 0;
    const reply = await requestJson(async () => (++n < 3 ? new Response('', { status: 503 }) : Response.json({ ok: 1 })), 'X', 'https://x', {}, quick);
    expect(reply.body).toEqual({ ok: 1 }); expect(n).toBe(3);
  });
  it('does not retry a wrong key', async () => {
    let n = 0;
    await expect(requestJson(async () => { n++; return new Response('{}', { status: 401 }); }, 'X', 'https://x', {}, quick)).rejects.toThrow(/refused the key/);
    expect(n).toBe(1);
  });
  it('refuses redirects, huge replies and non-JSON', async () => {
    let init: RequestInit = {};
    await requestJson(async (_u, i) => { init = i; return Response.json({}); }, 'X', 'https://x', {}, quick);
    expect(init.redirect).toBe('manual');
    let calls = 0;
    await expect(requestJson(async () => { calls++; return new Response(null, { status: 302, headers: { location: 'https://evil.com' } }); }, 'X', 'https://x', {}, quick)).rejects.toThrow(/redirect/);
    expect(calls).toBe(1);
    await expect(requestJson(async () => new Response('x'.repeat(1_100_000)), 'X', 'https://x', {}, quick)).rejects.toThrow(/too large/);
    await expect(requestJson(async () => new Response('<html>'), 'X', 'https://x', {}, quick)).rejects.toThrow(/not JSON/);
  });
  it('hides the technical error, which may contain the address or key', async () => {
    await expect(requestJson(async () => { throw new Error('failed https://key@x'); }, 'X', 'https://x', {}, quick)).rejects.toThrow('Could not reach X.');
  });
});

describe('stores', () => {
  const event = { at: 1, outcome: 'failed' as const, paymentId: 'p', errorKind: 'timeout' as const };
  it('file store keeps records, privately, and survives damage', async () => {
    const folder = join(await mkdtemp(join(tmpdir(), 'pd-')), 'data');
    const store = fileStore(folder);
    expect(await store.listWebhooks()).toEqual([]);
    expect(await store.loadState()).toBeUndefined();
    await store.addWebhook(event);
    await store.saveState({ seen: [['__proto__', { orderId: 'A', firstSeenAt: 1 }]] });
    expect(await fileStore(folder).listWebhooks()).toMatchObject([event]);
    expect((await fileStore(folder).loadState())?.seen[0]?.[0]).toBe('__proto__');
    expect((await stat(folder)).mode & 0o777).toBe(0o700);
    expect((await stat(join(folder, 'webhooks.jsonl'))).mode & 0o777).toBe(0o600);
    expect((await stat(join(folder, 'state.json'))).mode & 0o777).toBe(0o600);
    await writeFile(join(folder, 'webhooks.jsonl'), '{broken\n{"at":"x"}\n' + JSON.stringify(event) + '\n');
    await writeFile(join(folder, 'state.json'), '{"seen": 5}');
    expect(await store.listWebhooks()).toHaveLength(1);
    expect(await store.loadState()).toEqual({ seen: [] });
  });
  it('file store handles many writers and stays small', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'pd-'));
    const a = fileStore(folder, { maxBytes: 20_000 }); const b = fileStore(folder, { maxBytes: 20_000 });
    await Promise.all(Array.from({ length: 1000 }, (_, i) => (i % 2 ? a : b).addWebhook({ ...event, at: i })));
    expect((await readFile(join(folder, 'webhooks.jsonl'), 'utf8').catch(() => '')).length).toBeLessThan(40_000);
    expect((await a.listWebhooks()).length).toBeGreaterThan(50);
  });
  it('memory store has a limit', async () => {
    const store = memoryStore();
    for (let i = 0; i < 20_500; i++) await store.addWebhook({ ...event, at: i });
    const list = await store.listWebhooks();
    expect(list.length).toBeLessThanOrEqual(20_000); expect(list.at(-1)?.at).toBe(20_499);
  });
});

describe('slack', () => {
  it('accepts only Slack addresses', () => {
    for (const url of [undefined, '', 'http://hooks.slack.com/x', 'https://evil.com/hooks.slack.com', 'https://hooks.slack.com.evil.com/', 'https://hooks.slack.com@evil.com/']) {
      expect(() => slackAlert(url)).toThrow(/Slack/);
    }
  });
  it('cannot tag a channel or hide a link, and hides the address on failure', async () => {
    let body = '';
    await slackAlert('https://hooks.slack.com/services/T/B/SECRET', { fetch: async (_u, i) => { body = String(i.body); return new Response('ok'); } })('<!channel> <https://evil.com|click>', []);
    expect(JSON.parse(body).text).toBe('&lt;!channel&gt; &lt;https://evil.com|click&gt;');
    await expect(slackAlert('https://hooks.slack.com/services/T/B/SECRET', { fetch: async () => { throw new Error('SECRET'); } })('x', [])).rejects.toThrow('Could not reach Slack.');
  });
});
