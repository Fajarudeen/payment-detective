import { requireKey } from '../errors.js';
import { GatewayError, record, requestJson, type FetchLike } from '../http.js';
import { cleanCurrency } from '../money.js';
import type { Gateway, GatewayPayment, PaymentStatus } from '../types.js';

export interface StripeOptions {
  /** Use a restricted key (rk_...) with read access to PaymentIntents, Charges and Checkout Sessions. */
  apiKey: string | undefined;
  /** For tests. */
  fetch?: FetchLike;
}

const API = 'https://api.stripe.com/v1/';
const int = (value: unknown) => (typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined);

export function stripe(options: StripeOptions): Gateway {
  const key = requireKey(options.apiKey, 'Stripe apiKey', 'Set it in your .env file, e.g. STRIPE_KEY=rk_test_...');
  const fetcher: FetchLike = options.fetch ?? ((url, init) => fetch(url, init));

  async function get(path: string) {
    const reply = await requestJson(fetcher, 'Stripe', API + path, {
      method: 'GET', headers: { authorization: `Bearer ${key}`, 'stripe-version': '2024-06-20' },
    });
    if (reply.status === 404) return undefined;
    if (reply.status !== 200) throw new GatewayError(`Stripe answered HTTP ${reply.status}.`, 'bad_response');
    return record(reply.body);
  }

  function fromIntent(paymentId: string, intent: Record<string, unknown>): GatewayPayment {
    const charge = record(intent['latest_charge']);
    const refunded = int(charge['amount_refunded']) ?? 0;
    const received = int(intent['amount_received']) ?? 0;
    let status: PaymentStatus;
    switch (intent['status']) {
      case 'succeeded': status = received > 0 && refunded >= received ? 'refunded' : 'paid'; break;
      case 'requires_capture': status = 'authorized'; break;
      case 'canceled': case 'requires_payment_method': status = 'failed'; break;
      default: status = 'pending';
    }
    const created = int(charge['created']);
    return {
      paymentId, status, refundedMinor: refunded,
      amountMinor: status === 'paid' || status === 'refunded' ? received : int(intent['amount']),
      currency: cleanCurrency(intent['currency']),
      paidAt: created ? new Date(created * 1000) : undefined,
      test: intent['livemode'] === false,
    };
  }

  return {
    name: 'stripe', reportsRefunds: true, live: /^(sk|rk)_live_/.test(key),
    async lookup(paymentId) {
      if (/^pi_[A-Za-z0-9]+$/.test(paymentId)) {
        const intent = await get(`payment_intents/${paymentId}?expand[]=latest_charge`);
        return intent ? fromIntent(paymentId, intent) : { paymentId, status: 'not_found' };
      }
      if (/^cs_[A-Za-z0-9_]+$/.test(paymentId)) {
        const session = await get(`checkout/sessions/${paymentId}?expand[]=payment_intent.latest_charge`);
        if (!session) return { paymentId, status: 'not_found' };
        const intent = record(session['payment_intent']);
        if (intent['id']) return fromIntent(paymentId, intent);
        return {
          paymentId, status: session['payment_status'] === 'paid' ? 'paid' : session['status'] === 'expired' ? 'failed' : 'pending',
          amountMinor: int(session['amount_total']), currency: cleanCurrency(session['currency']), test: session['livemode'] === false,
        };
      }
      throw new GatewayError('This is not a Stripe id. Use a PaymentIntent (pi_...) or Checkout Session (cs_...).', 'bad_response');
    },
  };
}
