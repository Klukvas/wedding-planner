import { parseDsn, sentryEvent, type Report } from './event';

/** A no-op until a DSN is configured; a report that cannot be delivered is dropped. */
export async function sendReport(
  report: Report,
  source: 'browser' | 'web-server',
  dsn = process.env.SENTRY_DSN,
): Promise<void> {
  const target = dsn ? parseDsn(dsn) : null;
  if (!target) return;
  const id = crypto.randomUUID().replaceAll('-', '');
  const time = new Date().toISOString();
  const event = sentryEvent(report, {
    id,
    time,
    environment: process.env.NODE_ENV ?? 'production',
    source,
  });
  const body = [{ event_id: id, sent_at: time }, { type: 'event' }, event]
    .map((line) => JSON.stringify(line))
    .join('\n');
  try {
    await fetch(target.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-sentry-envelope',
        'x-sentry-auth': `Sentry sentry_version=7, sentry_key=${target.key}, sentry_client=web/1.0`,
      },
      body,
      signal: AbortSignal.timeout(3000),
    });
  } catch {
    // Reporting must never become a second failure.
  }
}
