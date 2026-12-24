# Payment Detective

Your customer paid, but the order still says unpaid. Payment Detective finds problems like this before the customer calls you, and tells you why it happened.

It compares your recent orders with **MyFatoorah**, **Telr** or **Stripe**, using fixed rules. If you want, an AI can also explain each problem in plain English.

```
Payment problem found

Order 1052 was paid, but your system still says unpaid
  Why: The gateway's message reached your server, but your code failed with a database error.
  Do this: Mark the order as paid and deliver it. Do not charge the customer again.
  Proof: Your system says order 1052 is unpaid, for AED 200.00.
  Proof: MyFatoorah says payment 6100200 is paid for AED 200.00.
  Proof: The webhook arrived but your code failed 3 times with a database error.
```

## What it can and can't access

| It uses | It never does |
| --- | --- |
| Your gateway key, which stays on your server | Connect to your database |
| The few order fields you choose to return | Refund, charge or change anything |
| Webhook results that you record | Send data to the author. There is no tracking |

It has no dependencies. No tool is completely safe, so start with a test key and read [SECURITY.md](https://github.com/Fajarudeen/payment-detective/blob/main/SECURITY.md).

## Set it up

You need Node.js 20 or newer.

```bash
npm install payment-detective
```

**1. Create the detective.** Write one function that returns your recent orders.

```ts
// payments/detective.ts
import { createDetective, fileStore, myfatoorah, slackAlert } from 'payment-detective';

export const detective = createDetective({
  gateway: myfatoorah({ apiKey: process.env.MYFATOORAH_KEY, country: 'TEST' }), // 'AE' when you go live

  getRecentOrders: async ({ since }) => {
    const rows = await db.query('SELECT id, status, total, currency, invoice_id FROM orders WHERE updated_at > ?', [since]);
    return rows.map((row) => ({
      orderId: row.id,
      status: row.status, // must be 'unpaid', 'paid', 'cancelled' or 'refunded'
      amount: row.total, // 200 or "200.00" for AED 200, not 20000
      currency: row.currency,
      paymentId: row.invoice_id, // the id your gateway gave you
    }));
  },

  onAlert: slackAlert(process.env.SLACK_WEBHOOK_URL), // or (message) => sendEmail(message)
  store: fileStore('.payment-detective'),
});
```

**2. Wrap your webhook code**, after your signature check. It passes your result and errors through unchanged.

```ts
app.post('/webhooks/payment', async (req, res) => {
  if (!signatureIsValid(req)) {
    await detective.recordWebhook({ paymentId: req.body?.Data?.InvoiceId, outcome: 'rejected' });
    return res.sendStatus(401);
  }
  await detective.trackWebhook({ paymentId: req.body.Data.InvoiceId, type: req.body.Event }, async () => {
    await markOrderPaid(req.body); // your existing code
  });
  res.sendStatus(200);
});
```

If your code catches its own errors, throw them again inside `trackWebhook`. Otherwise a failure looks like a success.

**3. Try one check.**

```ts
import { formatReport } from 'payment-detective';
console.log(formatReport(await detective.runOnce()));
```

**4. Keep it running.** Do this in one process only, or you will get each alert more than once.

```ts
detective.start({ everyMinutes: 10 });
```

On serverless hosting, or if you already have cron, call `await detective.runOnce()` from your scheduled job instead, and use your own `store` (below).

## Gateways

| | Settings | `paymentId` is |
| --- | --- | --- |
| MyFatoorah | `myfatoorah({ apiKey, country })`. Country: `TEST`, `AE`, `KW`, `SA`, `QA`, `BH`, `OM`, `JO`, `EG` | The InvoiceId. To use the PaymentId, add `idType: 'PaymentId'` |
| Telr | `telr({ storeId, authKey, test: true })` | The `order.ref` from Telr |
| Stripe | `stripe({ apiKey })` | A PaymentIntent (`pi_`) or Checkout Session (`cs_`) |

For Stripe, create a **restricted key** with read-only access to PaymentIntents, Charges and Checkout Sessions. Then even a stolen key can't move money. I found no read-only key option in the MyFatoorah and Telr documentation, so protect those keys as usual.

If you use more than one gateway, pass a list and add `gateway: 'stripe'` (or another name) to each order. If a customer can try more than once, pass every id: `paymentId: ['pi_1', 'pi_2']`.

## What it finds

| Problem | Example |
| --- | --- |
| Paid, but the order is unpaid | The webhook failed or never arrived |
| Marked paid, but no payment succeeded | The success page was trusted |
| Wrong amount or currency | AED 1 paid for an AED 200 order |
| Charged more than once | The customer retried |
| Paid after the order was cancelled | The payment link was still open |
| One payment used for two orders | A reused payment id |
| Unknown payment id on a paid order | A made-up id |
| Money approved but never collected | Missing capture |
| Test payment accepted on a live shop | Telr only |
| Refund done on one side only | Stripe only |

## AI explanations (optional)

```ts
ai: { provider: 'anthropic', apiKey: process.env.ANTHROPIC_API_KEY },
// or: { provider: 'openai', apiKey: process.env.OPENAI_API_KEY, model: 'your-model' }
// or a local model: { provider: 'openai', apiKey: 'none', model: 'your-model', baseUrl: 'http://localhost:11434/v1' }
```

The model must support tool calling. The AI looks up the facts with three read-only tools and writes a short explanation. The rules, not the AI, decide what the problem is and what to do.

- Order and payment ids are replaced with `ORDER_1` and `PAYMENT_1`. Names, emails, phone numbers and error messages are not sent. Amounts, statuses and the type of error are.
- An answer with a number, link or source that is not in the facts is refused, and you get the normal alert.
- `detective.previewAi(finding)` shows exactly what would be sent.

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `graceMinutes` | 5 | How long a payment may take to reach you before it counts as a problem |
| `lookbackHours` | 72 | How far back `since` goes |
| `maxOrders` | 1000 | Most orders per check |
| `concurrency` | 4 | Gateway lookups at the same time |
| `ai.maxPerRun` | 10 | Most AI explanations per check |
| `onError` | `console.error` | Where background trouble is reported |

`fileStore` works when your web app and worker share one machine. For several machines, write a `Store` with four functions: `addWebhook`, `listWebhooks`, `loadState` and `saveState`.

## Limits you should know

- It only checks orders that `getRecentOrders` returns with a `paymentId`. Save the id when you create the payment, not after the customer returns.
- MyFatoorah amounts are compared only when the order uses your account's own currency.
- Refund problems are found on Stripe only. After you refund a duplicate on MyFatoorah or Telr, it stays in the report until the order is too old, but you are alerted only once.
- MyFatoorah and Telr don't give a payment time this tool can rely on. A problem there is reported on the first check after the grace period.
- Names in your webhook error messages can't be detected, so they may appear in your own alerts. They are never sent to the AI.

MIT licence. Not connected with MyFatoorah, Telr or Stripe.
