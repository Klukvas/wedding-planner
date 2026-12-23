/** One-click unsubscribe links: an HMAC over the record they concern, no login needed. */
import {
  NOTIFICATION_CATEGORIES,
  type NotificationCategory,
} from '@wp/core/contracts/notifications';
import { hashToken, signRecordLink, verifyRecordLink } from '@wp/core/tokens';
import type { AppConfig } from '../config/env.js';

export type UnsubscribeTarget =
  | { kind: 'household'; householdId: string; addressHash: string }
  | { kind: 'user'; userId: string; category: NotificationCategory };

export type UnsubscribeRequest =
  | { kind: 'household'; householdId: string; email: string }
  | { kind: 'user'; userId: string; category: NotificationCategory };

/** Ties a household's link to the address it was mailed to, which may since have changed. */
export const addressHash = (email: string): string =>
  hashToken(email.trim().toLowerCase()).slice(0, 16);

export function unsubscribeToken(config: AppConfig, target: UnsubscribeRequest): string {
  const id =
    target.kind === 'household'
      ? `h_${target.householdId}_${addressHash(target.email)}`
      : `u_${target.category}_${target.userId}`;
  return signRecordLink(config.inviteKeyring, 'unsubscribe', id);
}

export function readUnsubscribeToken(config: AppConfig, token: string): UnsubscribeTarget | null {
  const id = verifyRecordLink(config.inviteKeyring, 'unsubscribe', token);
  if (!id) return null;
  const family = /^h_(.+)_([0-9a-f]{16})$/.exec(id);
  if (family) return { kind: 'household', householdId: family[1]!, addressHash: family[2]! };
  const match = /^u_([a-z]+)_(.+)$/.exec(id);
  const category = NOTIFICATION_CATEGORIES.find((c) => c === match?.[1]);
  return match && category ? { kind: 'user', userId: match[2]!, category } : null;
}

/**
 * The visible link leads to a page; the header leads to the API, which mail providers call with
 * a POST and no browser (RFC 8058).
 */
export function unsubscribeMail(config: AppConfig, target: UnsubscribeRequest) {
  const token = unsubscribeToken(config, target);
  return {
    pageUrl: `${config.webOrigin}/unsubscribe/${token}`,
    headers: {
      'List-Unsubscribe': `<${config.webOrigin}/api/v1/public/unsubscribe/${token}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  };
}
