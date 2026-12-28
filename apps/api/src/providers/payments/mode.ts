/** Which money a provider moves: test cards or real ones. */
export type PaymentMode = 'test' | 'live';

export const LIVE_CREEM_HOST = 'api.creem.io';

/** The live API has its own host; any other address, local stubs included, is a test one. */
export function modeOfBase(apiBase: string): PaymentMode {
  return URL.parse(apiBase)?.hostname === LIVE_CREEM_HOST ? 'live' : 'test';
}

/** The `mode` values each side may report; Creem's samples also show `sandbox` and `local`. */
const ACCEPTED: Record<PaymentMode, ReadonlySet<unknown>> = {
  test: new Set(['test', 'sandbox', 'local']),
  live: new Set(['prod', 'production', 'live']),
};

export type ModeVerdict = 'ok' | 'missing' | 'mismatch';

/**
 * Compares the `mode` an event object reports with the configured one. Only the object itself
 * is read: the key and the base URL already bind every nested object to the same account.
 */
export function modeVerdict(configured: PaymentMode, object: Record<string, unknown>): ModeVerdict {
  const reported = object.mode;
  if (reported === undefined || reported === null) return 'missing';
  return ACCEPTED[configured].has(reported) ? 'ok' : 'mismatch';
}
