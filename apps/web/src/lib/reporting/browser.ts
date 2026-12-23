/**
 * Browser errors go to this origin, which forwards them: the content policy allows no other
 * one, and the reporting service never sees the visitor's address.
 */
import { errorReport, scrubPath, scrubText } from './event';

const PER_PAGE = 5;
const seen = new Set<string>();

export function reportError(error: unknown): void {
  if (typeof window === 'undefined') return;
  const report = errorReport(error, scrubPath(window.location.pathname));
  const key = `${report.name}:${report.message}`;
  if (seen.size >= PER_PAGE || seen.has(key)) return;
  seen.add(key);
  const body = JSON.stringify({
    ...report,
    message: scrubText(report.message),
    stack: report.stack?.slice(0, 4000),
  });
  void fetch('/monitoring', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
    keepalive: true,
  }).catch(() => undefined);
}

export function listen(): void {
  window.addEventListener('error', (event) => {
    if (event.error) reportError(event.error);
  });
  window.addEventListener('unhandledrejection', (event) => reportError(event.reason));
}
