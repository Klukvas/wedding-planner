'use client';

import type { Locale } from '@wp/config/locales';
import type { StudioWeddingRow } from '@wp/core/contracts/studio';
import { useLocale, useTranslations } from 'next-intl';
import { SectionHeading } from '@/components/ui/page-header';
import { GuardedLink } from '@/lib/unsaved';
import { coupleLabel, weddingHref } from './cells';
import { daysToDeadline } from './model';

const TAGS: Record<Locale, string> = { uk: 'uk-UA', pl: 'pl-PL', en: 'en-GB' };
const SHOWN = 6;

/** The date that makes a wedding urgent, set like a calendar leaf. */
function Leaf({ date }: { date: string }) {
  const locale = useLocale() as Locale;
  const parts = new Intl.DateTimeFormat(TAGS[locale], {
    day: '2-digit',
    month: 'short',
    timeZone: 'UTC',
  }).formatToParts(new Date(`${date}T00:00:00Z`));
  const part = (type: string) => parts.find((p) => p.type === type)?.value.replace('.', '');
  return (
    <span className="grid w-10 shrink-0 justify-items-center">
      <span className="font-display text-display-s lining-nums tabular-nums">{part('day')}</span>
      <span className="text-caption text-text-muted">{part('month')}</span>
    </span>
  );
}

export function AttentionList({ rows }: { rows: readonly StudioWeddingRow[] }) {
  const t = useTranslations('studio.attention');
  const common = useTranslations('common');
  return (
    <section aria-labelledby="attention">
      <SectionHeading id="attention" title={t('title')} />
      {rows.length === 0 ? (
        <p className="border-t border-line pt-3 text-text-muted">{t('none')}</p>
      ) : (
        <ul>
          {rows.slice(0, SHOWN).map((row) => {
            const days = daysToDeadline(row);
            const byDeadline = row.attention.includes('deadline_near');
            const unanswered = row.households - row.respondedHouseholds;
            return (
              <li key={row.id} className="border-t border-line">
                <GuardedLink
                  href={weddingHref(row)}
                  className="flex min-h-16 items-center gap-3 rounded-s py-2 hover:bg-surface"
                >
                  <Leaf date={byDeadline ? row.rsvpDeadline! : row.date} />
                  <span className="min-w-0">
                    <span className="block font-medium wrap-anywhere">
                      {coupleLabel(row, common('and'))}
                    </span>
                    <span className="block text-small text-text-secondary">
                      {byDeadline
                        ? t(days ? 'deadline' : 'deadlineToday', {
                            days: days ?? 0,
                            count: unanswered,
                          })
                        : t('unanswered', { count: unanswered })}
                    </span>
                  </span>
                </GuardedLink>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
