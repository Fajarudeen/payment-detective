import { ConfigError, requireKey } from '../errors.js';
import { GatewayError, record, requestJson, type FetchLike } from '../http.js';
import { cleanCurrency, toMinor } from '../money.js';
import type { Gateway, GatewayPayment, PaymentStatus } from '../types.js';

export interface TelrOptions {
  storeId: string | number | undefined;
  authKey: string | undefined;
  /** True while you are testing. In live mode, a paid order backed by a test payment is reported. */
  test: boolean;
  /** For tests. */
  fetch?: FetchLike;
}

const STATUS: Record<string, PaymentStatus> = { '1': 'pending', '2': 'authorized', '3': 'paid', '-1': 'failed', '-2': 'failed', '-3': 'failed' };

export function telr(options: TelrOptions): Gateway {
  const authKey = requireKey(options.authKey, 'Telr authKey', 'Set it in your .env file, e.g. TELR_AUTH_KEY=...');
  const store = Number(options.storeId);
  if (!Number.isSafeInteger(store) || store <= 0) throw new ConfigError('Telr storeId must be your numeric store id.');
  if (typeof options.test !== 'boolean') throw new ConfigError('Telr test must be true (test payments) or false (real payments).');
  const fetcher: FetchLike = options.fetch ?? ((url, init) => fetch(url, init));

  return {
    name: 'telr', reportsRefunds: false, live: !options.test,
    async lookup(paymentId): Promise<GatewayPayment> {
      if (!/^[A-Za-z0-9]{6,100}$/.test(paymentId)) {
        throw new GatewayError('This is not a Telr order reference. Save the order.ref that Telr returns.', 'bad_response');
      }
      const reply = await requestJson(fetcher, 'Telr', 'https://secure.telr.com/gateway/order.json', {
        method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
        // "check" only reads. This client never sends any other method.
        body: JSON.stringify({ method: 'check', store, authkey: authKey, order: { ref: paymentId } }),
      });
      const body = record(reply.body);
      if (body['error']) throw new GatewayError('Telr could not look up this payment. Check the store id, auth key and order reference.', 'bad_response');
      const order = record(body['order']);
      const status = STATUS[String(record(order['status'])['code'])];
      if (!status) throw new GatewayError('Telr sent a status this tool does not know.', 'bad_response');
      const currency = cleanCurrency(order['currency']);
      return {
        paymentId, status, currency,
        amountMinor: currency ? toMinor(order['amount'], currency) : undefined,
        test: String(order['test']) === '1',
      };
    },
  };
}
