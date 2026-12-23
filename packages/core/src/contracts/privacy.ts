/** Request and response contracts of the privacy area. */
import { z } from 'zod';
import { idSchema } from './common.js';

/** Deleting asks for the password again: an open session alone must not be enough. */
export const requestDeletionSchema = z.strictObject({
  password: z.string().min(1).max(128),
});

export const eraseGuestSchema = z.strictObject({ confirm: z.literal(true) });

export const guestDataParamsSchema = z.object({ weddingId: idSchema, guestId: idSchema });

export interface DeletionStateDto {
  requestedAt: string;
  /** Not before this instant; until then it can be cancelled. */
  executeAt: string;
}

export interface WeddingPrivacyDto {
  deletion: DeletionStateDto | null;
  retention: {
    /** Local date from which contacts and dietary notes are removed. */
    date: string;
    noticeSentAt: string | null;
    purgedAt: string | null;
  };
}

export type AccountBlockerReason = 'subscription' | 'studio_owner' | 'sole_owner';

export interface AccountBlockerDto {
  reason: AccountBlockerReason;
  /** The weddings or studios in the way. */
  ids: string[];
}

export interface AccountPrivacyDto {
  deletion: DeletionStateDto | null;
  /** What has to be done before the account can be deleted. */
  blockers: AccountBlockerDto[];
}
