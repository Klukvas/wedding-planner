import type { MeResponse } from '@wp/core/contracts/auth';
import type { AccountBlockerDto } from '@wp/core/contracts/privacy';

/** Studios deleted along with the account: owned, with nobody to hand them to. */
export const studiosGoing = (
  studios: MeResponse['studios'],
  blockers: readonly AccountBlockerDto[],
) => {
  const kept = blockers.find((blocker) => blocker.reason === 'studio_owner')?.ids ?? [];
  return studios.filter((studio) => studio.role === 'owner' && !kept.includes(studio.id));
};
