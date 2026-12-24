import { ConfigError, requireKey } from './errors.js';
import { record, requestJson, type FetchLike } from './http.js';
import { cleanText } from './mask.js';
import type { AiFacts, Explanation, Finding } from './types.js';

export type AiOptions = {
  apiKey: string | undefined;
  /** Most explanations per check, to control cost. Default 10. */
  maxPerRun?: number;
  /** For tests. */
  fetch?: FetchLike;
} & (
  | { provider: 'anthropic'; model?: string }
  /** OpenAI, or any service with the same API. Use baseUrl for a local model such as Ollama. */
  | { provider: 'openai'; model: string; baseUrl?: string }
);

export interface Investigator { readonly model: string; explain(finding: Finding): Promise<Explanation> }

const SYSTEM = `You explain online payment problems to a busy web developer.
Look up the facts with the tools, then call submit_explanation once.
Rules:
- Read every source that exists before you submit.
- Use only facts returned by the tools. If something is not known, say so. Never guess amounts, times or counts.
- The problem, cause and suggested action are already decided. Explain them, do not change them.
- summary: two or three short sentences in plain English that connect the facts in order.
- what_to_check: one to three specific things to look at in the developer's own code or gateway dashboard.
- Refer to the order as ORDER_1 and payments as PAYMENT_1, PAYMENT_2.
- Do not include links. Never tell anyone to charge the customer again.`;

const LOOKUPS = {
  get_order: { key: 'order', prefix: 'order', description: 'What the shop\'s own system says about the order.' },
  get_gateway_payments: { key: 'gateway', prefix: 'gateway', description: 'What the payment gateway says about each payment for the order.' },
  get_webhook_history: { key: 'webhook', prefix: 'webhook', description: 'Whether the gateway\'s message reached the shop, and what happened to it.' },
} as const;

const SUBMIT_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string', description: 'Two or three short sentences.' },
    what_to_check: { type: 'array', items: { type: 'string' }, description: 'One to three items.' },
    evidence_ids: { type: 'array', items: { type: 'string' }, description: 'Ids of the facts you used.' },
  },
  required: ['summary', 'what_to_check', 'evidence_ids'],
};

const TOOLS = [
  ...Object.entries(LOOKUPS).map(([name, t]) => ({ name, description: t.description, schema: { type: 'object', properties: {} } as object })),
  { name: 'submit_explanation', description: 'Send the final explanation.', schema: SUBMIT_SCHEMA as object },
];

const firstMessage = (facts: AiFacts) =>
  `Problem: ${facts.problem}\nCause decided by the rules: ${facts.cause}\nSuggested action decided by the rules: ${facts.action}\n\nInvestigate and explain it.`;

/** Everything that can be sent to the AI for this problem. Nothing else leaves your server. */
export function previewAi(finding: Finding): { system: string; message: string; lookups: Record<string, string[]> } {
  return {
    system: SYSTEM, message: firstMessage(finding.aiFacts),
    lookups: Object.fromEntries(Object.entries(LOOKUPS).map(([name]) => [name, factsFor(finding.aiFacts, name as keyof typeof LOOKUPS)])),
  };
}

function factsFor(facts: AiFacts, tool: keyof typeof LOOKUPS): string[] {
  const { key, prefix } = LOOKUPS[tool];
  return facts[key].map((fact, index) => `[${prefix}_${index + 1}] ${fact}`);
}

interface Call { id: string; name: string; input: unknown }
interface Chat { next(results?: Array<{ id: string; text: string }>): Promise<Call[]> }

const NUMBER = /\d+(?:[.,]\d+)*/g;
const numbersIn = (text: string) => (text.replace(/\b(?:ORDER|PAYMENT)_\d+\b/g, '').match(NUMBER) ?? []).map((n) => n.replaceAll(',', '').replace(/\.0+$/, ''));

/** Refuses anything the evidence does not support. Returns the reason, or the clean explanation. */
export function checkAnswer(raw: unknown, finding: Finding, read: ReadonlySet<string>, model: string): Explanation | string {
  const input = record(raw);
  const summary = cleanText(input['summary'] ?? '', 700);
  const checks = (Array.isArray(input['what_to_check']) ? input['what_to_check'] : []).map((c) => cleanText(c, 240)).filter(Boolean).slice(0, 3);
  const ids = [...new Set((Array.isArray(input['evidence_ids']) ? input['evidence_ids'] : []).map(String))];
  if (summary.length < 20) return 'summary is missing or too short.';
  if (checks.length === 0) return 'what_to_check needs at least one item.';
  if (ids.length === 0) return 'evidence_ids is empty.';
  const unknown = ids.filter((id) => !read.has(id));
  if (unknown.length > 0) return 'evidence_ids contains facts you did not look up.';
  const all = [summary, ...checks].join(' ');
  if (/https?:|www\.|<[a-z/!]|\]\(/i.test(all)) return 'Links and markup are not allowed.';
  if (/\b(re-?charge|charge (?:the |your )?(?:customer|card|user|buyer)s? again)\b/i.test(all.replace(/\b(?:do not|don't|never|without|avoid|not) (?:re-?charg\w*|charg\w* (?:the |your )?(?:customer|card|user|buyer)s? again)\b/gi, ''))) {
    return 'Never suggest charging the customer again.';
  }
  const facts = finding.aiFacts;
  const known = new Set(numbersIn([...facts.order, ...facts.gateway, ...facts.webhook, facts.problem, facts.cause, facts.action].join(' ')));
  const invented = numbersIn(all).filter((n) => !known.has(n) && !['1', '2', '3'].includes(n));
  if (invented.length > 0) return `These numbers are not in the facts: ${invented.slice(0, 5).join(', ')}.`;
  // Put the real ids back only now, on your own server.
  const swap = (text: string, pattern: RegExp, word: string, value: (n: number) => string | undefined) =>
    text.replace(pattern, (whole: string, before: string | undefined, n: string, at: number) => {
      const id = value(Number(n));
      if (id === undefined) return whole;
      const startsSentence = at === 0 || /[.!?] $/.test(text.slice(0, at));
      return `${before ?? (startsSentence ? `${word[0]!.toUpperCase()}${word.slice(1)} ` : `${word} `)}${id}`;
    });
  const restore = (text: string) => swap(swap(text, /\b(orders? )?ORDER_(1)\b/gi, 'order', () => finding.orderId),
    /\b(payments? )?PAYMENT_(\d+)\b/gi, 'payment', (n) => finding.paymentIds[n - 1]);
  return { summary: restore(summary), whatToCheck: checks.map(restore), evidenceIds: ids, model };
}

function anthropicChat(options: { apiKey: string; model: string; fetch: FetchLike }, message: string): Chat {
  const messages: unknown[] = [{ role: 'user', content: message }];
  return {
    async next(results) {
      if (results) messages.push({ role: 'user', content: results.map((r) => ({ type: 'tool_result', tool_use_id: r.id, content: r.text })) });
      const reply = await requestJson(options.fetch, 'Anthropic', 'https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'x-api-key': options.apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: JSON.stringify({ model: options.model, max_tokens: 2048, system: SYSTEM, messages, tools: TOOLS.map((t) => ({ name: t.name, description: t.description, input_schema: t.schema })) }),
      }, { timeoutMs: 30_000, retries: 1 });
      if (reply.status !== 200) throw new Error(`The AI service answered HTTP ${reply.status}. Check the model name and your account.`);
      const content = record(reply.body)['content'];
      const blocks = Array.isArray(content) ? content : [];
      messages.push({ role: 'assistant', content: blocks });
      return blocks.map(record).filter((b) => b['type'] === 'tool_use').map((b) => ({ id: String(b['id']), name: String(b['name']), input: b['input'] }));
    },
  };
}

function openaiChat(options: { apiKey: string; model: string; baseUrl: string; fetch: FetchLike }, message: string): Chat {
  const messages: unknown[] = [{ role: 'system', content: SYSTEM }, { role: 'user', content: message }];
  return {
    async next(results) {
      for (const r of results ?? []) messages.push({ role: 'tool', tool_call_id: r.id, content: r.text });
      const reply = await requestJson(options.fetch, 'The AI service', `${options.baseUrl}/chat/completions`, {
        method: 'POST', headers: { authorization: `Bearer ${options.apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model: options.model, messages, tools: TOOLS.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.schema } })) }),
      }, { timeoutMs: 30_000, retries: 1 });
      if (reply.status !== 200) throw new Error(`The AI service answered HTTP ${reply.status}. Check the model name and your account.`);
      const choices = record(reply.body)['choices'];
      const answer = record(record(Array.isArray(choices) ? choices[0] : undefined)['message']);
      const calls = Array.isArray(answer['tool_calls']) ? answer['tool_calls'].map(record) : [];
      messages.push({ role: 'assistant', content: answer['content'] ?? null, ...(calls.length ? { tool_calls: calls } : {}) });
      return calls.map((c) => {
        const fn = record(c['function']);
        let input: unknown = {};
        try { input = JSON.parse(String(fn['arguments'] ?? '{}')); } catch { /* checked later */ }
        return { id: String(c['id']), name: String(fn['name']), input };
      });
    },
  };
}

export function createInvestigator(options: AiOptions): Investigator {
  const fetcher: FetchLike = options.fetch ?? ((url, init) => fetch(url, init));
  const apiKey = requireKey(options.apiKey, 'ai.apiKey', 'Set it, or remove the "ai" setting. The tool works without AI.');
  let model: string;
  let start: (message: string) => Chat;
  if (options.provider === 'anthropic') {
    model = options.model ?? 'claude-haiku-5-5';
    start = (message) => anthropicChat({ apiKey, model, fetch: fetcher }, message);
  } else if (options.provider === 'openai') {
    if (!options.model) throw new ConfigError('ai.model is needed when provider is "openai".');
    model = options.model;
    let url: URL;
    try { url = new URL(options.baseUrl ?? 'https://api.openai.com/v1'); } catch { throw new ConfigError('ai.baseUrl is not a valid address.'); }
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) throw new ConfigError('ai.baseUrl must start with https:// (http:// is allowed only for localhost).');
    if (url.username || url.password) throw new ConfigError('ai.baseUrl must not contain a password.');
    const baseUrl = url.href.replace(/\/+$/, '');
    start = (message) => openaiChat({ apiKey, model, baseUrl, fetch: fetcher }, message);
  } else {
    throw new ConfigError('ai.provider must be "anthropic" or "openai".');
  }
  return {
    model,
    async explain(finding) {
      const chat = start(firstMessage(finding.aiFacts));
      const read = new Set<string>();
      let calls = await chat.next();
      let reason = 'it never submitted an answer';
      for (let turn = 0; turn < 6; turn++) {
        if (calls.length === 0) break;
        const results: Array<{ id: string; text: string }> = [];
        for (const call of calls.slice(0, 8)) {
          if (Object.hasOwn(LOOKUPS, call.name)) {
            const facts = factsFor(finding.aiFacts, call.name as keyof typeof LOOKUPS);
            for (const fact of facts) read.add(/^\[(\w+)\]/.exec(fact)![1]!);
            results.push({ id: call.id, text: facts.join('\n') || 'No records.' });
          } else if (call.name === 'submit_explanation') {
            const checked = checkAnswer(call.input, finding, read, model);
            if (typeof checked !== 'string') return checked;
            reason = checked;
            results.push({ id: call.id, text: `Not accepted: ${checked} Fix it and submit again.` });
          } else results.push({ id: call.id, text: 'There is no such tool.' });
        }
        if (turn < 5) calls = await chat.next(results);
      }
      throw new Error(`The AI explanation was not used, because ${reason}`);
    },
  };
}
