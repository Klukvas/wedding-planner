/**
 * The single access decision for wedding and studio data. Pure: callers gather facts, this
 * module decides. Ownership rules (unlink, lapsed subscription, archive) are computed here
 * from facts and never stored as copies.
 */
export const SECTIONS = [
  'overview',
  'guests',
  'dietary',
  'invitation',
  'seating',
  'budget',
  'timeline',
  'print',
  'settings',
  'billing',
  'team',
] as const;
export type Section = (typeof SECTIONS)[number];

/**
 * read: view and export. write: create and edit, including removing elements from a layout.
 * delete: destroy records that belong to the wedding (guests, households, members, the wedding).
 * reschedule: correct the wedding date; exists only in `settings` and, unlike write, stays
 * allowed after archiving, so a mistyped date can be fixed.
 */
export type Action = 'read' | 'write' | 'delete' | 'reschedule';

/** Sections a helper can be granted. Overview is always readable; the rest are off by default. */
export const HELPER_SECTIONS = [
  'guests',
  'dietary',
  'invitation',
  'seating',
  'timeline',
  'print',
] as const satisfies readonly Section[];
export type HelperSection = (typeof HELPER_SECTIONS)[number];

export type StudioRole = 'owner' | 'member';

export interface WeddingFacts {
  /** More than 30 days after the wedding date: everything becomes read-only. */
  archived: boolean;
  /** Whether any couple account belongs to the wedding. */
  hasCouple: boolean;
  membership: { role: 'couple' } | { role: 'helper'; sections: readonly Section[] } | null;
  /** Set only when the actor belongs to the studio currently linked to the wedding. */
  studio: {
    role: StudioRole;
    subscriptionActive: boolean;
    /** A downgrade left this wedding, or this member, above the plan: the studio may only read. */
    overLimit?: boolean;
  } | null;
}

export type Denial = 'no_access' | 'forbidden' | 'read_only';
export type Decision = { allowed: true } | { allowed: false; reason: Denial };

const ALLOW: Decision = { allowed: true };
const deny = (reason: Denial): Decision => ({ allowed: false, reason });

const HELPER_GRANTABLE = new Set<Section>(HELPER_SECTIONS);

function helperDecision(sections: readonly Section[], section: Section, action: Action): Decision {
  if (action === 'delete') return deny('forbidden');
  if (section === 'overview') return action === 'read' ? ALLOW : deny('forbidden');
  return HELPER_GRANTABLE.has(section) && sections.includes(section) ? ALLOW : deny('forbidden');
}

function studioDecision(
  role: StudioRole,
  hasCouple: boolean,
  section: Section,
  action: Action,
): Decision {
  // The couple pays for their own plan, so the studio only sees it.
  if (section === 'billing' && action !== 'read') return deny('forbidden');
  // With a couple on board the wedding is theirs; only a couple-less wedding can be deleted.
  if (section === 'settings' && action === 'delete') {
    return !hasCouple && role === 'owner' ? ALLOW : deny('forbidden');
  }
  return ALLOW;
}

/** Removing access and deleting the wedding stay possible after archiving. */
const allowedWhenReadOnly = (section: Section, action: Action): boolean =>
  action === 'read' ||
  action === 'reschedule' ||
  (action === 'delete' && (section === 'settings' || section === 'team'));

export function decide(facts: WeddingFacts, section: Section, action: Action): Decision {
  const { membership, studio } = facts;
  if (!membership && !studio) return deny('no_access');
  if (action === 'reschedule' && section !== 'settings') return deny('forbidden');

  // Membership and studio role add up: take the most permissive of the two.
  const results: Decision[] = [];
  if (membership?.role === 'couple') results.push(ALLOW);
  if (membership?.role === 'helper') {
    results.push(helperDecision(membership.sections, section, action));
  }
  if (studio) {
    const base = studioDecision(studio.role, facts.hasCouple, section, action);
    const readOnly = !studio.subscriptionActive || studio.overLimit === true;
    // Reading and deleting never wait for a payment: the owner may always erase the data.
    const open = action === 'read' || (section === 'settings' && action === 'delete');
    results.push(base.allowed && readOnly && !open ? deny('read_only') : base);
  }

  const granted = results.some((result) => result.allowed);
  if (!granted) {
    const readOnly = results.some((r) => !r.allowed && r.reason === 'read_only');
    return deny(readOnly ? 'read_only' : 'forbidden');
  }
  if (facts.archived && !allowedWhenReadOnly(section, action)) return deny('read_only');
  return ALLOW;
}

export const can = (facts: WeddingFacts, section: Section, action: Action): boolean =>
  decide(facts, section, action).allowed;

/**
 * Who may remove a member. Only the couple removes couple accounts, and the last couple account
 * leaves only together with the wedding.
 */
export function canRemoveMember(
  facts: WeddingFacts,
  target: 'couple' | 'helper',
  coupleCount: number,
): boolean {
  if (!can(facts, 'team', 'delete')) return false;
  if (target === 'helper') return true;
  return facts.membership?.role === 'couple' && coupleCount > 1;
}

/** Detaching a studio: the couple may always do it, the studio only through its owner. */
export function canUnlinkStudio(facts: WeddingFacts): boolean {
  if (facts.membership?.role === 'couple') return true;
  return facts.studio?.role === 'owner' && facts.hasCouple;
}

/**
 * A studio member can plant a second account of their own as "the couple". For this long after
 * such an account joins, the couple cannot detach the studio, so its owner has time to react.
 */
export const STUDIO_INVITE_UNLINK_HOLD_HOURS = 72;

export const unlinkHoldEnd = (joinedAt: Date): Date =>
  new Date(joinedAt.getTime() + STUDIO_INVITE_UNLINK_HOLD_HOURS * 3_600_000);

export const STUDIO_AREAS = ['weddings', 'halls', 'brand', 'team', 'billing'] as const;
export type StudioArea = (typeof STUDIO_AREAS)[number];

export interface StudioFacts {
  role: StudioRole | null;
  subscriptionActive: boolean;
  /** A member above the team size of a smaller plan; never the owner. */
  overLimit?: boolean;
}

export function decideStudio(facts: StudioFacts, area: StudioArea, action: Action): Decision {
  if (!facts.role) return deny('no_access');
  const ownerOnly = area === 'brand' || area === 'team' || area === 'billing';
  if (facts.role !== 'owner' && ownerOnly && action !== 'read') return deny('forbidden');
  // Billing stays writable so a lapsed studio can resubscribe, and taking access away from a
  // team member or an invitation never waits for a payment.
  const revoking = area === 'team' && action === 'delete';
  const readOnly = !facts.subscriptionActive || facts.overLimit === true;
  if (readOnly && action !== 'read' && area !== 'billing' && !revoking) {
    return deny('read_only');
  }
  return ALLOW;
}

export type AccessMap = Partial<Record<Section, { write: boolean; delete: boolean }>>;

/** Readable sections with their permissions, for navigation and disabled states. */
export function accessMap(facts: WeddingFacts): AccessMap {
  const map: AccessMap = {};
  for (const section of SECTIONS) {
    if (!can(facts, section, 'read')) continue;
    map[section] = { write: can(facts, section, 'write'), delete: can(facts, section, 'delete') };
  }
  return map;
}
