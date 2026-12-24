import { formatMoney } from './money.js';
import type {
  AiFacts, Cause, Evidence, FindingKind, Gateway, GatewayPayment, OrderStatus, Severity, WebhookEvent,
} from './types.js';

/** An order after checking and cleaning. */
export interface CheckedOrder {
  orderId: string;
  status: OrderStatus;
  amountMinor: number;
  currency: string;
  paymentIds: string[];
  gateway: Gateway;
}

export interface Problem {
  kind: FindingKind;
  severity: Severity;
  title: string;
  cause: Cause;
  causeText: string;
  action: string;
  evidence: Evidence[];
  aiFacts: AiFacts;
  /** When the money moved, if known. Used for the grace period. */
  since?: Date | undefined;
}

const ORDER_WORDS: Record<OrderStatus, string> = { unpaid: 'unpaid', paid: 'paid', cancelled: 'cancelled', refunded: 'refunded' };
const PAYMENT_WORDS: Record<GatewayPayment['status'], string> = {
  paid: 'paid', pending: 'not completed yet', authorized: 'approved but not collected (not captured)',
  failed: 'failed, cancelled or expired', refunded: 'fully refunded', not_found: 'not found at the gateway',
};
const GATEWAY_WORDS: Record<string, string> = { stripe: 'Stripe', myfatoorah: 'MyFatoorah', telr: 'Telr' };
const ERROR_WORDS: Record<string, string> = {
  timeout: 'a timeout', database: 'a database error', network: 'a network error', signature: 'a signature error',
  validation: 'a data validation error', code_error: 'a bug in the code', http_error: 'an HTTP error', unknown: 'an unknown error',
};

function describeWebhooks(events: WebhookEvent[], recording: boolean): { cause: Cause; causeText: string; evidence: Evidence[]; facts: string[] } {
  const genuine = events.filter((e) => e.outcome !== 'rejected');
  const rejected = events.length - genuine.length;
  const failed = genuine.filter((e) => e.outcome === 'failed');
  // Gateways send several event types per payment. One that still fails matters more than one that worked.
  const lastOfType = [...new Map(genuine.map((e) => [e.type ?? '', e])).values()];
  const last = lastOfType.find((e) => e.outcome === 'failed') ?? lastOfType.find((e) => e.outcome === 'started') ?? lastOfType.at(-1);
  const types = [...new Set(genuine.flatMap((e) => e.type ?? []))].slice(0, 5);
  const typeNote = types.length > 0 ? ` Events received: ${types.join(', ')}.` : '';
  const one = (text: string, fact: string, cause: Cause, causeText: string) => ({
    cause, causeText, evidence: [{ id: 'webhook_1', source: 'webhook' as const, text }], facts: [fact],
  });
  // Anyone can send a fake webhook that gets rejected, so a rejected one never hides a genuine record.
  if (last?.outcome === 'processed') {
    return one(`The webhook arrived and your code finished without an error.${typeNote}`, 'The webhook arrived and the handler finished without an error.',
      'webhook_ok_order_not_updated', 'The webhook was handled without an error, but the order was not updated. The handler may skip this event type or not find the order.');
  }
  if (failed.length > 0 && last?.outcome === 'failed') {
    const kind = ERROR_WORDS[last.errorKind ?? 'unknown'] ?? ERROR_WORDS['unknown']!;
    const times = failed.length === 1 ? 'once' : `${failed.length} times`;
    const detail = last.errorText ? ` Last error: "${last.errorText}".` : '';
    return one(`The webhook arrived but your code failed ${times} with ${kind}.${detail}${typeNote}`, `The webhook arrived but the handler failed ${times}. Error type: ${kind}.`,
      'webhook_failed', `The gateway's message reached your server, but your code failed with ${kind}.`);
  }
  if (last?.outcome === 'started') {
    return one('The webhook arrived, but there is no record that your code finished.', 'The webhook arrived, but there is no record that the handler finished.',
      'webhook_unfinished', 'Your code started handling the webhook but never finished. The app may have restarted or got stuck.');
  }
  if (rejected > 0) {
    return one('A webhook for this payment was rejected by your signature check.', 'A webhook for this payment was rejected by the signature check.',
      'webhook_rejected', 'Your server rejected the webhook. The webhook secret may be wrong, or the message was not from the gateway.');
  }
  if (!recording) {
    return { cause: 'no_webhook_records', causeText: 'There are no webhook records covering this payment, so the cause is not known yet. Wrap your webhook code with trackWebhook. If you already have, check that webhooks are reaching your server at all.', evidence: [], facts: [] };
  }
  return one('No webhook for this payment was recorded.', 'No webhook for this payment was recorded, although webhook recording was on.',
    'webhook_never_arrived', 'The gateway\'s message never reached your code. Check the webhook address in the gateway dashboard and that your server was up.');
}

const same = (a: GatewayPayment, order: CheckedOrder) => a.currency === order.currency && a.amountMinor === order.amountMinor;

/** Describes the order and its payments twice: with real ids for you, and without them for the AI. */
export function collectFacts(order: CheckedOrder, payments: GatewayPayment[]): { evidence: Evidence[]; gatewayFacts: string[] } {
  const amount = formatMoney(order.amountMinor, order.currency);
  const evidence: Evidence[] = [{ id: 'order_1', source: 'order', text: `Your system says order ${order.orderId} is ${ORDER_WORDS[order.status]}, for ${amount}.` }];
  const gatewayFacts: string[] = [];
  payments.forEach((p, index) => {
    const value = p.amountMinor !== undefined && p.currency ? ` for ${formatMoney(p.amountMinor, p.currency)}` : '';
    const extra = `${(p.successCount ?? 1) > 1 ? ` It was charged ${p.successCount} times.` : ''}${p.test ? ' This is a test payment, not real money.' : ''}${
      p.status === 'paid' && p.refundedMinor && p.currency ? ` ${formatMoney(p.refundedMinor, p.currency)} of it was refunded.` : ''}`;
    evidence.push({ id: `gateway_${index + 1}`, source: 'gateway', text: `${GATEWAY_WORDS[order.gateway.name] ?? order.gateway.name} says payment ${p.paymentId} is ${PAYMENT_WORDS[p.status]}${value}.${extra}` });
    gatewayFacts.push(`Payment PAYMENT_${index + 1} is ${PAYMENT_WORDS[p.status]}${value}.${extra}`);
  });
  return { evidence, gatewayFacts };
}

/** Fixed rules. Given one order and what the gateway says, returns the most important problem or nothing. */
export function investigate(
  order: CheckedOrder, payments: GatewayPayment[], events: WebhookEvent[], recording: boolean,
): Problem | undefined {
  const paid = payments.filter((p) => p.status === 'paid');
  const refunded = payments.filter((p) => p.status === 'refunded');
  const amount = formatMoney(order.amountMinor, order.currency);
  const charges = paid.reduce((sum, p) => sum + Math.max(1, p.successCount ?? 1), 0);
  const first = paid[0];

  const { evidence, gatewayFacts } = collectFacts(order, payments);

  const build = (kind: FindingKind, severity: Severity, title: string, action: string, options: { webhooks?: boolean; causeText?: string; since?: Date | undefined } = {}): Problem => {
    const hooks = options.webhooks ? describeWebhooks(events, recording) : undefined;
    const causeText = hooks?.causeText ?? options.causeText ?? '';
    return {
      kind, severity, title: title.replace('ORDER_1', () => order.orderId), action, causeText, cause: hooks?.cause ?? 'not_applicable',
      evidence: [...evidence, ...(hooks?.evidence ?? [])], since: options.since,
      aiFacts: {
        order: [`Order ORDER_1 is ${ORDER_WORDS[order.status]}, for ${amount}.`], gateway: gatewayFacts, webhook: hooks?.facts ?? [],
        problem: title, cause: causeText, action,
      },
    };
  };

  if (first) {
    if (charges > 1) {
      return build('duplicate_charge', 'critical', `Order ORDER_1 was charged ${charges} times`,
        'Check the payments in your gateway dashboard. If they are real duplicates, refund the extra charge yourself.',
        { causeText: 'More than one payment succeeded for the same order. The customer may have retried, or paid twice.', since: paid.at(-1)?.paidAt });
    }
    if (first.test && order.gateway.live) {
      // Never advise delivering an order that was only paid with test money.
      if (order.status !== 'paid') return undefined;
      return build('test_payment_accepted', 'critical', `Order ORDER_1 was marked paid using a test payment`,
        'Do not deliver this order until you check it. Make your live site refuse test payments.',
        { causeText: 'No real money was collected. The live site accepted a payment made in test mode.' });
    }
    const comparable = first.amountMinor !== undefined && first.currency !== undefined
      && (first.currency === order.currency || order.gateway.name !== 'myfatoorah');
    if (comparable && !same(first, order) && (order.status === 'paid' || order.status === 'unpaid')) {
      const factor = first.currency === order.currency && [100, 1000].find((n) => order.amountMinor === first.amountMinor! * n || order.amountMinor * n === first.amountMinor);
      return build('amount_mismatch', 'critical',
        `Order ORDER_1 is ${amount}, but ${formatMoney(first.amountMinor!, first.currency!)} was paid`,
        factor ? `The amounts differ by exactly ${factor} times. getRecentOrders is probably returning the wrong unit: use 200 for AED 200, not 20000.`
          : 'Do not deliver the order until you check it. Compare the price at checkout with the amount sent to the gateway.',
        { causeText: 'The amount or currency paid is not what the order says. The price may have changed after checkout, or someone changed it.', since: first.paidAt });
    }
    const amountNote = comparable ? '' : ' The gateway gave no amount in the same currency, so check the amount first.';
    if (order.status === 'unpaid') {
      return build('paid_not_marked', 'high', `Order ORDER_1 was paid, but your system still says unpaid`,
        `Mark the order as paid and deliver it. Do not charge the customer again.${amountNote}`, { webhooks: true, since: first.paidAt });
    }
    if (order.status === 'cancelled') {
      return build('paid_but_cancelled', 'high', `Order ORDER_1 was cancelled, but the customer paid`,
        'Either restore the order, or refund the customer from your gateway dashboard.', { webhooks: true, since: first.paidAt });
    }
    if (order.status === 'refunded' && order.gateway.reportsRefunds && !first.refundedMinor) {
      return build('refund_not_sent', 'high', `Order ORDER_1 says refunded, but the money was not sent back`,
        'Check whether the refund was started. If not, send it from your gateway dashboard.',
        { causeText: 'Your system recorded a refund, but the gateway has none for this payment.' });
    }
    return undefined;
  }

  if (order.status !== 'paid' || payments.length === 0) return undefined;
  if (refunded.length > 0) {
    return build('refunded_not_updated', 'medium', `Order ORDER_1 was refunded, but your system still says paid`,
      'Mark the order as refunded, and stop delivery if it has not gone out.',
      { causeText: 'The refund was made at the gateway, and your system was not updated.' });
  }
  if (payments.some((p) => p.status === 'authorized')) {
    return build('authorized_not_captured', 'high', `Order ORDER_1 is marked paid, but the money was not collected`,
      'Capture the payment in your gateway dashboard before the approval expires.',
      { causeText: 'The card was approved, but the final step that collects the money did not happen.' });
  }
  if (payments.every((p) => p.status === 'not_found')) {
    return build('payment_not_found', 'critical', `Order ORDER_1 is marked paid, but the gateway has no such payment`,
      'Do not deliver the order until you check it. Confirm the saved payment id and that you use the right gateway account.',
      { causeText: 'The payment id saved with this order does not exist in this gateway account.' });
  }
  return build('marked_paid_not_paid', 'critical', `Order ORDER_1 is marked paid, but no payment succeeded`,
    'Do not deliver the order until you check it. Mark orders paid only after checking with the gateway, not from the return page.',
    { causeText: 'Your system marked the order paid without a successful payment. It may trust the return page or a webhook that was not verified.' });
}
