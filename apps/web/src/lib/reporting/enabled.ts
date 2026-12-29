/**
 * Whether the running server forwards browser errors. Images are built without a DSN, so the
 * server marks the page instead: a bare attribute, never the address.
 */
const MARK = 'data-report';

let enabled = false;

/** Attributes for the root `<html>`; the DSN itself stays on the server. */
export const reportMark = (dsn: string | undefined) => (dsn ? { [MARK]: '' } : {});

/**
 * Only "on" is remembered: global-error replaces the document element and the mark goes with
 * it, so instrumentation-client reads it first. "Off" is asked again each time, because a 404
 * or a failed server render first serves a bare error shell and adds the mark only on render.
 */
export function reportingEnabled(): boolean {
  if (!enabled && typeof document !== 'undefined') {
    enabled = document.documentElement.hasAttribute(MARK);
  }
  return enabled;
}

/**
 * Reports one error if this page reports at all; the reporter is downloaded only then. The
 * error waits in the closure while it downloads. A failed download is swallowed: left
 * unhandled, it would raise a rejection the page listener reports, which downloads again.
 */
export function report(error: unknown): void {
  if (!reportingEnabled()) return;
  import('./browser').then(({ reportError }) => reportError(error)).catch(() => undefined);
}
