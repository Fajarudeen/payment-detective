# Security

## Report a problem

Please use **Security → Report a vulnerability** on GitHub, not a public issue.

## What it can access

- **Gateway key:** in memory on your server. It is sent only to the gateway's official address, and never written to disk, logs or alerts.
- **Requests to gateways:** one read-only lookup per payment. Stripe uses GET. MyFatoorah and Telr use POST for their status lookups (`GetPaymentStatus`, and `check`). A test fails if any other request is sent.
- **Your database:** no access. You give it a function that returns a few fields.
- **On disk:** only with `fileStore`. Webhook results with masked errors, and alert history, in a folder that only your user can read. Don't put it inside a public web folder.
- **AI:** only if you turn it on. See the README for exactly what is sent.

## What was considered

| Attack or accident | What protects you |
| --- | --- |
| A stolen Stripe key | Use a restricted read-only key |
| A payment id made to reach another gateway address | Strict id formats, checked before any request |
| A redirect that carries the key to another site | Redirects are refused |
| A webhook flood that hides a real failure | Rejected events are limited and never replace genuine ones |
| Text in an order or error that instructs the AI | Outside text and real ids are never sent to it |
| An AI answer that is wrong or harmful | It can't change the problem or action. Made-up numbers, sources, links and advice to charge again are refused |
| Fake log lines, colours or Slack tags in an order id | Control characters are refused, and Slack text is escaped |
| Secrets or personal details in errors | Emails, phone and card numbers, IBANs, IPs and common key formats are masked |
| Advice to deliver an order that was not properly paid | A wrong amount or a test payment never gets "mark as paid" |
| Test key used with live orders | Mass "not found" results are reported as a setup mistake |
| The tool breaking your payment code | `trackWebhook` never throws its own errors and never waits for storage |

## What it does not protect against

- Someone who already controls your server. They can read your keys.
- Webhook code that skips the signature check. Put `trackWebhook` after your check.
- Personal names inside error messages. They can't be detected reliably, so they may appear in your own alerts.
- An AI explanation that is unclear but contains no invented facts.
