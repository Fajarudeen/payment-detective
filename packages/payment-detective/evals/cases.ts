// Hand-labelled incidents. Each label was written from the story, before running the rules.
import type { FakePayment, GatewayName } from '../testing/fakes.js';
import type { Cause, FindingKind, Order, WebhookInput } from '../src/index.js';

type Hook = Omit<WebhookInput, 'paymentId'> & { paymentId?: string };
export interface Case {
  story: string;
  gateway?: GatewayName;
  live?: boolean;
  orders: Array<Partial<Order> & { orderId: string; status: Order['status'] }>;
  payments: FakePayment[];
  hooks?: Hook[];
  /** False when webhook recording was not set up. */
  recording?: boolean;
  /** Expected: order id → problem. An empty object means no problem may be reported. */
  expect: Record<string, FindingKind | [FindingKind, Cause]>;
}
type State = FakePayment['state'];
const pay = (id: string, state: State = 'paid', amount = '200.00', extra: Partial<FakePayment> = {}): FakePayment => ({ id, state, amount, currency: 'AED', ...extra });
const ord = (status: Order['status'], paymentId: Order['paymentId'], extra: Partial<Order> = {}) => ({ orderId: 'A1', status, paymentId, amount: 200, currency: 'AED', ...extra }) as Case['orders'][number];
const S = 'pi_1', M = '7001', T = 'TELRREF001';
const hook = (outcome: Hook['outcome'], error?: string, type = 'payment.paid'): Hook => ({ outcome, error, type });

export const cases: Case[] = [
  // Customer paid, order still unpaid: one per cause and gateway
  { story: 'Stripe paid, server was down so no webhook came', orders: [ord('unpaid', S)], payments: [pay(S)], expect: { A1: ['paid_not_marked', 'webhook_never_arrived'] } },
  { story: 'MyFatoorah paid, webhook address wrong', gateway: 'myfatoorah', orders: [ord('unpaid', M)], payments: [pay(M)], expect: { A1: ['paid_not_marked', 'webhook_never_arrived'] } },
  { story: 'Telr paid, no message received', gateway: 'telr', orders: [ord('unpaid', T)], payments: [pay(T)], expect: { A1: ['paid_not_marked', 'webhook_never_arrived'] } },
  { story: 'Database deadlock in the handler', orders: [ord('unpaid', S)], payments: [pay(S)], hooks: [hook('started'), hook('failed', 'ER_LOCK_DEADLOCK: Deadlock found')], expect: { A1: ['paid_not_marked', 'webhook_failed'] } },
  { story: 'Handler failed three times on retries', orders: [ord('unpaid', S)], payments: [pay(S)], hooks: [hook('failed', 'timeout'), hook('failed', 'timeout'), hook('failed', 'timeout')], expect: { A1: ['paid_not_marked', 'webhook_failed'] } },
  { story: 'Code bug in the handler, MyFatoorah', gateway: 'myfatoorah', orders: [ord('unpaid', M)], payments: [pay(M)], hooks: [hook('failed', "TypeError: Cannot read properties of undefined (reading 'id')")], expect: { A1: ['paid_not_marked', 'webhook_failed'] } },
  { story: 'App restarted in the middle of the webhook', orders: [ord('unpaid', S)], payments: [pay(S)], hooks: [hook('started')], expect: { A1: ['paid_not_marked', 'webhook_unfinished'] } },
  { story: 'Wrong webhook secret', orders: [ord('unpaid', S)], payments: [pay(S)], hooks: [hook('rejected')], expect: { A1: ['paid_not_marked', 'webhook_rejected'] } },
  { story: 'Handler ignores this event type and returns OK', orders: [ord('unpaid', S)], payments: [pay(S)], hooks: [hook('started'), hook('processed')], expect: { A1: ['paid_not_marked', 'webhook_ok_order_not_updated'] } },
  { story: 'Webhooks were never recorded, so the cause is unknown', orders: [ord('unpaid', S)], payments: [pay(S)], recording: false, expect: { A1: ['paid_not_marked', 'no_webhook_records'] } },
  { story: 'Fake rejected webhooks after a real failure must not hide it', orders: [ord('unpaid', S)], payments: [pay(S)], hooks: [hook('failed', 'connect ECONNREFUSED'), hook('rejected'), hook('rejected')], expect: { A1: ['paid_not_marked', 'webhook_failed'] } },
  { story: 'The "created" event worked but "succeeded" failed', orders: [ord('unpaid', S)], payments: [pay(S)], hooks: [hook('failed', 'timeout', 'payment_intent.succeeded'), hook('processed', undefined, 'payment_intent.created')], expect: { A1: ['paid_not_marked', 'webhook_failed'] } },
  { story: 'First try failed at the bank, second try paid, order not updated', orders: [ord('unpaid', ['pi_0', S])], payments: [pay('pi_0', 'failed'), pay(S)], expect: { A1: 'paid_not_marked' } },
  { story: 'Webhook recorded with only the order id', gateway: 'myfatoorah', orders: [ord('unpaid', M)], payments: [pay(M)], hooks: [{ outcome: 'failed', orderId: 'A1', paymentId: '99', error: 'timeout' }], expect: { A1: ['paid_not_marked', 'webhook_failed'] } },
  { story: 'Kuwaiti dinar with three decimals', gateway: 'myfatoorah', orders: [ord('unpaid', M, { amount: '12.750', currency: 'KWD' })], payments: [pay(M, 'paid', '12.750', { currency: 'KWD' })], expect: { A1: 'paid_not_marked' } },
  { story: 'Paid after the order expired and was cancelled', orders: [ord('cancelled', S)], payments: [pay(S)], expect: { A1: 'paid_but_cancelled' } },
  { story: 'Cancelled order paid, MyFatoorah', gateway: 'myfatoorah', orders: [ord('cancelled', M)], payments: [pay(M)], expect: { A1: 'paid_but_cancelled' } },
  { story: 'Cancelled order paid, Telr', gateway: 'telr', orders: [ord('cancelled', T)], payments: [pay(T)], expect: { A1: 'paid_but_cancelled' } },

  // Marked paid without money
  { story: 'Shop trusted the return page, payment failed', orders: [ord('paid', S)], payments: [pay(S, 'failed')], expect: { A1: 'marked_paid_not_paid' } },
  { story: 'Marked paid while still in progress', orders: [ord('paid', S)], payments: [pay(S, 'pending')], expect: { A1: 'marked_paid_not_paid' } },
  { story: 'MyFatoorah failed, order says paid', gateway: 'myfatoorah', orders: [ord('paid', M)], payments: [pay(M, 'failed')], expect: { A1: 'marked_paid_not_paid' } },
  { story: 'Telr declined, order says paid', gateway: 'telr', orders: [ord('paid', T)], payments: [pay(T, 'failed')], expect: { A1: 'marked_paid_not_paid' } },
  { story: 'Two tries, both failed, order says paid', orders: [ord('paid', ['pi_0', S])], payments: [pay('pi_0', 'failed'), pay(S, 'failed')], expect: { A1: 'marked_paid_not_paid' } },
  { story: 'Made-up payment id on a paid order', orders: [ord('paid', 'pi_fake9')], payments: [], expect: { A1: 'payment_not_found' } },
  { story: 'Made-up invoice id, MyFatoorah', gateway: 'myfatoorah', orders: [ord('paid', '123456')], payments: [], expect: { A1: 'payment_not_found' } },
  { story: 'Card approved but never captured', orders: [ord('paid', S)], payments: [pay(S, 'authorized')], expect: { A1: 'authorized_not_captured' } },
  { story: 'Telr payment on hold, order says paid', gateway: 'telr', orders: [ord('paid', T)], payments: [pay(T, 'authorized')], expect: { A1: 'authorized_not_captured' } },
  { story: 'Live Telr shop accepted a test payment', gateway: 'telr', live: true, orders: [ord('paid', T)], payments: [pay(T, 'paid', '200.00', { test: true })], expect: { A1: 'test_payment_accepted' } },

  // Wrong amounts
  { story: 'Customer changed the price to AED 1', orders: [ord('paid', S)], payments: [pay(S, 'paid', '1.00')], expect: { A1: 'amount_mismatch' } },
  { story: 'Short payment on an unpaid order must not say "deliver"', orders: [ord('unpaid', S)], payments: [pay(S, 'paid', '20.00')], expect: { A1: 'amount_mismatch' } },
  { story: 'Charged in the wrong currency', orders: [ord('paid', S)], payments: [pay(S, 'paid', '200.00', { currency: 'USD' })], expect: { A1: 'amount_mismatch' } },
  { story: 'One fils short, KWD', gateway: 'myfatoorah', orders: [ord('paid', M, { amount: '10.000', currency: 'KWD' })], payments: [pay(M, 'paid', '9.999', { currency: 'KWD' })], expect: { A1: 'amount_mismatch' } },
  { story: 'Telr amount is lower than the order', gateway: 'telr', orders: [ord('paid', T)], payments: [pay(T, 'paid', '150.00')], expect: { A1: 'amount_mismatch' } },
  { story: 'Developer returned fils instead of dirhams', orders: [ord('paid', S, { amount: 20000 })], payments: [pay(S)], expect: { A1: 'amount_mismatch' } },
  { story: 'Paid more than the order', orders: [ord('paid', S)], payments: [pay(S, 'paid', '250.00')], expect: { A1: 'amount_mismatch' } },

  // Charged twice, or one payment used twice
  { story: 'Customer retried and both tries were charged', orders: [ord('paid', [S, 'pi_2'])], payments: [pay(S), pay('pi_2')], expect: { A1: 'duplicate_charge' } },
  { story: 'Charged twice and order still unpaid', orders: [ord('unpaid', [S, 'pi_2'])], payments: [pay(S), pay('pi_2')], expect: { A1: 'duplicate_charge' } },
  { story: 'Two charges on one MyFatoorah invoice', gateway: 'myfatoorah', orders: [ord('paid', M)], payments: [pay(M, 'paid', '200.00', { charges: 2 })], expect: { A1: 'duplicate_charge' } },
  { story: 'One payment id reused to get a second order free', orders: [ord('paid', S), ord('paid', S, { orderId: 'A2' })], payments: [pay(S)], expect: { A1: 'payment_reused', A2: 'payment_reused' } },
  { story: 'Cheap payment reused on an expensive order', orders: [ord('paid', S), ord('paid', S, { orderId: 'A2', amount: 900 })], payments: [pay(S)], expect: { A1: 'payment_reused', A2: 'payment_reused' } },

  // Refunds
  { story: 'Refunded from the Stripe dashboard only', orders: [ord('paid', S)], payments: [pay(S, 'refunded')], expect: { A1: 'refunded_not_updated' } },
  { story: 'Shop says refunded, gateway never sent it', orders: [ord('refunded', S)], payments: [pay(S)], expect: { A1: 'refund_not_sent' } },

  // Nothing wrong. These catch false alarms.
  { story: 'Normal paid order, Stripe', orders: [ord('paid', S)], payments: [pay(S)], hooks: [hook('processed')], expect: {} },
  { story: 'Normal paid order, MyFatoorah', gateway: 'myfatoorah', orders: [ord('paid', M)], payments: [pay(M)], expect: {} },
  { story: 'Normal paid order, Telr', gateway: 'telr', orders: [ord('paid', T)], payments: [pay(T)], expect: {} },
  { story: 'Paid one minute ago, webhook is still on its way', orders: [ord('unpaid', S)], payments: [pay(S, 'paid', '200.00', { minutesAgo: 1 })], expect: {} },
  { story: 'Customer has not finished paying', orders: [ord('unpaid', S)], payments: [pay(S, 'pending')], expect: {} },
  { story: 'Payment failed and order is unpaid', orders: [ord('unpaid', S)], payments: [pay(S, 'failed')], expect: {} },
  { story: 'Cancelled and never paid', orders: [ord('cancelled', S)], payments: [pay(S, 'failed')], expect: {} },
  { story: 'First try failed, second paid, order paid', orders: [ord('paid', ['pi_0', S])], payments: [pay('pi_0', 'failed'), pay(S)], expect: {} },
  { story: 'Refunded everywhere', orders: [ord('refunded', S)], payments: [pay(S, 'refunded')], expect: {} },
  { story: 'Partly refunded, order still paid', orders: [ord('paid', S)], payments: [pay(S, 'paid', '200.00', { refunded: '50.00' })], expect: {} },
  { story: 'Partly refunded, order says refunded', orders: [ord('refunded', S)], payments: [pay(S, 'paid', '200.00', { refunded: '50.00' })], expect: {} },
  { story: 'Duplicate already refunded', orders: [ord('paid', [S, 'pi_2'])], payments: [pay(S), pay('pi_2', 'refunded')], expect: {} },
  { story: 'Amount given as text with a comma', orders: [ord('paid', S, { amount: '1,200.50' })], payments: [pay(S, 'paid', '1200.50')], expect: {} },
  { story: 'Float noise in the amount (0.1 + 0.2)', orders: [ord('paid', S, { amount: 0.1 + 0.2 })], payments: [pay(S, 'paid', '0.30')], expect: {} },
  { story: 'Japanese yen with no decimals', orders: [ord('paid', S, { amount: 5000, currency: 'jpy' })], payments: [pay(S, 'paid', '5000', { currency: 'JPY' })], expect: {} },
  { story: 'Webhook failed first, worked on retry, order paid', orders: [ord('paid', S)], payments: [pay(S)], hooks: [hook('failed', 'timeout'), hook('processed')], expect: {} },
  { story: 'MyFatoorah account in KWD, order in AED: amounts are not comparable', gateway: 'myfatoorah', orders: [ord('paid', M)], payments: [pay(M, 'paid', '16.700', { currency: 'KWD' })], expect: {} },
  { story: 'Cash order with no payment id', orders: [ord('paid', undefined)], payments: [], expect: {} },
];
