import { AppError } from '@wp/core/errors';
import { can, decide } from '@wp/core/policy';
import type { WeddingAccessService } from '../../access/wedding-access.js';
import type { Plans } from '../../infra/plans.js';
import { lockWedding, type Tx } from '../../infra/transaction.js';
import { lockStudio } from '../team/studio-team.service.js';
import type { Caller } from './timeline.service.js';

export const snapshot = { isolationLevel: 'RepeatableRead' } as const;

export async function timelineAccess(
  tx: Tx,
  access: WeddingAccessService,
  { context, session }: Caller,
  mode: 'read' | 'writerRead' | 'write' | 'revoke',
  paid?: Plans,
) {
  const weddingId = context.wedding.id;
  if (mode === 'write' || mode === 'revoke') {
    await lockWedding(tx, weddingId);
    if (context.linkedStudioId) await lockStudio(tx, context.linkedStudioId);
  }
  const current = await access.load(weddingId, session.user.id, tx);
  if (!current) throw new AppError('not_found');
  const decision = decide(current.facts, 'timeline', mode === 'read' ? 'read' : 'write');
  // The wedding owner can still withdraw published data after archive or downgrade.
  if (!decision.allowed && !(mode === 'revoke' && can(current.facts, 'settings', 'delete'))) {
    throw new AppError(decision.reason === 'no_access' ? 'not_found' : decision.reason);
  }
  if (paid && !(await paid.forWedding(weddingId, tx)).features.timeline) {
    throw new AppError('feature_unavailable', 'Not included in the plan', { feature: 'timeline' });
  }
  return current;
}
