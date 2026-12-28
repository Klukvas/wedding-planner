import type { GuestRemovalConfirmation, GuestRemovalImpact } from '@wp/core/contracts/guests';
import { AppError } from '@wp/core/errors';
import { decide } from '@wp/core/policy';
import type { WeddingContext } from '../../access/types.js';
import type { WeddingAccessService } from '../../access/wedding-access.js';
import { lockWedding, type Tx } from '../../infra/transaction.js';
import { lockStudio } from '../team/studio-team.service.js';

export async function lockGuestAccess(
  tx: Tx,
  access: WeddingAccessService,
  context: WeddingContext,
  userId: string,
  action: 'delete' | 'write' | 'erase',
) {
  const weddingId = context.wedding.id;
  await lockWedding(tx, weddingId);
  if (context.linkedStudioId) await lockStudio(tx, context.linkedStudioId);
  const current = await access.load(weddingId, userId, tx);
  if (!current) throw new AppError('not_found');
  const decision =
    action === 'erase'
      ? decide(current.facts, 'settings', 'delete')
      : decide(current.facts, 'guests', action);
  if (!decision.allowed) {
    throw new AppError(decision.reason === 'no_access' ? 'not_found' : decision.reason);
  }
  return current;
}

export function needsRemovalConfirmation(
  approved: GuestRemovalConfirmation,
  impact: GuestRemovalImpact & { dayContacts: number },
): boolean {
  const { dayContacts } = impact;
  if (!approved.confirm) return Boolean(impact.seats || impact.dietaryNotes || dayContacts);
  if (approved.confirmedSeats !== undefined && impact.seats > approved.confirmedSeats) return true;
  if (
    approved.confirmedDietaryNotes !== undefined &&
    impact.dietaryNotes > approved.confirmedDietaryNotes
  ) {
    return true;
  }
  if (dayContacts > (approved.confirmedDayContacts ?? 0)) return true;

  if (!impact.guestIds) return false;
  const ids = approved.confirmedGuestIds;
  if (!ids) return true;
  const seen = new Set(ids);
  return ids.length !== impact.guestIds.length || impact.guestIds.some((id) => !seen.delete(id));
}
