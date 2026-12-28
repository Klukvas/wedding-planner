/**
 * What a failed request means for the edit that was in it. Sending and polling both ask here, so
 * that one kind of failure is never kept by one of them and thrown away by the other.
 */
import { ApiError } from '../api/error';

/** Why the plan is not reaching the server; `ok` when it is. */
type RetryLink = 'offline' | 'server' | 'busy' | 'signed_out' | 'wrong_account';
export type Link = 'ok' | RetryLink | 'no_access';

export type Failure =
  /**
   * Keep the edit and send it again. `maybeApplied`: the server may have done it already, so a
   * repeat must recognise its own work.
   */
  | {
      kind: 'retry';
      link: RetryLink;
      maybeApplied: boolean;
      afterMs?: number;
    }
  /** Somebody else was first. */
  | { kind: 'stale' }
  | { kind: 'no_access'; readOnly: boolean }
  /** Asking again gets the same answer. */
  | { kind: 'refused' };

/** A request without an answer by then is given up and sent again. */
export const REQUEST_TIMEOUT_MS = 20_000;

export const deadline = (): AbortSignal => AbortSignal.timeout(REQUEST_TIMEOUT_MS);

const retry = (link: RetryLink, maybeApplied: boolean, afterMs?: number): Failure => ({
  kind: 'retry',
  link,
  maybeApplied,
  ...(afterMs ? { afterMs } : null),
});

export function classify(error: unknown): Failure {
  if (!(error instanceof ApiError)) {
    const name = error instanceof DOMException ? error.name : '';
    return name === 'TimeoutError' || name === 'AbortError'
      ? retry('server', true)
      : { kind: 'refused' };
  }
  const { code, status } = error;
  if (code === 'network') return retry('offline', true);
  if (status === 429) {
    const seconds = (error.details as { retryAfter?: number } | undefined)?.retryAfter;
    return retry('busy', false, seconds ? seconds * 1000 : undefined);
  }
  // A success nobody could read is a lost reply.
  if (status >= 500 || status === 408 || status < 400) return retry('server', true);
  if (code === 'stale_version' || code === 'seat_taken' || status === 412) return { kind: 'stale' };
  if (code === 'unauthenticated') {
    const details = error.details as { reason?: unknown } | null;
    return retry(details?.reason === 'wrong_account' ? 'wrong_account' : 'signed_out', false);
  }
  if (code === 'csrf_failed') return retry('signed_out', false);
  // Without the API's own error body it was something in between that answered.
  if (code === 'internal_error' && [401, 403, 404].includes(status)) return retry('server', false);
  if (code === 'forbidden' || code === 'email_not_verified' || code === 'not_found') {
    return { kind: 'no_access', readOnly: false };
  }
  if (code === 'read_only') return { kind: 'no_access', readOnly: true };
  return { kind: 'refused' };
}
