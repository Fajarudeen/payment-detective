import { cases } from './cases.js';
import { runCase } from './world.js';

let right = 0; let causeRight = 0; let causeTotal = 0; let missed = 0; let falseAlarms = 0; let healthy = 0; let broken = 0;
const failures: string[] = [];
for (const c of cases) {
  const report = await runCase(c);
  const got = Object.fromEntries(report.findings.map((f) => [f.orderId, f]));
  const want = Object.entries(c.expect);
  if (want.length === 0) healthy++; else broken++;
  let ok = report.problems.length === 0;
  for (const [id, label] of want) {
    const [kind, cause] = Array.isArray(label) ? label : [label, undefined];
    if (!got[id]) missed++;
    if (got[id]?.kind !== kind) ok = false;
    if (cause) { causeTotal++; if (got[id]?.cause === cause) causeRight++; else ok = false; }
  }
  const extra = report.findings.filter((f) => !(f.orderId in c.expect));
  if (extra.length) { falseAlarms++; ok = false; }
  if (ok) right++;
  else failures.push(`✗ ${c.story}\n    expected ${JSON.stringify(c.expect)}\n    got      ${JSON.stringify(report.findings.map((f) => [f.orderId, f.kind, f.cause]))} ${report.problems.map((p) => p.message).join(' ')}`);
}
console.log(failures.join('\n'));
console.log(`Cases fully correct: ${right} of ${cases.length} (${broken} with a problem, ${healthy} healthy)`);
console.log(`Cause correct:       ${causeRight} of ${causeTotal}`);
console.log(`Problems missed:     ${missed}`);
console.log(`False alarms:        ${falseAlarms}`);
if (right !== cases.length) process.exitCode = 1;
