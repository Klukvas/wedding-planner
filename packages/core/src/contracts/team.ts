/** Request and response contracts of the team area: invitations, members, organiser link. */
import { z } from 'zod';
import { HELPER_SECTIONS, type HelperSection } from '../policy.js';
import { emailSchema, idSchema } from './common.js';

const sections = z
  .array(z.enum(HELPER_SECTIONS))
  .max(HELPER_SECTIONS.length)
  .transform((list) => [...new Set(list)]);

export const createWeddingInviteSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('couple'), email: emailSchema }),
  z.strictObject({
    kind: z.literal('helper'),
    email: emailSchema,
    /** Nothing is granted unless listed; "dietary" is its own section. */
    sections: sections.default([]),
  }),
  /** The couple asks an organiser to join, by the studio's e-mail. */
  z.strictObject({ kind: z.literal('studio_link'), email: emailSchema }),
]);
export type CreateWeddingInviteInput = z.input<typeof createWeddingInviteSchema>;

export const updateHelperSchema = z.strictObject({ sections });
export const createStudioInviteSchema = z.strictObject({ email: emailSchema });
export const transferOwnershipSchema = z.strictObject({ memberId: idSchema });

const flag = z
  .enum(['true', 'false'])
  .optional()
  .transform((value) => value === 'true');

export const unlinkQuerySchema = z.object({
  confirm: flag,
  /** The couple only: replace every working guest link, so that copies stop working. */
  reissueLinks: flag,
});
export const removeStudioMemberQuerySchema = z.object({ revokeHelpers: flag });

export const weddingMemberParamsSchema = z.object({ weddingId: idSchema, memberId: idSchema });
export const weddingInviteParamsSchema = z.object({ weddingId: idSchema, inviteId: idSchema });
export const studioMemberParamsSchema = z.object({ studioId: idSchema, memberId: idSchema });
export const studioInviteParamsSchema = z.object({ studioId: idSchema, inviteId: idSchema });

const inviteToken = z.string().min(20).max(200);
export const invitePreviewSchema = z.strictObject({ token: inviteToken });
export const acceptInviteSchema = z.strictObject({
  token: inviteToken,
  /** Only for studio_link invitations of a person who belongs to several studios. */
  studioId: idSchema.optional(),
});

export const INVITE_KINDS = ['studio_member', 'couple', 'helper', 'studio_link'] as const;
export type InviteKind = (typeof INVITE_KINDS)[number];

export interface InviteDto {
  id: string;
  kind: InviteKind;
  email: string;
  sections: HelperSection[];
  createdAt: string;
  expiresAt: string;
  expired: boolean;
}

export interface WeddingMemberDto {
  id: string;
  name: string;
  email: string;
  role: 'couple' | 'helper';
  sections: HelperSection[];
  you: boolean;
  /** Whether the caller may change this helper's sections; a studio only for those it invited. */
  editable: boolean;
}

export interface WeddingTeamDto {
  members: WeddingMemberDto[];
  /** Open invitations, expired ones included so they can be sent again. */
  invites: InviteDto[];
  studio: { id: string; name: string; isVenue: boolean; linkedAt: string } | null;
  /** Set while the couple cannot detach the organiser yet (see unlink_on_hold). */
  unlinkHeldUntil: string | null;
  /** What the caller may do now; mirrors the server rules. */
  can: {
    inviteCouple: boolean;
    inviteHelper: boolean;
    inviteStudio: boolean;
    unlinkStudio: boolean;
    remove: boolean;
    leave: boolean;
  };
}

export interface StudioTeamDto {
  members: {
    id: string;
    name: string;
    email: string;
    role: 'owner' | 'member';
    you: boolean;
    /** Above the team size of the current plan: sees everything, changes nothing. */
    readOnly: boolean;
  }[];
  invites: InviteDto[];
  /** null is unlimited or, without a subscription, nothing can be added. */
  teamSize: number | null;
}

export interface InvitePreviewDto {
  kind: InviteKind;
  inviterName: string;
  /** "A & B" for wedding invitations. */
  couple: string | null;
  studioName: string | null;
  /** Masked: the link may have been forwarded. */
  email: string;
  sections: HelperSection[];
  expiresAt: string;
}

export interface AcceptInviteDto {
  kind: InviteKind;
  weddingId: string | null;
  studioId: string | null;
}

/** What ending the organiser's part does; returned before and after confirming. */
export interface UnlinkConsequencesDto {
  studio: { id: string; name: string };
  /** The couple keeps the wedding and all of its data; the studio loses access at once. */
  fullAccess: { keeps: 'purchase' | 'grace' | 'none'; until: string | null };
  brandRemoved: boolean;
  /** Helpers the studio had invited; the couple can invite them again. */
  removedHelpers: { memberId: string; name: string }[];
  revokedInvites: number;
  guestLinks: {
    /** Households with a working link. The studio may have copied any of them. */
    active: number;
    /** Those links keep working after the unlink unless the couple asks to replace them. */
    canReissue: boolean;
    /** Households given a new link by this call; their old one no longer works. */
    reissued: number;
  };
}

/** A helper a studio member brought into one of the studio's weddings. */
export interface InvitedHelperDto {
  weddingId: string;
  /** "A & B" */
  couple: string;
  /** Id of the helper's membership in that wedding. */
  memberId: string;
  name: string;
  email: string;
  sections: HelperSection[];
}

export interface RemovedStudioMemberDto {
  invitedHelpers: InvitedHelperDto[];
  /** Whether those helpers lost their access, as asked with revokeHelpers. */
  revoked: boolean;
}
