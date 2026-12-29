/**
 * Whether the running server forwards browser errors. Images are built without a DSN, so the
 * server marks the page instead: a bare attribute, never the address.
 */
const MARK = 'data-report';

let enabled: boolean | undefined;

/** Attributes for the root `<html>`; the DSN itself stays on the server. */
export const reportMark = (dsn: string | undefined) => (dsn ? { [MARK]: '' } : {});

/**
 * Read once and remembered: global-error replaces the document element, and the mark goes with
 * it. instrumentation-client reads it first, before anything can render.
 */
export function reportingEnabled(): boolean {
  if (enabled === undefined) {
    if (typeof document === 'undefined') return false;
    enabled = document.documentElement.hasAttribute(MARK);
  }
  return enabled;
}
