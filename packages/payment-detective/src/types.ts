/** What your own system says about an order. */
export type OrderStatus = 'unpaid' | 'paid' | 'cancelled' | 'refunded';

/** One order, as returned by your `getRecentOrders` function. Return only these fields. */
export interface Order {
  orderId: string | number;
  status: OrderStatus;
  /** Amount in normal units, e.g. 200 or "200.00" for AED 200 (not fils or cents). */
  amount: number | string;
  /** Three-letter code, e.g. "AED". */
  currency: string;
  /** The gateway's id for this payment. Pass a list if the customer tried more than once. */
  paymentId?: string | number | null | undefined | ReadonlyArray<string | number>;
  /** Only needed when you use more than one gateway: "stripe", "myfatoorah" or "telr". */
  gateway?: string | undefined;
}

export type PaymentStatus = 'paid' | 'pending' | 'authorized' | 'failed' | 'refunded' | 'not_found';

/** A gateway's answer, reduced to the few facts the rules need. */
export interface GatewayPayment {
  paymentId: string;
  status: PaymentStatus;
  /** In the smallest unit (fils, cents). Undefined when the gateway did not give a comparable amount. */
  amountMinor?: number | undefined;
  currency?: string | undefined;
  refundedMinor?: number | undefined;
  /** Only set when the gateway gives an exact time with a time zone. */
  paidAt?: Date | undefined;
  /** How many separate charges succeeded under this id. */
  successCount?: number | undefined;
  /** True when this was a test payment, not real money. */
  test?: boolean | undefined;
}

export interface Gateway {
  readonly name: string;
  /** True when lookups show refunds. Refund rules are skipped otherwise. */
  readonly reportsRefunds: boolean;
  /** True when this gateway is set up for real money. */
  readonly live: boolean;
  /** Read-only lookup of one payment. */
  lookup(paymentId: string): Promise<GatewayPayment>;
}

export type WebhookOutcome = 'started' | 'processed' | 'failed' | 'rejected';

export interface WebhookInput {
  paymentId?: string | number | undefined;
  orderId?: string | number | undefined;
  /** The event name, e.g. "payment_intent.succeeded". */
  type?: string | undefined;
  outcome: WebhookOutcome;
  /** What went wrong. Personal details and secrets are masked before it is stored. */
  error?: unknown;
}

export type ErrorKind =
  | 'timeout' | 'database' | 'network' | 'signature' | 'validation' | 'code_error' | 'http_error' | 'unknown';

export interface WebhookEvent {
  at: number;
  paymentId?: string | undefined;
  orderId?: string | undefined;
  type?: string | undefined;
  outcome: WebhookOutcome;
  errorKind?: ErrorKind | undefined;
  errorText?: string | undefined;
}

export type FindingKind =
  | 'paid_not_marked'
  | 'marked_paid_not_paid'
  | 'amount_mismatch'
  | 'duplicate_charge'
  | 'paid_but_cancelled'
  | 'refunded_not_updated'
  | 'refund_not_sent'
  | 'authorized_not_captured'
  | 'payment_not_found'
  | 'payment_reused'
  | 'test_payment_accepted';

export type Severity = 'critical' | 'high' | 'medium';

export type Cause =
  | 'webhook_never_arrived'
  | 'webhook_failed'
  | 'webhook_unfinished'
  | 'webhook_rejected'
  | 'webhook_ok_order_not_updated'
  | 'no_webhook_records'
  | 'not_applicable';

export interface Evidence {
  id: string;
  source: 'order' | 'gateway' | 'webhook';
  text: string;
}

export interface Explanation {
  /** Written by the AI, then checked against the evidence. */
  summary: string;
  whatToCheck: string[];
  evidenceIds: string[];
  model: string;
}

export interface Finding {
  id: string;
  kind: FindingKind;
  severity: Severity;
  orderId: string;
  paymentIds: string[];
  gateway: string;
  title: string;
  cause: Cause;
  causeText: string;
  /** Suggested fix. Always comes from fixed rules, never from the AI. */
  action: string;
  evidence: Evidence[];
  firstSeenAt: Date;
  explanation?: Explanation | undefined;
  /** Only the facts the AI may see. No free text, no real ids. */
  readonly aiFacts: AiFacts;
}

export interface AiFacts {
  order: string[];
  gateway: string[];
  webhook: string[];
  problem: string;
  cause: string;
  action: string;
}

export interface Problem {
  /** Where it happened. */
  where: 'orders' | 'gateway' | 'ai' | 'alert' | 'store';
  message: string;
  orderId?: string | undefined;
}

export interface Report {
  checkedAt: Date;
  /** Orders fully compared with the gateway. */
  ordersChecked: number;
  /** Orders with no paymentId, so there was nothing to look up. */
  ordersWithoutPayment: number;
  /** Everything wrong right now. */
  findings: Finding[];
  /** The part of `findings` you have not been alerted about yet. */
  newFindings: Finding[];
  /** Order problems from earlier alerts that are now fixed. */
  resolved: string[];
  /** Possible problems still inside the grace period. */
  waiting: number;
  /** Things that stopped the check from being complete. */
  problems: Problem[];
}
