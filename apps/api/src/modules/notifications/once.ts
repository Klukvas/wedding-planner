/** Scheduled mail under a lease, giving up on an address that keeps failing. */
import type { Db } from '@wp/db';
import type { NotificationLease, NotificationRef } from '../../infra/notification-lease.js';

export const SEND_ATTEMPTS = 5;

export type OnceResult = 'sent' | 'skipped' | 'exhausted';

/** `send` throws when the provider refuses; a later scan tries again. */
export async function sendOnce(
  db: Db,
  lease: NotificationLease,
  ref: NotificationRef,
  send: (idempotencyKey: string) => Promise<string | void>,
): Promise<OnceResult> {
  const log = await db.notificationLog.findUnique({ where: { key: ref.key } });
  if (log?.status === 'sent') return 'skipped';
  if (log && log.attempts >= SEND_ATTEMPTS) return 'exhausted';
  return (await lease.runOnce(ref, send)) ? 'sent' : 'skipped';
}
