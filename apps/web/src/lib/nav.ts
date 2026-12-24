/**
 * Every section the cabinets will ever have. A section shows up only when it is `ready`, its
 * feature is on and the policy lets the person read it. A package that finishes a section flips
 * its `ready` here and adds the route.
 */
import type { FeatureKey, Features } from '@wp/config/features';
import type { AccessMap, Section } from '@wp/core/policy';

export type NavKey =
  | 'overview'
  | 'guests'
  | 'invitation'
  | 'send'
  | 'seating'
  | 'budget'
  | 'timeline'
  | 'print'
  | 'settings'
  | 'weddings'
  | 'halls'
  | 'brand'
  | 'team'
  | 'billing';

export interface NavEntry {
  key: NavKey;
  /** Path segment under the cabinet root. */
  path: string;
  ready: boolean;
  /** Policy section that must be readable. Absent: everyone inside the cabinet sees it. */
  section?: Section;
  feature?: FeatureKey;
  /** Order of preference for the four places of the phone tab bar. */
  tab?: number;
  /** Set apart at the bottom of the sidebar. */
  foot?: boolean;
}

export const WEDDING_NAV: readonly NavEntry[] = [
  { key: 'overview', path: 'overview', section: 'overview', ready: true, tab: 1 },
  { key: 'guests', path: 'guests', section: 'guests', ready: true, tab: 2 },
  { key: 'invitation', path: 'invitation', section: 'invitation', ready: true, tab: 3 },
  { key: 'send', path: 'send', section: 'invitation', ready: true },
  { key: 'seating', path: 'seating', section: 'seating', ready: true, tab: 4 },
  { key: 'budget', path: 'budget', section: 'budget', feature: 'budget', ready: true },
  { key: 'timeline', path: 'timeline', section: 'timeline', feature: 'timeline', ready: true },
  { key: 'print', path: 'print', section: 'print', ready: true },
  { key: 'billing', path: 'billing', section: 'billing', ready: true, foot: true },
  { key: 'settings', path: 'settings', ready: true, foot: true },
];

export const STUDIO_NAV: readonly NavEntry[] = [
  { key: 'weddings', path: 'weddings', ready: true, tab: 1 },
  { key: 'halls', path: 'halls', ready: true, tab: 2 },
  { key: 'brand', path: 'brand', feature: 'studioBranding', ready: true, tab: 3 },
  { key: 'team', path: 'team', ready: true, tab: 4 },
  { key: 'billing', path: 'billing', ready: true },
];

export interface SettingsEntry {
  key: 'wedding' | 'events' | 'access' | 'account';
  path: string;
  ready: boolean;
  section?: Section;
}

/** One folder per entry under app/app/w/[id]/settings. */
export const SETTINGS_NAV: readonly SettingsEntry[] = [
  { key: 'wedding', path: 'wedding', section: 'settings', ready: true },
  { key: 'events', path: 'events', section: 'settings', ready: true },
  // No section: a helper has nothing to manage here but must be able to leave.
  { key: 'access', path: 'access', ready: true },
  { key: 'account', path: 'account', ready: true },
];

export function visibleEntries<
  T extends { ready: boolean; section?: Section; feature?: FeatureKey },
>(entries: readonly T[], context: { features: Features; access?: AccessMap }): T[] {
  return entries.filter(
    (entry) =>
      entry.ready &&
      (!entry.feature || context.features[entry.feature]) &&
      (!entry.section || Boolean(context.access?.[entry.section])),
  );
}

export const TAB_PLACES = 5;

/** Up to five entries fit the tab bar; more than that and the fifth place opens the rest. */
export function splitTabs<T extends { tab?: number }>(entries: readonly T[]) {
  if (entries.length <= TAB_PLACES) return { tabs: [...entries], more: [] as T[] };
  const chosen = new Set(
    [...entries].sort((a, b) => (a.tab ?? 99) - (b.tab ?? 99)).slice(0, TAB_PLACES - 1),
  );
  return {
    tabs: entries.filter((entry) => chosen.has(entry)),
    more: entries.filter((entry) => !chosen.has(entry)),
  };
}
