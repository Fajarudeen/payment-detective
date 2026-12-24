// Measures the AI part with a real model. Costs a little money. Needs ANTHROPIC_API_KEY, or OPENAI_API_KEY and AI_MODEL.
import type { AiOptions } from '../src/index.js';
import { cases } from './cases.js';
import { runCase } from './world.js';

const ai: AiOptions | undefined = process.env['ANTHROPIC_API_KEY']
  ? { provider: 'anthropic', apiKey: process.env['ANTHROPIC_API_KEY'], ...(process.env['AI_MODEL'] ? { model: process.env['AI_MODEL'] } : {}) }
  : process.env['OPENAI_API_KEY'] && process.env['AI_MODEL']
    ? { provider: 'openai', apiKey: process.env['OPENAI_API_KEY'], model: process.env['AI_MODEL'], ...(process.env['AI_BASE_URL'] ? { baseUrl: process.env['AI_BASE_URL'] } : {}) }
    : undefined;
if (!ai) {
  console.error('Set ANTHROPIC_API_KEY, or OPENAI_API_KEY and AI_MODEL, then run this again.');
  process.exit(1);
}
let total = 0; let accepted = 0;
for (const c of cases.filter((x) => Object.keys(x.expect).length > 0)) {
  const report = await runCase(c, ai);
  for (const f of report.findings) {
    total++;
    if (f.explanation) accepted++;
    console.log(`\n${f.explanation ? '✓' : '✗'} ${c.story}\n  ${f.explanation?.summary ?? report.problems.map((p) => p.message).join(' ')}`);
    for (const check of f.explanation?.whatToCheck ?? []) console.log(`  - ${check}`);
  }
}
console.log(`\nExplanations that passed every fact check: ${accepted} of ${total}`);
console.log('Now read them. The checks catch made-up numbers and sources, not a badly worded sentence.');
