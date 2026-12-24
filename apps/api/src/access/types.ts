import type { StudioRole, WeddingFacts } from '@wp/core/policy';
import type { User, Wedding } from '@wp/db';

export interface SessionContext {
  sessionId: string;
  user: User;
}

export interface WeddingContext {
  wedding: Wedding;
  facts: WeddingFacts;
  /** Studio currently linked to the wedding, whether or not the caller belongs to it. */
  linkedStudioId: string | null;
}

export interface StudioContext {
  studioId: string;
  role: StudioRole;
  subscriptionActive: boolean;
  /** A member above the team size of the current plan. */
  overLimit: boolean;
}

export interface GuestContext {
  sessionId: string;
  weddingId: string;
  weddingPublicId: string;
  householdId: string;
  householdPublicId: string;
  inviteTokenId: string;
}

declare global {
  // Express exposes request augmentation only through its global namespace.
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      id?: string | number | object;
      session?: SessionContext;
      wedding?: WeddingContext;
      studio?: StudioContext;
      guest?: GuestContext;
    }
  }
}
