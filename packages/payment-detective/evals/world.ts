import { createDetective, myfatoorah, stripe, telr, type AiOptions, type Report } from '../src/index.js';
import { fakeGateway } from '../testing/fakes.js';
import type { Case } from './cases.js';

const NOW = Date.UTC(2026, 11, 25, 8, 0, 0);

/** Runs one case through the real gateway code, rules and masking. Only the network is fake. */
export async function runCase(c: Case, ai?: AiOptions): Promise<Report> {
  const name = c.gateway ?? 'stripe';
  const live = c.live ?? false;
  const fetch = fakeGateway(name, c.payments, { now: NOW, live });
  const gateway = name === 'stripe' ? stripe({ apiKey: live ? 'rk_live_example' : 'rk_test_example', fetch })
    : name === 'telr' ? telr({ storeId: 1234, authKey: 'example', test: !live, fetch })
      : myfatoorah({ apiKey: 'example', country: live ? 'AE' : 'TEST', fetch });
  let clock = NOW - 100 * 3_600_000;
  const detective = createDetective({
    gateway, getRecentOrders: () => c.orders as never, now: () => new Date(clock), graceMinutes: 5, ...(ai ? { ai } : {}),
  });
  if (c.recording !== false) await detective.recordWebhook({ paymentId: 'other', outcome: 'processed' });
  clock = NOW - 50 * 60_000;
  const main = [c.payments.at(-1)?.id ?? 'none'];
  for (const h of c.hooks ?? []) { clock += 1000; await detective.recordWebhook({ paymentId: main[0], ...h }); }
  // Two checks, ten minutes apart, as in real use. Payments without an exact time need the second one.
  clock = NOW;
  const first = await detective.runOnce();
  if (first.waiting === 0 || c.payments.some((p) => (p.minutesAgo ?? 60) < 5)) return first;
  clock = NOW + 10 * 60_000;
  return detective.runOnce();
}
