/**
 * What a couple and a planner can do, set like a printed programme: three parts of the wedding
 * in the margin, the abilities ruled beside them. Every claim follows the flags and the plans.
 */
import type { Features } from '@wp/config/features';
import { LIMITS } from '@wp/config/limits';
import type { Locale } from '@wp/config/locales';
import type { PlanFeatures } from '@wp/config/plans';
import { CORE_TEMPLATES, TEMPLATE_KEYS } from '@wp/core/contracts/site';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { ButtonLink } from '@/components/ui/button';
import { cx } from '@/components/ui/cx';
import { sales } from '@/lib/server/sales';
import css from './abilities.module.css';
import { H2, Section } from './parts';
import { features, pagePath, plan } from './site';

const words = (locale: Locale) => getTranslations({ locale, namespace: 'landing' });
type Words = Awaited<ReturnType<typeof words>>;
type Sales = Awaited<ReturnType<typeof sales>>;

export type AbilityKey =
  | 'invitations'
  | 'guests'
  | 'hall'
  | 'budget'
  | 'timeline'
  | 'roles'
  | 'print'
  | 'finder'
  | 'studio';

export interface Ability {
  key: AbilityKey;
  term: string;
  text: string;
  /** Set when the free plan does not include it. */
  mark?: string;
}

export type GroupKey = 'before' | 'day' | 'planners';

export interface AbilityGroup {
  key: GroupKey;
  title: string;
  items: Ability[];
}

const GROUPS: Record<GroupKey, readonly AbilityKey[]> = {
  before: ['invitations', 'guests', 'hall', 'budget'],
  day: ['timeline', 'roles', 'print', 'finder'],
  planners: ['studio'],
};

/** Each ability's sentence; the numbers it quotes come from configuration. */
function textOf(t: Words, key: AbilityKey, { plans, studios, state }: Sales): string {
  switch (key) {
    case 'invitations': {
      const count = (features().allTemplates ? TEMPLATE_KEYS : CORE_TEMPLATES).length;
      return t('can.items.invitations.text', { count });
    }
    case 'guests':
      return t('can.items.guests.text', { guests: LIMITS.maxGuestsPerWedding });
    case 'hall':
      return t('can.items.hall.text', { tables: plan('couple_free', plans).limits.maxTables ?? 0 });
    case 'roles':
      return t('can.items.roles.text', { days: LIMITS.timelineShareDaysAfter });
    case 'finder':
      return t('can.items.finder.text', {
        before: LIMITS.finderDaysBefore,
        after: LIMITS.finderDaysAfter,
      });
    case 'studio':
      if (studios) return t('can.items.studio.text');
      return t(state === 'off' ? 'studios.closed' : 'studios.unknown');
    default:
      return t(`can.items.${key}.text`);
  }
}

/** Whether this installation offers it at all, and whether the free plan includes it. */
function availability(key: AbilityKey, free: PlanFeatures, on: Features) {
  switch (key) {
    case 'budget':
      return { shown: on.budget, included: free.budget };
    case 'timeline':
    case 'roles':
      return { shown: on.timeline, included: free.timeline };
    case 'print':
      return { shown: true, included: free.pdfExport };
    default:
      return { shown: true, included: true };
  }
}

/** The abilities this installation can honestly claim, grouped by when they are needed. */
export function abilityGroups(t: Words, sold: Sales): AbilityGroup[] {
  const on = features();
  const free = plan('couple_free', sold.plans).features;
  const paid = t(sold.full ? 'can.full' : 'can.unavailable');
  const items = (keys: readonly AbilityKey[]): Ability[] =>
    keys.flatMap((key) => {
      const { shown, included } = availability(key, free, on);
      if (!shown) return [];
      const term = t(`can.items.${key}.term`);
      return [{ key, term, text: textOf(t, key, sold), mark: included ? undefined : paid }];
    });
  return (Object.keys(GROUPS) as GroupKey[]).map((key) => ({
    key,
    title: t(`can.groups.${key}`),
    items: items(GROUPS[key]),
  }));
}

/** The part of the wedding in the margin, its abilities beside it. */
const RAIL = 'grid lg:grid-cols-[minmax(0,4fr)_minmax(0,8fr)] lg:gap-x-12';

function Group({ group, action }: { group: AbilityGroup; action?: ReactNode }) {
  return (
    <div
      // The header's "For couples" link lands on the part that is about couples.
      id={group.key === 'before' ? 'couples' : undefined}
      className={cx(RAIL, 'scroll-mt-4 border-t border-text pt-4 lg:pt-6')}
    >
      <h3 className="font-display text-display-m lg:text-display-l">{group.title}</h3>
      <div className="mt-2 lg:mt-0">
        <dl>
          {group.items.map((entry) => (
            <div key={entry.key} className={css.ability}>
              <dt className="font-display text-wordmark md:text-display-s">
                {entry.term}
                {entry.mark ? (
                  <span className="mt-1 block font-ui text-caption text-text-muted">
                    {entry.mark}
                  </span>
                ) : null}
              </dt>
              <dd className="text-body-touch text-text-secondary">{entry.text}</dd>
            </div>
          ))}
        </dl>
        {action ? <div className="mt-4 grid md:flex">{action}</div> : null}
      </div>
    </div>
  );
}

export async function Abilities({ locale }: { locale: Locale }) {
  const [t, sold] = await Promise.all([words(locale), sales()]);
  const groups = abilityGroups(t, sold);
  // The couple's way in closes the couple's parts; the planners' part keeps only its own.
  const actions: Partial<Record<GroupKey, ReactNode>> = {
    day: (
      <ButtonLink href="/register" variant="secondary" size="lg">
        {t('start')}
      </ButtonLink>
    ),
    planners: (
      <ButtonLink href={pagePath(locale, 'studios')} variant="secondary" size="lg">
        {t('can.more')}
      </ButtonLink>
    ),
  };
  return (
    <Section tone="blue" labelledBy="can-title">
      <H2 id="can-title">{t('can.title')}</H2>
      <div className="mt-10 grid gap-10 lg:gap-14">
        {groups.map((group) => (
          <Group key={group.key} group={group} action={actions[group.key]} />
        ))}
      </div>
    </Section>
  );
}
