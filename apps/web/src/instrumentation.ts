import type { Instrumentation } from 'next';

/** Runs once when the server starts, not during the build. */
export async function register(): Promise<void> {
  // A positive check, so the Edge build drops the Node-only code.
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { enforceStartup } = await import('./lib/security/startup');
    enforceStartup();
  }
}

/** Server rendering and route handler failures. The route pattern, never the address. */
export const onRequestError: Instrumentation.onRequestError = async (error, _request, context) => {
  if (!process.env.SENTRY_DSN) return;
  const [{ errorReport }, { sendReport }] = await Promise.all([
    import('./lib/reporting/event'),
    import('./lib/reporting/send'),
  ]);
  await sendReport(errorReport(error, context.routePath), 'web-server');
};
