import type { Instrumentation } from 'next';

/** Runs once when the server starts, not during the build. */
export async function register(): Promise<void> {
  // A positive check, so the Edge build drops the Node-only code.
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { enforceStartup } = await import('./lib/security/startup');
    enforceStartup();
  }
}

/**
 * Server rendering and route handler failures. The route pattern, never the address. While the
 * API, Redis or the database is down every render fails, so the cap asks none of them.
 */
export const onRequestError: Instrumentation.onRequestError = async (error, _request, context) => {
  if (!process.env.SENTRY_DSN) return;
  try {
    const [{ errorReport, serverReportKind }, { sendReport }, { allowServerReport }] =
      await Promise.all([
        import('./lib/reporting/event'),
        import('./lib/reporting/send'),
        import('./lib/reporting/gate'),
      ]);
    if (!(await allowServerReport(serverReportKind(error, context.routePath)))) return;
    await sendReport(errorReport(error, context.routePath), 'web-server');
  } catch {
    // Reporting must never become a second failure.
  }
};
