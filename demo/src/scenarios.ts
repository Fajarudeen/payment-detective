import { createDetective, formatAlert, formatReport, myfatoorah, stripe, telr, type AiOptions, type Detective, type Finding, type Order, type Report, type WebhookInput } from 'payment-detective';
import { fakeGateway, type FakePayment, type GatewayName } from '../../packages/payment-detective/testing/fakes.js';

export const GATEWAYS = ['myfatoorah', 'telr', 'stripe'] as const satisfies readonly GatewayName[];

interface Scenario {
  order: Order['status'];
  /** Order total in the shop, if it is not the amount paid. */
  total?: string;
  payment: FakePayment['state'];
  second?: FakePayment['state'];
  hooks: Array<Pick<WebhookInput, 'outcome' | 'error'>>;
  /** Order status after the shop owner follows the advice. */
  fixed?: Order['status'];
}

// Visitors can only pick one of these names. Nothing they type ever reaches the tool or the AI.
export const SCENARIOS = {
  server_down: { order: 'unpaid', payment: 'paid', hooks: [], fixed: 'paid' },
  database_error: { order: 'unpaid', payment: 'paid', hooks: [1, 2, 3].flatMap(() => [{ outcome: 'started' as const }, { outcome: 'failed' as const, error: 'ER_LOCK_DEADLOCK: Deadlock found when trying to get lock' }]), fixed: 'paid' },
  wrong_secret: { order: 'unpaid', payment: 'paid', hooks: [{ outcome: 'rejected' }], fixed: 'paid' },
  ignored_event: { order: 'unpaid', payment: 'paid', hooks: [{ outcome: 'started' }, { outcome: 'processed' }], fixed: 'paid' },
  paid_late: { order: 'cancelled', payment: 'paid', hooks: [{ outcome: 'started' }, { outcome: 'processed' }], fixed: 'paid' },
  fake_success: { order: 'paid', payment: 'failed', hooks: [], fixed: 'unpaid' },
  changed_price: { order: 'paid', total: '200.00', payment: 'paid', hooks: [{ outcome: 'started' }, { outcome: 'processed' }] },
  charged_twice: { order: 'paid', payment: 'paid', second: 'paid', hooks: [{ outcome: 'started' }, { outcome: 'processed' }] },
  healthy: { order: 'paid', payment: 'paid', hooks: [{ outcome: 'started' }, { outcome: 'processed' }] },
} satisfies Record<string, Scenario>;

export type ScenarioName = keyof typeof SCENARIOS;

const paymentId = (gateway: GatewayName, n: number) =>
  gateway === 'stripe' ? `pi_demo${n}` : gateway === 'telr' ? `TELRDEMO${n}` : String(6_100_000 + n);

export interface World { detective: Detective; report: Report; gatewayLines: string[]; order: Order }

/** Builds a small shop with 12 orders, breaks one of them, and runs the real tool on it. */
export async function runScenario(name: ScenarioName, gateway: GatewayName, options: { fixed?: boolean; ai?: AiOptions } = {}): Promise<World> {
  const scenario: Scenario = SCENARIOS[name];
  const now = Date.now();
  const paidAmount = name === 'changed_price' ? '1.00' : '200.00';
  const payments: FakePayment[] = Array.from({ length: 11 }, (_, i) => ({ id: paymentId(gateway, 101 + i), state: 'paid', amount: `${40 + i * 15}.00`, currency: 'AED' }));
  const orders: Order[] = payments.map((p, i) => ({ orderId: String(1041 + i), status: 'paid', amount: p.amount, currency: 'AED', paymentId: p.id }));

  const ids = [paymentId(gateway, 200)];
  payments.push({ id: ids[0]!, state: scenario.payment, amount: paidAmount, currency: 'AED', minutesAgo: 12 });
  if (scenario.second) { ids.push(paymentId(gateway, 201)); payments.push({ id: ids[1]!, state: scenario.second, amount: '200.00', currency: 'AED', minutesAgo: 11 }); }
  const order: Order = { orderId: '1052', status: options.fixed && scenario.fixed ? scenario.fixed : scenario.order, amount: scenario.total ?? '200.00', currency: 'AED', paymentId: ids };
  orders.push(order);

  const fetch = fakeGateway(gateway, payments, { now });
  let clock = now - 80 * 3_600_000;
  const detective = createDetective({
    gateway: gateway === 'stripe' ? stripe({ apiKey: 'rk_test_demo', fetch }) : gateway === 'telr' ? telr({ storeId: 1000, authKey: 'demo', test: true, fetch }) : myfatoorah({ apiKey: 'demo', country: 'TEST', fetch }),
    getRecentOrders: () => orders, graceMinutes: 0, now: () => new Date(clock), onError: () => undefined,
    ...(options.ai ? { ai: { ...options.ai, maxPerRun: 0 } } : {}),
  });
  await detective.recordWebhook({ paymentId: orders[0]!.paymentId as string, outcome: 'processed' });
  clock = now - 12 * 60_000;
  for (const hook of scenario.hooks) { clock += 1000; await detective.recordWebhook({ ...hook, paymentId: ids[0], type: 'payment.paid' }); }
  clock = now;
  const report = await detective.runOnce();
  const words = { paid: 'Paid', pending: 'Pending', authorized: 'On hold', failed: 'Declined', refunded: 'Refunded' };
  return { detective, report, order, gatewayLines: payments.slice(11).map((p) => `${words[p.state]}, AED ${p.amount}`) };
}

export interface CheckResult {
  shop: { status: string; amount: string };
  gateway: string[];
  webhook: string[];
  ordersChecked: number;
  message: string;
  finding: null | { title: string; why: string; action: string; severity: string; evidence: string[] };
  aiSees: null | string[];
  canFix: boolean;
}

const HOOK_WORDS: Record<string, string> = { started: 'Arrived', processed: 'Handled', failed: 'Your code failed', rejected: 'Refused, bad signature' };

export async function check(name: ScenarioName, gateway: GatewayName, fixed: boolean): Promise<CheckResult> {
  const { detective, report, order, gatewayLines } = await runScenario(name, gateway, { fixed });
  const finding: Finding | undefined = report.findings[0];
  const scenario: Scenario = SCENARIOS[name];
  const preview = finding ? detective.previewAi(finding) : undefined;
  return {
    shop: { status: order.status, amount: `AED ${order.amount}` }, gateway: gatewayLines,
    webhook: scenario.hooks.length ? scenario.hooks.map((h) => HOOK_WORDS[h.outcome]!) : ['Nothing arrived'],
    ordersChecked: report.ordersChecked,
    message: finding ? formatAlert([finding]) : formatReport(report),
    finding: finding ? { title: finding.title, why: finding.causeText, action: finding.action, severity: finding.severity, evidence: finding.evidence.map((e) => e.text) } : null,
    aiSees: preview ? [preview.message, ...Object.values(preview.lookups).flat()] : null,
    canFix: Boolean(scenario.fixed) && !fixed,
  };
}
