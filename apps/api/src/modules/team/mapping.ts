import type { InviteDto } from '@wp/core/contracts/team';
import { HELPER_SECTIONS, type HelperSection } from '@wp/core/policy';
import type { Prisma, TeamInvite } from '@wp/db';

export const helperSections = (sections: readonly string[]): HelperSection[] =>
  HELPER_SECTIONS.filter((section) => sections.includes(section));

/** Invitations that can still be answered, or sent again. */
export const OPEN: Prisma.TeamInviteWhereInput = { acceptedAt: null, revokedAt: null };

export const toInviteDto = (invite: TeamInvite, now = new Date()): InviteDto => ({
  id: invite.id,
  kind: invite.kind,
  email: invite.email,
  sections: helperSections(invite.sections),
  createdAt: invite.createdAt.toISOString(),
  expiresAt: invite.expiresAt.toISOString(),
  expired: invite.expiresAt <= now,
});
