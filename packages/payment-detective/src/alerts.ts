import { ConfigError } from './errors.js';
import type { FetchLike } from './http.js';
import type { Finding } from './types.js';

export type AlertFunction = (message: string, findings: Finding[]) => unknown;

/** Sends alerts to a Slack channel. Create the address under Slack → Apps → Incoming Webhooks. */
export function slackAlert(webhookUrl: string | undefined, options: { fetch?: FetchLike } = {}): AlertFunction {
  let url: URL;
  try { url = new URL(webhookUrl ?? ''); } catch { throw new ConfigError('The Slack webhook address is missing or not valid.'); }
  if (url.protocol !== 'https:' || url.hostname !== 'hooks.slack.com') throw new ConfigError('The Slack address must start with https://hooks.slack.com/.');
  const fetcher: FetchLike = options.fetch ?? ((target, init) => fetch(target, init));
  return async (message) => {
    // Escaped so that text from an order can't tag a whole channel or hide a link.
    const text = message.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').slice(0, 30_000);
    let status: number;
    try {
      status = (await fetcher(url.href, {
        method: 'POST', headers: { 'content-type': 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(10_000),
        body: JSON.stringify({ text, mrkdwn: false, unfurl_links: false, unfurl_media: false }),
      })).status;
    } catch { throw new Error('Could not reach Slack.'); }
    if (status !== 200) throw new Error(`Slack answered HTTP ${status}.`);
  };
}
