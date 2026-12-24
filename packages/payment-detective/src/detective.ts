import { createInvestigator, previewAi, type AiOptions } from './ai.js';
import type { AlertFunction } from './alerts.js';
import { ConfigError } from './errors.js';
import { formatAlert } from './format.js';
import { GatewayError } from './http.js';
import { classifyError, cleanText, errorMessage, maskText, secretScrubber } from './mask.js';
import { cleanCurrency, toMinor } from './money.js';
import { collectFacts, investigate, type CheckedOrder, type Problem as Trouble } from './rules.js';
import { memoryStore, type SeenProblem, type Store } from './store.js';
import type { Explanation, Finding, Gateway, GatewayPayment, Order, OrderStatus, Problem, Report, WebhookEvent, WebhookInput } from './types.js';

export interface DetectiveOptions {
  /** stripe(...), myfatoorah(...) or telr(...). Pass a list if you use more than one. */
  gateway: Gateway | Gateway[];
  /** Your function. Return the orders created or changed since the given time. */
  getRecentOrders: (range: { since: Date }) => Promise<Order[]> | Order[];
  /** Called when new problems are found. If it throws, the alert is tried again next time. */
  onAlert?: AlertFunction;
  /** Optional. Adds a plain-English explanation. Finding problems never depends on it. */
  ai?: AiOptions;
  /** Where to keep webhook records and alert history. Default: memory. */
  store?: Store;
  /** How long a payment may take to reach your system before it counts as a problem. Default 5. */
  graceMinutes?: number;
  /** How far back to look. Default 72. */
  lookbackHours?: number;
  /** Most orders per check. Default 1000. */
  maxOrders?: number;
  /** Gateway lookups at the same time. Default 4. */
  concurrency?: number;
  /** Where to report trouble in the background. Default: console.error. */
  onError?: (message: string) => void;
  /** For tests. */
  now?: () => Date;
}

export interface Detective {
  /** Runs one check now. */
  runOnce(): Promise<Report>;
  /** Checks again and again. Returns a function that stops it. Call it in one process only. */
  start(options?: { everyMinutes?: number }): () => void;
  /** Wrap your webhook code with this. It records what happened and never changes the result. */
  trackWebhook<T>(info: { paymentId?: string | number | undefined; orderId?: string | number | undefined; type?: string | undefined }, handler: () => Promise<T> | T): Promise<T>;
  /** Or record the result yourself. Never throws. */
  recordWebhook(event: WebhookInput): Promise<void>;
  /** Shows exactly what would be sent to the AI for a problem. */
  previewAi(finding: Finding): ReturnType<typeof previewAi>;
  /** Asks the AI to explain one problem. Needs the "ai" setting. */
  explain(finding: Finding): Promise<Explanation>;
}

const STATUSES: ReadonlySet<string> = new Set<OrderStatus>(['unpaid', 'paid', 'cancelled', 'refunded']);
const MINUTE = 60_000;
const MAX_PAYMENTS_PER_ORDER = 10;

function numberSetting(name: string, value: number | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !(value >= min && value <= max)) throw new ConfigError(`${name} must be a number from ${min} to ${max}.`);
  return value;
}

/** Your functions get two minutes. Without a limit, one stuck database call would stop all later checks. */
async function inTime<T>(what: string, work: () => Promise<T> | T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      (async () => work())(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} took longer than 2 minutes.`)), 2 * MINUTE); }),
    ]);
  } finally { clearTimeout(timer); }
}

function cleanId(value: unknown): string | undefined {
  if (typeof value === 'number' ? !Number.isSafeInteger(value) : typeof value !== 'string') return undefined;
  const id = String(value).trim();
  return id !== '' && id.length <= 200 && cleanText(id) === id ? id : undefined;
}

export function createDetective(options: DetectiveOptions): Detective {
  if (!options || typeof options !== 'object') throw new ConfigError('createDetective needs a settings object.');
  const gateways = Array.isArray(options.gateway) ? options.gateway : [options.gateway];
  if (gateways.length === 0 || gateways.some((g) => typeof g?.lookup !== 'function')) {
    throw new ConfigError('gateway is missing. Example: gateway: myfatoorah({ apiKey: process.env.MYFATOORAH_KEY, country: "TEST" })');
  }
  const byName = new Map(gateways.map((g) => [g.name, g]));
  if (byName.size !== gateways.length) throw new ConfigError('Two gateways have the same name. Create a separate detective for each account.');
  if (typeof options.getRecentOrders !== 'function') throw new ConfigError('getRecentOrders is missing. It must be a function that returns your recent orders.');
  if (options.onAlert !== undefined && typeof options.onAlert !== 'function') throw new ConfigError('onAlert must be a function.');

  const graceMs = numberSetting('graceMinutes', options.graceMinutes, 5, 0, 1440) * MINUTE;
  const lookbackMs = numberSetting('lookbackHours', options.lookbackHours, 72, 1, 24 * 90) * 60 * MINUTE;
  const maxOrders = numberSetting('maxOrders', options.maxOrders, 1000, 1, 50_000);
  const concurrency = Math.floor(numberSetting('concurrency', options.concurrency, 4, 1, 20));
  const maxAi = numberSetting('ai.maxPerRun', options.ai?.maxPerRun, 10, 0, 1000);
  const store = options.store ?? memoryStore();
  const investigator = options.ai ? createInvestigator(options.ai) : undefined;
  const scrub = secretScrubber([options.ai?.apiKey]);
  const now = options.now ?? (() => new Date());
  const reportError = (message: string) => {
    try { (options.onError ?? ((m: string) => console.error(`[payment-detective] ${m}`)))(message); } catch { /* never break the app */ }
  };
  let recordingSince: number | undefined;
  let running: Promise<Report> | undefined;
  let rejectedWindow = { start: 0, count: 0 };

  async function recordWebhook(input: WebhookInput): Promise<void> {
    try {
      const at = now().getTime();
      recordingSince ??= at;
      if (input.outcome === 'rejected') {
        // Webhook addresses are public. A flood of fakes must not push out real records.
        if (at - rejectedWindow.start > MINUTE) rejectedWindow = { start: at, count: 0 };
        if (++rejectedWindow.count > 60) return;
      }
      const paymentId = cleanId(input.paymentId);
      const orderId = cleanId(input.orderId);
      if (!paymentId && !orderId) {
        reportError('recordWebhook needs a paymentId or an orderId. This event was not recorded.');
        return;
      }
      const hasError = input.error !== undefined && input.error !== null;
      const event: WebhookEvent = {
        at, outcome: input.outcome, paymentId, orderId,
        type: input.type === undefined ? undefined : maskText(input.type, 80),
        errorKind: hasError ? classifyError(input.error) : undefined,
        errorText: hasError ? maskText(errorMessage(input.error)) : undefined,
      };
      await store.addWebhook(event);
    } catch (error) { reportError(`Could not record a webhook: ${scrub(error)}`); }
  }

  async function trackWebhook<T>(info: Parameters<Detective['trackWebhook']>[0], handler: () => Promise<T> | T): Promise<T> {
    // Not awaited: a slow store must never delay your payment code.
    const started = recordWebhook({ ...info, outcome: 'started' });
    try {
      const result = await handler();
      void started.then(() => recordWebhook({ ...info, outcome: 'processed' }));
      return result;
    } catch (error) {
      void started.then(() => recordWebhook({ ...info, outcome: 'failed', error }));
      throw error;
    }
  }

  function readOrder(raw: Order): CheckedOrder | 'no_payment' | { error: string; orderId?: string | undefined } {
    if (!raw || typeof raw !== 'object') return { error: 'getRecentOrders returned something that is not an order.' };
    const orderId = cleanId(raw.orderId);
    if (!orderId) return { error: 'An order has no valid orderId.' };
    if (!STATUSES.has(raw.status)) return { orderId, error: `Status "${cleanText(raw.status, 30)}" is not known. Use unpaid, paid, cancelled or refunded.` };
    const list = Array.isArray(raw.paymentId) ? raw.paymentId as unknown[] : [raw.paymentId];
    const given = list.filter((id) => id !== null && id !== undefined && id !== '');
    if (given.length === 0) return 'no_payment';
    const paymentIds = [...new Set(given.map(cleanId))];
    if (paymentIds.includes(undefined)) return { orderId, error: 'The paymentId is not valid.' };
    if (paymentIds.length > MAX_PAYMENTS_PER_ORDER) return { orderId, error: `More than ${MAX_PAYMENTS_PER_ORDER} payments on one order.` };
    const currency = cleanCurrency(raw.currency);
    if (!currency) return { orderId, error: 'The currency must be a three-letter code such as AED.' };
    const amountMinor = toMinor(raw.amount, currency);
    if (amountMinor === undefined) return { orderId, error: 'The amount is not valid. Use 200 or "200.00".' };
    const gateway = raw.gateway === undefined || raw.gateway === null ? (gateways.length === 1 ? gateways[0] : undefined) : byName.get(raw.gateway);
    if (!gateway) return { orderId, error: `Set "gateway" on this order to one of: ${[...byName.keys()].join(', ')}.` };
    return { orderId, status: raw.status, amountMinor, currency, paymentIds: paymentIds as string[], gateway };
  }

  async function check(): Promise<Report> {
    const checkedAt = now();
    const problems: Problem[] = [];
    const report: Report = { checkedAt, ordersChecked: 0, ordersWithoutPayment: 0, findings: [], newFindings: [], resolved: [], waiting: 0, problems };

    let raw: Order[];
    try {
      raw = await inTime('It', () => options.getRecentOrders({ since: new Date(checkedAt.getTime() - lookbackMs) }));
      if (!Array.isArray(raw)) throw new Error('getRecentOrders must return a list of orders.');
    } catch (error) {
      problems.push({ where: 'orders', message: `getRecentOrders failed: ${scrub(error)}` });
      return report;
    }
    if (raw.length > maxOrders) {
      problems.push({ where: 'orders', message: `Only the first ${maxOrders} of ${raw.length} orders were checked. Raise maxOrders or lower lookbackHours.` });
    }
    const orders = new Map<string, CheckedOrder>();
    for (const item of raw.slice(0, maxOrders)) {
      const order = readOrder(item);
      if (order === 'no_payment') report.ordersWithoutPayment++;
      else if ('error' in order) problems.push({ where: 'orders', message: order.error, orderId: order.orderId });
      else if (orders.has(order.orderId)) problems.push({ where: 'orders', message: 'This order was returned twice. Only the first was used.', orderId: order.orderId });
      else orders.set(order.orderId, order);
    }

    // Look up each payment once, a few at a time.
    const keyOf = (gateway: Gateway, id: string) => `${gateway.name}\n${id}`;
    const wanted = new Map<string, { gateway: Gateway; id: string }>();
    for (const order of orders.values()) for (const id of order.paymentIds) wanted.set(keyOf(order.gateway, id), { gateway: order.gateway, id });
    const answers = new Map<string, GatewayPayment>();
    const failures = new Map<string, string>();
    const blocked = new Set<string>();
    const misses = new Map<string, number>();
    const queue = [...wanted];
    await Promise.all(Array.from({ length: concurrency }, async () => {
      for (let item = queue.shift(); item; item = queue.shift()) {
        const [key, { gateway, id }] = item;
        if (blocked.has(gateway.name)) continue;
        try { answers.set(key, await gateway.lookup(id)); }
        catch (error) {
          const known = error instanceof GatewayError;
          if (known && (error.code === 'auth' || error.code === 'rate_limit' || error.code === 'unavailable')) {
            const count = (misses.get(gateway.name) ?? 0) + 1;
            misses.set(gateway.name, count);
            // A wrong key or a gateway that is down: stop instead of repeating it for every order.
            if ((error.code === 'auth' || count >= 5) && !blocked.has(gateway.name)) {
              blocked.add(gateway.name);
              problems.push({ where: 'gateway', message: `${error.message} The other ${gateway.name} orders were not checked.` });
              continue;
            }
          }
          failures.set(key, known ? error.message : `${gateway.name} lookup failed: ${scrub(error)}`);
        }
      }
    }));

    // Nearly everything missing means the wrong account, not a disaster.
    for (const gateway of gateways) {
      const found = [...wanted].filter(([, w]) => w.gateway === gateway).flatMap(([key]) => answers.get(key) ?? []);
      const missing = found.filter((p) => p.status === 'not_found').length;
      if (missing >= 5 && missing / found.length > 0.5) {
        blocked.add(gateway.name);
        problems.push({ where: 'gateway', message: `${missing} of ${found.length} payments do not exist at ${gateway.name}. You are probably using a test key with live orders, or the wrong account, so nothing was reported.` });
      }
    }

    let events: WebhookEvent[] = [];
    let seen = new Map<string, SeenProblem>();
    try {
      events = (await inTime('Reading', () => store.listWebhooks())).slice().sort((a, b) => a.at - b.at);
      seen = new Map((await inTime('Reading', () => store.loadState()))?.seen ?? []);
    } catch (error) { problems.push({ where: 'store', message: `Could not read saved records: ${scrub(error)}` }); }
    const recordedFrom = Math.min(recordingSince ?? Infinity, events[0]?.at ?? Infinity);
    const byPayment = new Map<string, WebhookEvent[]>();
    const byOrder = new Map<string, WebhookEvent[]>();
    const add = (map: Map<string, WebhookEvent[]>, key: string, event: WebhookEvent) => {
      const list = map.get(key) ?? [];
      // One rejected event says as much as a thousand, and must never push out genuine ones.
      if (event.outcome === 'rejected' && list.some((e) => e.outcome === 'rejected')) return;
      if (list.length >= 50) list.splice(list.findIndex((e) => e.outcome !== 'rejected'), 1);
      map.set(key, [...list, event]);
    };
    for (const event of events) {
      if (event.paymentId) add(byPayment, event.paymentId, event);
      if (event.orderId) add(byOrder, event.orderId, event);
    }

    // One payment used for two paid orders.
    const users = new Map<string, CheckedOrder[]>();
    for (const order of orders.values()) if (order.status === 'paid') {
      for (const id of order.paymentIds) users.set(keyOf(order.gateway, id), [...(users.get(keyOf(order.gateway, id)) ?? []), order]);
    }

    const present = new Map<string, SeenProblem>();
    const checked = new Set<string>();
    for (const order of orders.values()) {
      if (blocked.has(order.gateway.name)) continue;
      const failure = order.paymentIds.map((id) => failures.get(keyOf(order.gateway, id))).find(Boolean);
      const payments = order.paymentIds.flatMap((id) => answers.get(keyOf(order.gateway, id)) ?? []);
      if (failure || payments.length !== order.paymentIds.length) {
        problems.push({ where: 'gateway', orderId: order.orderId, message: failure ?? 'The payment could not be checked.' });
        continue;
      }
      checked.add(order.orderId);
      report.ordersChecked++;

      const own = [...new Set([...(byOrder.get(order.orderId) ?? []), ...order.paymentIds.flatMap((id) => byPayment.get(id) ?? [])])].sort((a, b) => a.at - b.at);
      const paidAt = payments.find((p) => p.status === 'paid')?.paidAt?.getTime();
      const recording = recordedFrom <= (paidAt ?? checkedAt.getTime() - lookbackMs);
      let problem: Trouble | undefined = investigate(order, payments, own, recording);

      const shared = order.paymentIds.map((id) => users.get(keyOf(order.gateway, id)) ?? []).find((list) => list.length > 1);
      if (shared && order.status === 'paid' && payments.some((p) => p.status === 'paid') && problem?.kind !== 'duplicate_charge' && problem?.kind !== 'test_payment_accepted') {
        const others = shared.filter((o) => o !== order).map((o) => o.orderId);
        const base = collectFacts(order, payments);
        const title = `Order ${order.orderId} uses the same payment as ${others.length === 1 ? `order ${others[0]}` : `${others.length} other orders`}`;
        const causeText = 'One payment was used to mark more than one order as paid. This can be a bug or fraud. It is normal only if you split one checkout into several orders.';
        const action = 'Check both orders before you deliver. Save each payment id with a unique rule in your database.';
        problem = {
          kind: 'payment_reused', severity: 'critical', cause: 'not_applicable', title, causeText, action,
          evidence: base.evidence.filter((e) => e.source === 'gateway').concat({ id: 'order_1', source: 'order', text: `The same payment id is saved on ${shared.length} paid orders.` }),
          aiFacts: { gateway: base.gatewayFacts, webhook: [], order: [`The same payment id is saved on ${shared.length} paid orders, including ORDER_1.`], problem: 'ORDER_1 uses the same payment as another paid order.', cause: causeText, action },
        };
      }
      if (!problem) continue;

      const id = `${problem.kind}:${order.orderId}`;
      const before = seen.get(id);
      const firstSeenAt = before?.firstSeenAt ?? checkedAt.getTime();
      const since = Math.min(firstSeenAt, problem.since?.getTime() ?? Infinity);
      present.set(id, { orderId: order.orderId, firstSeenAt, alertedAt: before?.alertedAt });
      // A payment made seconds ago is normal. Wait before calling it a problem.
      if (checkedAt.getTime() - since < graceMs) { report.waiting++; continue; }
      const { since: _since, ...rest } = problem;
      report.findings.push({ id, orderId: order.orderId, paymentIds: order.paymentIds, gateway: order.gateway.name, firstSeenAt: new Date(firstSeenAt), ...rest });
    }

    const rank = { critical: 0, high: 1, medium: 2 };
    report.findings.sort((a, b) => rank[a.severity] - rank[b.severity]);
    report.newFindings = report.findings.filter((f) => !present.get(f.id)?.alertedAt);

    const wrongNow = new Set([...present.values()].map((p) => p.orderId));
    for (const [id, item] of seen) {
      if (present.has(id)) continue;
      if (checked.has(item.orderId)) {
        if (item.alertedAt && !wrongNow.has(item.orderId) && !report.resolved.includes(item.orderId)) report.resolved.push(item.orderId);
      }
      // Not checked this time (gateway down, or outside the window): remember it for a while.
      else if (checkedAt.getTime() - item.firstSeenAt < 2 * lookbackMs) present.set(id, item);
    }

    if (investigator) {
      const chosen = report.newFindings.slice(0, maxAi);
      let failed = 0;
      await Promise.all(Array.from({ length: Math.min(3, chosen.length) }, async () => {
        for (let finding = chosen.shift(); finding; finding = chosen.shift()) {
          try { finding.explanation = await investigator.explain(finding); }
          catch (error) { problems.push({ where: 'ai', orderId: finding.orderId, message: scrub(error) });
            // When the AI service is down, send the alert now instead of waiting for every try.
            if (++failed >= 3) chosen.length = 0;
          }
        }
      }));
    }

    if (report.newFindings.length > 0) {
      try {
        await inTime('onAlert', () => options.onAlert?.(formatAlert(report.newFindings), report.newFindings));
        for (const finding of report.newFindings) present.get(finding.id)!.alertedAt = checkedAt.getTime();
      } catch (error) { problems.push({ where: 'alert', message: `The alert was not sent and will be tried again: ${scrub(error)}` }); }
    }
    try { await inTime('Saving', () => store.saveState({ seen: [...present] })); }
    catch (error) { problems.push({ where: 'store', message: `Could not save records: ${scrub(error)}` }); }
    return report;
  }

  const runOnce = () => (running ??= check().finally(() => { running = undefined; }));

  return {
    runOnce, trackWebhook, recordWebhook, previewAi,
    async explain(finding) {
      if (!investigator) throw new ConfigError('Add the "ai" setting to createDetective to use explain().');
      return investigator.explain(finding);
    },
    start({ everyMinutes } = {}) {
      const every = numberSetting('everyMinutes', everyMinutes, 10, 1, 1440) * MINUTE;
      let timer: NodeJS.Timeout | undefined;
      let stopped = false;
      const loop = async () => {
        try {
          const report = await runOnce();
          for (const problem of report.problems.slice(0, 5)) reportError(problem.orderId ? `Order ${problem.orderId}: ${problem.message}` : problem.message);
        } catch (error) { reportError(`The check failed: ${scrub(error)}`); }
        if (!stopped) timer = setTimeout(loop, every);
      };
      void loop();
      return () => { stopped = true; clearTimeout(timer); };
    },
  };
}
