<img src="demo/public/icon.svg" width="72" alt="">

# Payment Detective

Finds payments that went wrong between your gateway and your orders, and explains why. Read-only. For Node.js shops that use MyFatoorah, Telr or Stripe.

**[How to install and use it](packages/payment-detective/README.md)** · **[Security and what it can access](SECURITY.md)** · **[Put the demo online](docs/DEPLOY.md)**

**[Try the live demo](https://payment-detective.kpfjr614.workers.dev/)**

## Run the demo on your computer

```bash
npm install
npm run demo
```

Open http://localhost:3000, break a payment, and watch it get caught. It uses the real tool with fake gateways, so you need no keys.

## How it works

```
your orders ──┐
gateway ──────┼─► fixed rules ─► problem, cause, action ─► alert
webhook log ──┘                          │
                                         └─► AI explains it (optional) ─► checked against the facts
```

The rules decide. The AI only explains, and works with a masked copy of the facts through three read-only tools. If its answer contains a number, link or source that is not in the facts, the answer is thrown away and the normal alert is sent.

## How accurate is it?

`npm run eval` runs 60 labelled incidents through the real code, with only the network replaced: 42 problems and 18 healthy cases that should stay quiet.

| | Result |
| --- | --- |
| Cases fully correct | 60 of 60 |
| Cause of the problem correct | 13 of 13 |
| False alarms | 0 |

I wrote both the rules and the cases, so this shows that the rules do what they should on known situations. It is not a measurement on real shops. `npm run eval:ai` measures the AI explanations with your own key.

## Folders

| | |
| --- | --- |
| `packages/payment-detective` | The tool that developers install. No dependencies |
| `packages/payment-detective/evals` | The labelled incidents |
| `demo` | The fake shop |
| `examples` | An Express app, and a script to test your gateway key |

## Work on it

```bash
npm test           # all tests, including the attack tests
npm run typecheck
npm run eval
```
