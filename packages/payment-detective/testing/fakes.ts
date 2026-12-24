// Fake gateways that answer in the same shape as the real ones. Used by tests, evals and the demo shop.
import { decimals } from '../src/money.js';
import type { FetchLike } from '../src/http.js';

export type GatewayName = 'stripe' | 'myfatoorah' | 'telr';

export interface FakePayment {
  id: string;
  state: 'paid' | 'pending' | 'authorized' | 'failed' | 'refunded';
  /** In normal units, e.g. "200.00". */
  amount: string;
  currency: string;
  refunded?: string;
  minutesAgo?: number;
  test?: boolean;
  /** MyFatoorah only: successful charges on the same invoice. */
  charges?: number;
}

const minor = (amount: string, currency: string) => Math.round(Number(amount) * 10 ** decimals(currency));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const LOCAL: Record<string, string> = { KWD: 'KD', SAR: 'SR', QAR: 'QR', BHD: 'BD', OMR: 'OR', JOD: 'JD' };

export interface SentRequest { url: string; method: string; body: string; headers: Record<string, string> }

export function fakeGateway(name: GatewayName, payments: FakePayment[], options: { now?: number; live?: boolean; log?: SentRequest[] } = {}): FetchLike {
  const now = options.now ?? Date.now();
  const find = (id: string) => payments.find((p) => p.id === id);
  return async (url, init) => {
    options.log?.push({ url, method: String(init.method), body: String(init.body ?? ''), headers: init.headers as Record<string, string> });
    if (name === 'stripe') {
      const id = /payment_intents\/(\w+)/.exec(url)?.[1] ?? '';
      const p = find(id);
      if (!p) return json({ error: { code: 'resource_missing', message: `No such payment_intent: '${id}'` } }, 404);
      const value = minor(p.amount, p.currency);
      const moved = p.state === 'paid' || p.state === 'refunded';
      return json({
        id, object: 'payment_intent', amount: value, amount_received: moved ? value : 0, currency: p.currency.toLowerCase(), livemode: options.live ?? false,
        status: { paid: 'succeeded', refunded: 'succeeded', pending: 'processing', authorized: 'requires_capture', failed: 'canceled' }[p.state],
        latest_charge: moved ? { id: 'ch_1', object: 'charge', created: Math.floor((now - (p.minutesAgo ?? 60) * 60_000) / 1000), amount_refunded: p.state === 'refunded' ? value : p.refunded ? minor(p.refunded, p.currency) : 0 } : null,
      });
    }
    if (name === 'myfatoorah') {
      const p = find((JSON.parse(String(init.body)) as { Key: string }).Key);
      if (!p) return json({ IsSuccess: false, Message: 'No data match the provided value!', ValidationErrors: null, Data: null }, 400);
      const status = { paid: 'Succss', refunded: 'Succss', pending: 'InProgress', authorized: 'Authorize', failed: 'Failed' }[p.state];
      const transaction = { TransactionDate: new Date(now).toISOString().slice(0, 23), TransactionStatus: status, TransationValue: p.amount, PaidCurrency: LOCAL[p.currency] ?? p.currency, PaidCurrencyValue: p.amount, Currency: LOCAL[p.currency] ?? p.currency, CardNumber: '450875xxxxxx1019' };
      return json({
        IsSuccess: true, Message: '', ValidationErrors: null,
        Data: { InvoiceId: Number(p.id), InvoiceStatus: status === 'Succss' ? 'Paid' : 'Pending', InvoiceValue: Number(p.amount), CustomerName: 'Fatima Example', CustomerMobile: '+971501234567', CustomerEmail: 'fatima@example.com', InvoiceTransactions: Array.from({ length: p.charges ?? 1 }, () => transaction) },
      });
    }
    const p = find((JSON.parse(String(init.body)) as { order: { ref: string } }).order.ref);
    if (!p) return json({ method: 'check', error: { message: 'E05', note: 'Order not found' } });
    return json({
      method: 'check',
      order: { ref: p.id, test: p.test ? 1 : 0, amount: p.amount, currency: p.currency, status: { code: { paid: 3, refunded: 3, pending: 1, authorized: 2, failed: -3 }[p.state], text: '' }, customer: { email: 'fatima@example.com', name: { forenames: 'Fatima', surname: 'Example' } } },
    });
  };
}
