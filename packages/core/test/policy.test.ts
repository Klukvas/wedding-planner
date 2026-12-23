import { describe, expect, it } from 'vitest';
import {
  accessMap,
  can,
  canRemoveMember,
  canUnlinkStudio,
  decide,
  decideStudio,
  HELPER_SECTIONS,
  SECTIONS,
  type Action,
  type Section,
  type WeddingFacts,
} from '../src/policy.js';

const ACTIONS: Action[] = ['read', 'write', 'delete'];

const base: WeddingFacts = { archived: false, hasCouple: true, membership: null, studio: null };
const couple: WeddingFacts = { ...base, membership: { role: 'couple' } };
const helper = (...sections: Section[]): WeddingFacts => ({
  ...base,
  membership: { role: 'helper', sections },
});
const studio = (
  role: 'owner' | 'member',
  extra: Partial<WeddingFacts> & { subscriptionActive?: boolean } = {},
): WeddingFacts => {
  const { subscriptionActive = true, ...rest } = extra;
  return { ...base, ...rest, studio: { role, subscriptionActive } };
};

/** Every (section, action) pair the facts allow, as "section:action". */
const allowed = (facts: WeddingFacts) =>
  SECTIONS.flatMap((s) => ACTIONS.filter((a) => can(facts, s, a)).map((a) => `${s}:${a}`));
const all = SECTIONS.flatMap((s) => ACTIONS.map((a) => `${s}:${a}`));

describe('ownership matrix', () => {
  it('gives the couple everything', () => {
    expect(allowed(couple)).toEqual(all);
  });

  it('gives a stranger nothing and says the wedding does not exist for them', () => {
    expect(allowed(base)).toEqual([]);
    expect(decide(base, 'overview', 'read')).toEqual({ allowed: false, reason: 'no_access' });
  });

  it('treats a studio that is no longer linked as a stranger', () => {
    // After unlink no studio facts are gathered, and the couple keeps everything.
    expect(allowed({ ...base, studio: null })).toEqual([]);
    expect(allowed({ ...couple, studio: null })).toEqual(all);
  });

  it('gives a helper with no grants only the overview', () => {
    expect(allowed(helper())).toEqual(['overview:read']);
  });

  it.each(HELPER_SECTIONS)('lets a helper read and edit a granted section: %s', (section) => {
    expect(allowed(helper(section))).toEqual([
      'overview:read',
      `${section}:read`,
      `${section}:write`,
    ]);
  });

  it('never gives a helper budget, billing, team, settings or deletion', () => {
    const facts = helper(...SECTIONS);
    for (const section of ['budget', 'billing', 'team', 'settings'] as const) {
      for (const action of ACTIONS) expect(can(facts, section, action)).toBe(false);
    }
    for (const section of SECTIONS) expect(can(facts, section, 'delete')).toBe(false);
  });

  it('keeps dietary data away from a helper who only manages guests', () => {
    expect(can(helper('guests'), 'dietary', 'read')).toBe(false);
  });

  it('lets the studio co-author but not delete the couple wedding or pay for it', () => {
    for (const role of ['owner', 'member'] as const) {
      const facts = studio(role);
      expect(can(facts, 'guests', 'delete')).toBe(true);
      expect(can(facts, 'budget', 'write')).toBe(true);
      expect(can(facts, 'billing', 'read')).toBe(true);
      expect(can(facts, 'billing', 'write')).toBe(false);
      expect(can(facts, 'settings', 'write')).toBe(true);
      expect(can(facts, 'settings', 'delete')).toBe(false);
    }
  });

  it('lets only the studio owner delete a wedding without a couple', () => {
    expect(can(studio('owner', { hasCouple: false }), 'settings', 'delete')).toBe(true);
    expect(can(studio('member', { hasCouple: false }), 'settings', 'delete')).toBe(false);
  });

  it('makes a lapsed studio read-only and leaves the couple untouched', () => {
    const lapsed = studio('owner', { subscriptionActive: false });
    expect(allowed(lapsed).every((entry) => entry.endsWith(':read'))).toBe(true);
    expect(decide(lapsed, 'guests', 'write')).toEqual({ allowed: false, reason: 'read_only' });
    expect(allowed({ ...couple, studio: lapsed.studio })).toEqual(all);
  });

  it('lets the owner delete a couple-less wedding whatever the subscription', () => {
    for (const facts of [
      studio('owner', { hasCouple: false, subscriptionActive: false }),
      {
        ...base,
        hasCouple: false,
        studio: { role: 'owner', subscriptionActive: true, overLimit: true },
      },
    ] satisfies WeddingFacts[]) {
      expect(can(facts, 'settings', 'delete')).toBe(true);
      expect(decide(facts, 'guests', 'write')).toEqual({ allowed: false, reason: 'read_only' });
      expect(can(facts, 'guests', 'delete')).toBe(false);
    }
    const member = studio('member', { hasCouple: false, subscriptionActive: false });
    expect(can(member, 'settings', 'delete')).toBe(false);
  });

  it('adds up helper grants and a studio role', () => {
    const both: WeddingFacts = {
      ...studio('member', { subscriptionActive: false }),
      membership: { role: 'helper', sections: ['guests'] },
    };
    expect(can(both, 'guests', 'write')).toBe(true);
    expect(can(both, 'seating', 'write')).toBe(false);
    expect(can(both, 'seating', 'read')).toBe(true);
  });

  it('archives to read-only but still allows deleting the wedding and removing access', () => {
    const archived = { ...couple, archived: true };
    const writable = allowed(archived).filter((entry) => !entry.endsWith(':read'));
    expect(writable).toEqual(['settings:delete', 'team:delete']);
    expect(decide(archived, 'guests', 'write')).toEqual({ allowed: false, reason: 'read_only' });
  });

  it('lists readable sections for navigation', () => {
    expect(accessMap(helper('seating'))).toEqual({
      overview: { write: false, delete: false },
      seating: { write: true, delete: false },
    });
  });
});

describe('date correction', () => {
  const reschedule = (facts: WeddingFacts) => decide(facts, 'settings', 'reschedule');

  it('stays possible after archiving for those who may change settings', () => {
    for (const facts of [couple, studio('owner'), studio('member')]) {
      expect(reschedule({ ...facts, archived: true })).toEqual({ allowed: true });
    }
    expect(reschedule(helper(...SECTIONS))).toEqual({ allowed: false, reason: 'forbidden' });
    expect(reschedule(studio('owner', { subscriptionActive: false }))).toEqual({
      allowed: false,
      reason: 'read_only',
    });
  });

  it('exists only in settings', () => {
    expect(decide(couple, 'guests', 'reschedule')).toEqual({
      allowed: false,
      reason: 'forbidden',
    });
  });
});

describe('member removal and unlink', () => {
  it('never lets the studio remove the couple, nor the last couple account leave', () => {
    expect(canRemoveMember(studio('owner'), 'couple', 2)).toBe(false);
    expect(canRemoveMember(studio('owner'), 'helper', 1)).toBe(true);
    expect(canRemoveMember(couple, 'couple', 1)).toBe(false);
    expect(canRemoveMember(couple, 'couple', 2)).toBe(true);
  });

  it('lets the couple or the studio owner unlink, never a member or a helper', () => {
    expect(canUnlinkStudio(couple)).toBe(true);
    expect(canUnlinkStudio(studio('owner'))).toBe(true);
    expect(canUnlinkStudio(studio('member'))).toBe(false);
    expect(canUnlinkStudio(helper(...SECTIONS))).toBe(false);
    expect(canUnlinkStudio(studio('owner', { hasCouple: false }))).toBe(false);
  });
});

describe('studio areas', () => {
  const facts = (role: 'owner' | 'member' | null, subscriptionActive = true) => ({
    role,
    subscriptionActive,
  });

  it('hides a foreign studio', () => {
    expect(decideStudio(facts(null), 'weddings', 'read')).toEqual({
      allowed: false,
      reason: 'no_access',
    });
  });

  it('keeps brand, team and billing changes to the owner', () => {
    for (const area of ['brand', 'team', 'billing'] as const) {
      expect(decideStudio(facts('member'), area, 'write').allowed).toBe(false);
      expect(decideStudio(facts('owner'), area, 'write').allowed).toBe(true);
    }
    expect(decideStudio(facts('member'), 'halls', 'write').allowed).toBe(true);
  });

  it('is read-only without a subscription, except billing', () => {
    expect(decideStudio(facts('owner', false), 'weddings', 'write').allowed).toBe(false);
    expect(decideStudio(facts('owner', false), 'weddings', 'read').allowed).toBe(true);
    expect(decideStudio(facts('owner', false), 'billing', 'write').allowed).toBe(true);
  });

  it('lets a lapsed owner take team access away, and nothing more', () => {
    expect(decideStudio(facts('owner', false), 'team', 'delete').allowed).toBe(true);
    expect(decideStudio(facts('owner', false), 'team', 'write').allowed).toBe(false);
    expect(decideStudio(facts('owner', false), 'halls', 'delete').allowed).toBe(false);
    expect(decideStudio(facts('member', false), 'team', 'delete').allowed).toBe(false);
  });
});

describe('above the plan after a downgrade', () => {
  const over: WeddingFacts = {
    ...base,
    studio: { role: 'member', subscriptionActive: true, overLimit: true },
  };

  it('leaves the studio reading only', () => {
    expect(can(over, 'guests', 'read')).toBe(true);
    expect(decide(over, 'guests', 'write')).toEqual({ allowed: false, reason: 'read_only' });
    expect(can({ ...over, membership: { role: 'couple' } }, 'guests', 'write')).toBe(true);
  });

  it('stops a member above the team size from changing the studio', () => {
    const member = { role: 'member', subscriptionActive: true, overLimit: true } as const;
    expect(decideStudio(member, 'weddings', 'read').allowed).toBe(true);
    expect(decideStudio(member, 'weddings', 'write')).toEqual({
      allowed: false,
      reason: 'read_only',
    });
  });
});
