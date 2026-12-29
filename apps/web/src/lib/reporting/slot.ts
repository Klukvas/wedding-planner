import { apiInternalUrl, INTERNAL_AUTH_HEADER, webOrigin } from '@wp/config/runtime';
import { internalSecret } from '../security/forwarding';

type Env = Record<string, string | undefined>;

// A hanging Redis behind the API must drop the report, not hold the browser's request.
const TIMEOUT_MS = 1_500;

/** `granted`, or why not: the cap is used up, or the API could not say (down, slow, odd answer). */
export type SlotAnswer = 'granted' | 'cap' | 'unavailable';

/**
 * Asks the API for one of the day's browser report slots. Granted only on exactly 204: a used-up
 * cap (429), an API or Redis outage, a timeout or anything unexpected drops the report. Never
 * throws.
 */
export async function reportSlot(env: Env = process.env): Promise<SlotAnswer> {
  try {
    // Fresh headers: the proxy put the secret and the client address on the incoming request,
    // and the API refuses any call that carries an address.
    const response = await fetch(`${apiInternalUrl(env)}/internal/browser-reports`, {
      method: 'POST',
      headers: { [INTERNAL_AUTH_HEADER]: internalSecret(env), origin: webOrigin(env) },
      redirect: 'manual',
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    await response.body?.cancel();
    if (response.status === 204) return 'granted';
    return response.status === 429 ? 'cap' : 'unavailable';
  } catch {
    return 'unavailable';
  }
}
