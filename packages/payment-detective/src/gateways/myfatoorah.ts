import { ConfigError, requireKey } from '../errors.js';
import { GatewayError, record, requestJson, type FetchLike } from '../http.js';
import { cleanCurrency, toMinor } from '../money.js';
import type { Gateway, GatewayPayment, PaymentStatus } from '../types.js';

const HOSTS = {
  TEST: 'https://apitest.myfatoorah.com',
  KW: 'https://api.myfatoorah.com', BH: 'https://api.myfatoorah.com',
  JO: 'https://api.myfatoorah.com', OM: 'https://api.myfatoorah.com',
  AE: 'https://api-ae.myfatoorah.com', SA: 'https://api-sa.myfatoorah.com',
  QA: 'https://api-qa.myfatoorah.com', EG: 'https://api-eg.myfatoorah.com',
} as const;

// MyFatoorah often writes local short names instead of ISO codes.
const SHORT_NAMES: Record<string, string> = { KD: 'KWD', BD: 'BHD', JD: 'JOD', OR: 'OMR', SR: 'SAR', QR: 'QAR', LE: 'EGP' };

export interface MyFatoorahOptions {
  apiKey: string | undefined;
  /** "TEST" for the test account, or the country of your live account, e.g. "AE". */
  country: keyof typeof HOSTS;
  /** Which id you save with your orders. Default "InvoiceId". */
  idType?: 'InvoiceId' | 'PaymentId';
  /** For tests. */
  fetch?: FetchLike;
}

function currencyOf(value: unknown): string | undefined {
  const text = typeof value === 'string' ? value.trim().toUpperCase() : '';
  return SHORT_NAMES[text] ?? cleanCurrency(text);
}

/** Only trust times that carry a time zone. */
function exactTime(value: unknown): Date | undefined {
  if (typeof value !== 'string' || !/T.*(Z|[+-]\d\d:\d\d)$/.test(value)) return undefined;
  const time = new Date(value);
  return Number.isNaN(time.getTime()) ? undefined : time;
}

export function myfatoorah(options: MyFatoorahOptions): Gateway {
  const key = requireKey(options.apiKey, 'MyFatoorah apiKey', 'Set it in your .env file, e.g. MYFATOORAH_KEY=...');
  const host = Object.hasOwn(HOSTS, options.country) ? HOSTS[options.country] : undefined;
  if (!host) throw new ConfigError(`MyFatoorah country must be one of ${Object.keys(HOSTS).join(', ')}. Use "TEST" for the test account.`);
  const idType = options.idType ?? 'InvoiceId';
  if (idType !== 'InvoiceId' && idType !== 'PaymentId') throw new ConfigError('MyFatoorah idType must be "InvoiceId" or "PaymentId".');
  const fetcher: FetchLike = options.fetch ?? ((url, init) => fetch(url, init));

  return {
    name: 'myfatoorah', reportsRefunds: false, live: options.country !== 'TEST',
    async lookup(paymentId): Promise<GatewayPayment> {
      if (!/^\d{1,40}$/.test(paymentId)) {
        throw new GatewayError(`This is not a MyFatoorah ${idType}. It should contain only digits.`, 'bad_response');
      }
      const reply = await requestJson(fetcher, 'MyFatoorah', `${host}/v2/GetPaymentStatus`, {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ Key: paymentId, KeyType: idType }),
      });
      const body = record(reply.body);
      if (body['IsSuccess'] !== true) {
        const message = String(body['Message'] ?? '');
        if (/no data match|not found|does ?n.t exist/i.test(message)) return { paymentId, status: 'not_found' };
        throw new GatewayError(`MyFatoorah could not look up this payment (HTTP ${reply.status}).`, 'bad_response');
      }
      const data = record(body['Data']);
      const transactions = (Array.isArray(data['InvoiceTransactions']) ? data['InvoiceTransactions'] : []).map(record);
      const state = (t: Record<string, unknown>) => String(t['TransactionStatus'] ?? '').toLowerCase();
      // "Succss" is not a typo here: it is how MyFatoorah spells it.
      const succeeded = transactions.filter((t) => ['succss', 'success'].includes(state(t)));
      const invoice = String(data['InvoiceStatus'] ?? '').toLowerCase();
      if (!invoice) throw new GatewayError('MyFatoorah sent a reply without a payment status.', 'bad_response');

      let status: PaymentStatus = 'pending';
      if (invoice === 'paid' || succeeded.length > 0) status = 'paid';
      else if (transactions.some((t) => state(t).startsWith('authori'))) status = 'authorized';
      else if (/cancel|expired/.test(invoice)) status = 'failed';
      else if (transactions.length > 0 && transactions.every((t) => /fail|cancel/.test(state(t)))) status = 'failed';

      const main = succeeded[0] ?? transactions[0];
      // InvoiceValue is in the account's base currency, which each transaction names in "Currency".
      const currency = currencyOf(main?.['Currency']);
      return {
        paymentId, status, currency,
        amountMinor: currency ? toMinor(data['InvoiceValue'], currency) : undefined,
        paidAt: exactTime(succeeded[0]?.['TransactionDate']),
        successCount: succeeded.length || undefined,
      };
    },
  };
}
