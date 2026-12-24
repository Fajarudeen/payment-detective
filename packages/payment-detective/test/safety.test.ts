import { expect, it } from 'vitest';
import { investigate, type CheckedOrder } from '../src/rules.js';
import type { GatewayPayment, WebhookEvent } from '../src/types.js';

// A small repeatable random generator, so a failure can be reproduced.
let seed = 7;
const random = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;

it('never gives dangerous advice, in 50,000 random situations', () => {
  let delivered = 0;
  for (let i = 0; i < 50_000; i++) {
    const gateway = { name: pick(['stripe', 'telr', 'myfatoorah']), reportsRefunds: pick([true, false]), live: pick([true, false]), lookup: async () => { throw new Error(); } };
    const order: CheckedOrder = { orderId: 'A', status: pick(['unpaid', 'paid', 'cancelled', 'refunded'] as const), amountMinor: pick([100, 20000]), currency: pick(['AED', 'USD']), paymentIds: ['1'], gateway };
    const payments: GatewayPayment[] = Array.from({ length: pick([1, 1, 2, 3]) }, (_, n) => ({
      paymentId: String(n), status: pick(['paid', 'pending', 'authorized', 'failed', 'refunded', 'not_found'] as const), amountMinor: pick([100, 20000, undefined]),
      currency: pick(['AED', 'USD', undefined]), test: pick([true, false]), refundedMinor: pick([0, 50, undefined]), successCount: pick([undefined, 1, 2]),
    }));
    const events: WebhookEvent[] = Array.from({ length: pick([0, 1, 3]) }, (_, n) => ({ at: n, outcome: pick(['started', 'processed', 'failed', 'rejected'] as const), type: pick([undefined, 'a', 'b']) }));
    const problem = investigate(order, payments, events, pick([true, false]));
    if (!problem) continue;
    expect(problem.title).not.toContain('ORDER_1');
    expect(problem.evidence.length).toBeGreaterThan(0);
    if (/^Mark the order as paid/.test(problem.action)) {
      delivered++;
      const paid = payments.filter((p) => p.status === 'paid');
      expect(paid).toHaveLength(1);
      expect(gateway.live && paid[0]!.test).toBe(false);
      const same = paid[0]!.amountMinor === order.amountMinor && paid[0]!.currency === order.currency;
      expect(same || problem.action.includes('check the amount first')).toBe(true);
    }
  }
  expect(delivered).toBeGreaterThan(100);
});
