import { AppError } from '@wp/core/errors';
import { decide } from '@wp/core/policy';
import type { WeddingAccessService } from '../../access/wedding-access.js';
import type { Tx } from '../../infra/transaction.js';
import type { Caller } from '../guests/guests.service.js';
import { lockStudio } from '../team/studio-team.service.js';

// Role links publish events (date, address, map link) and a moved date can reopen an expired
// one, so every event write re-reads the right under the wedding lock, which is already held.
export async function checkDateAccess(
  tx: Tx,
  access: WeddingAccessService,
  { context, session }: Caller,
  action: 'write' | 'reschedule',
) {
  if (context.linkedStudioId) await lockStudio(tx, context.linkedStudioId);
  const current = await access.load(context.wedding.id, session.user.id, tx);
  if (!current) throw new AppError('not_found');
  const decision = decide(current.facts, 'settings', action);
  if (!decision.allowed)
    throw new AppError(decision.reason === 'no_access' ? 'not_found' : decision.reason);
  return current.wedding;
}
