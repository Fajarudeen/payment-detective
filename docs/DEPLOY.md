# Go live

The demo needs no database and no gateway keys.

## Cloudflare Workers (recommended, free, never sleeps)

1. In Cloudflare, open **Workers & Pages → Create** and import this GitHub repository.
2. Use these settings:
    - Build command: `npm run build:cloudflare -w demo`
    - Deploy command: `npx wrangler deploy -c demo/wrangler.jsonc`
3. Deploy. Every push to `main` deploys again.

To turn on the AI, add `ANTHROPIC_API_KEY` as a **secret** in the Worker's settings. The daily limit and saved answers are kept in a Durable Object, so they hold across restarts.

## Render

1. Push this folder to a GitHub repository.
2. In Render, choose **New → Blueprint** and pick the repository. It reads `render.yaml`.
3. Enter `REPO_URL` (your GitHub link). For `ANTHROPIC_API_KEY`, paste your key there, or a space to leave the AI off.
4. Deploy, open the site, then open **Logs**. If it says to change `TRUSTED_PROXIES`, change it and redeploy.

Free Render sites sleep when nobody visits, so the first visit after a break is slow. Use a paid plan before you share the link with recruiters, or open it yourself first.

## Coolify or any Docker host

Use the included `Dockerfile` and set the health check path to `/healthz`. Start with `TRUSTED_PROXIES=1`, then check the log as above.

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `TRUSTED_PROXIES` | 0 | Proxies between visitors and the app. If it is too low, all visitors share one request limit |
| `ANTHROPIC_API_KEY` | none | Turns on the AI button. Also set a spending limit with the provider |
| `AI_MODEL` | `claude-haiku-5-5` | |
| `DAILY_AI_LIMIT` | 100 | Most AI investigations a day. Each answer is saved until restart, so 24 cover everything |
| `REPO_URL` | none | Shows the GitHub link |
| `SITE_URL` | Render's address | Your public address, e.g. `https://example.com`. Needed for link previews |
| `PORT` | 3000 | Usually set by the host |

For an OpenAI-style service, set `OPENAI_API_KEY` and `AI_MODEL`, and `AI_BASE_URL` if it is not OpenAI. Add keys only in the hosting dashboard. Never commit them.

## Before the tool touches real payments

1. `npm run build`, then test one payment per gateway with `examples/check-key.mjs` and a **test** key. Compare status, amount and currency with the dashboard.
2. Run `npm run eval:ai` with your AI key and read the answers.
3. Run the tool on a test shop for a few days before using a live key.

## Publish the package

Turn on two-factor login for npm, then:

```bash
npm login
npm test
npm publish -w payment-detective --access public
```
