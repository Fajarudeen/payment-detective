// A tiny Express shop with one stuck payment. Install Express first (npm install express), build, then:
//   STRIPE_KEY=rk_test_... node examples/express-app.mjs pi_your_test_payment
import express from 'express';
import { createDetective, formatReport, stripe } from 'payment-detective';

const orders = [{ id: 1, status: 'unpaid', total: '20.00', currency: 'USD', paymentIntent: process.argv[2] }];

const detective = createDetective({
  gateway: stripe({ apiKey: process.env.STRIPE_KEY }),
  getRecentOrders: () => orders.map((o) => ({ orderId: o.id, status: o.status, amount: o.total, currency: o.currency, paymentId: o.paymentIntent })),
  onAlert: (message) => console.log(message),
});

const app = express();
app.post('/webhooks/stripe', express.raw({ type: 'application/json' }), async (req, res) => {
  // In a real shop, check the signature here first: stripe.webhooks.constructEvent(...)
  const event = JSON.parse(req.body);
  try {
    await detective.trackWebhook({ paymentId: event.data.object.id, type: event.type }, () => {
      const order = orders.find((o) => o.paymentIntent === event.data.object.id);
      if (!order) throw new Error('Order not found');
      if (event.type === 'payment_intent.succeeded') order.status = 'paid';
    });
    res.sendStatus(200);
  } catch { res.sendStatus(500); }
});
const server = app.listen(process.env.PORT ?? 4000, '127.0.0.1', async () => {
  console.log(formatReport(await detective.runOnce()));
  if (process.env.ONCE) server.close();
});
