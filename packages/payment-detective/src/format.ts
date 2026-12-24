import type { Finding, Report } from './types.js';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function formatFinding(finding: Finding): string {
  const lines = [finding.title, `  Why: ${finding.explanation?.summary ?? finding.causeText}`, `  Do this: ${finding.action}`];
  if (finding.explanation) for (const check of finding.explanation.whatToCheck) lines.push(`  Check: ${check}`);
  for (const item of finding.evidence) lines.push(`  Proof: ${item.text}`);
  return lines.join('\n');
}

/** A report as plain text, for logs or email. */
export function formatReport(report: Report): string {
  const parts = [report.ordersChecked === 0 && report.problems.length > 0 ? 'No orders could be checked.' : `Checked ${plural(report.ordersChecked, 'order')}. ${report.findings.length === 0 ? 'No problems found.' : `${plural(report.findings.length, 'problem')} found.`}`];
  if (report.waiting > 0) parts.push(`${plural(report.waiting, 'payment')} may still be in progress and will be checked again.`);
  if (report.ordersWithoutPayment > 0) parts.push(`${plural(report.ordersWithoutPayment, 'order')} had no paymentId, so could not be checked.`);
  for (const finding of report.findings) parts.push(formatFinding(finding));
  if (report.problems.length > 0) {
    parts.push(`This check was not complete:\n${report.problems.slice(0, 10).map((p) => `  ${p.orderId ? `Order ${p.orderId}: ` : ''}${p.message}`).join('\n')}${
      report.problems.length > 10 ? `\n  and ${report.problems.length - 10} more` : ''}`);
  }
  return parts.join('\n\n');
}

/** The message sent to you when something new is found. */
export function formatAlert(findings: Finding[]): string {
  const shown = findings.slice(0, 20);
  const head = findings.length === 1 ? 'Payment problem found' : `${findings.length} payment problems found`;
  return [head, ...shown.map(formatFinding), ...(findings.length > shown.length ? [`and ${findings.length - shown.length} more`] : [])].join('\n\n');
}
