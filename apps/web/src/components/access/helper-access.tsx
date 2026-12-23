'use client';

import { HELPER_SECTIONS, type HelperSection } from '@wp/core/policy';
import { Check } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { LeaveButton } from './leave-button';
import { Section } from './section';

/** A helper cannot see the team: only what they were given, and a way out. */
export function HelperAccess({
  weddingId,
  sections,
}: {
  weddingId: string;
  sections: readonly HelperSection[];
}) {
  const t = useTranslations('access');
  const granted = HELPER_SECTIONS.filter((section) => sections.includes(section));
  return (
    <div>
      <Section title={t('own.title')} description={t('own.description')}>
        {granted.length === 0 ? (
          <p className="text-text-muted">{t('own.none')}</p>
        ) : (
          <ul className="grid gap-2">
            {granted.map((section) => (
              <li key={section} className="flex items-start gap-2">
                <Check size={16} aria-hidden="true" className="mt-0.5 text-accent" />
                <span>{t(`sections.${section}.label`)}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title={t('leave.title')} description={t('leave.body')}>
        <LeaveButton weddingId={weddingId} />
      </Section>
    </div>
  );
}
