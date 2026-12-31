'use client';

import type { Locale } from '@wp/config/locales';
import type { EventDto } from '@wp/core/contracts/events';
import type { HouseholdDto } from '@wp/core/contracts/guests';
import { Mail, Phone } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { localized } from '@/components/events/event-text';
import { Tag } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { LOCALE_NAMES } from '@/lib/locales';
import { HouseholdHistory } from './household-history';
import { HouseholdLink } from './household-link';
import { eventState, guestName } from './model';
import { State } from './status';
import { useEventLabel } from './toolbar';

function Section({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="border-t border-line pt-4 first:border-t-0 first:pt-0">
      <div className="mb-2 flex items-center justify-between gap-3">
        <h3 className="font-medium">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

export function HouseholdDetail({
  weddingId,
  household,
  events,
  timezone,
  defaultLocale,
  locales,
  dietary,
  canWrite,
  linkAccess,
  onAnswers,
  actions,
}: {
  weddingId: string;
  household: HouseholdDto;
  events: readonly EventDto[];
  timezone: string;
  defaultLocale: Locale;
  locales: readonly Locale[];
  dietary: ReadonlyMap<string, string> | null;
  canWrite: boolean;
  /** null without access to invitations. */
  linkAccess: { write: boolean } | null;
  onAnswers: () => void;
  /** Split and merge, for those who may. */
  actions?: ReactNode;
}) {
  const t = useTranslations('guests');
  const locale = useLocale() as Locale;
  const label = useEventLabel();
  const invited = events.filter((e) => household.eventIds.includes(e.id));
  // The allowance covers the companions already named, so only the rest is still free.
  const plusOnesLeft = Math.max(
    0,
    household.plusOnesAllowed - household.guests.filter((g) => g.isPlusOne).length,
  );
  const dish = (eventId: string, optionId: string | null) => {
    const option = events.find((e) => e.id === eventId)?.menu.find((o) => o.id === optionId);
    return option && localized(option.label, locale);
  };

  return (
    <div className="grid grid-cols-1 gap-4">
      {linkAccess ? (
        <HouseholdLink
          weddingId={weddingId}
          household={household}
          timezone={timezone}
          guestLocale={
            household.preferredLocale && locales.includes(household.preferredLocale)
              ? household.preferredLocale
              : defaultLocale
          }
          canWrite={linkAccess.write}
        />
      ) : null}

      {household.message ? (
        <Section title={t('detail.message')}>
          <blockquote className="border-l-2 border-line-strong pl-3 font-display text-display-s wrap-anywhere">
            {household.message}
          </blockquote>
        </Section>
      ) : null}

      <Section
        title={t('detail.replies')}
        action={
          canWrite && invited.length > 0 ? (
            <Button size="sm" data-panel-answers onClick={onAnswers}>
              {t('detail.enterReplies')}
            </Button>
          ) : null
        }
      >
        <ul>
          {household.guests.map((guest) => {
            const note = dietary?.get(guest.id);
            const table = guest.seats.find((s) => s.tableLabel)?.tableLabel;
            return (
              <li key={guest.id} className="border-t border-line-soft py-2 first:border-t-0">
                <p className="wrap-anywhere">
                  <span className="font-medium">{guestName(guest)}</span>
                  {guest.ageGroup !== 'adult' ? (
                    <Tag className="ml-2">{t(`ageTag.${guest.ageGroup}`)}</Tag>
                  ) : null}
                  {guest.isPlusOne ? <Tag className="ml-2">+1</Tag> : null}
                  {table ? (
                    <span className="ml-2 text-caption text-text-muted">
                      {t('tableShort', { table })}
                    </span>
                  ) : null}
                </p>
                <ul className="mt-1 grid gap-1">
                  {invited.map((event) => {
                    const response = guest.responses.find((r) => r.eventId === event.id);
                    const chosen =
                      response?.status === 'attending'
                        ? dish(event.id, response.menuOptionId)
                        : undefined;
                    return (
                      <li
                        key={event.id}
                        className="flex items-baseline justify-between gap-3 text-small"
                      >
                        <span className="min-w-0 text-text-secondary">
                          {label(event)}
                          {chosen ? <span className="text-text-muted"> · {chosen}</span> : null}
                        </span>
                        <State state={eventState(household, guest, event.id)} />
                      </li>
                    );
                  })}
                </ul>
                {note ? (
                  <p className="mt-1.5 rounded-m bg-warn-soft px-2 py-1 text-small text-warn wrap-anywhere">
                    {t('detail.dietary', { text: note })}
                  </p>
                ) : null}
                {guest.needsTransfer || guest.needsLodging || guest.logisticsNote ? (
                  <p className="mt-1 text-caption text-text-muted wrap-anywhere">
                    {[
                      guest.needsTransfer ? t('form.transfer') : null,
                      guest.needsLodging ? t('form.lodging') : null,
                      guest.logisticsNote,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
        {household.plusOnesAllowed > 0 ? (
          <p className="mt-1 text-caption text-text-muted">
            {plusOnesLeft > 0
              ? t('detail.plusOnes', { count: plusOnesLeft })
              : t('detail.plusOnesNone')}
          </p>
        ) : null}
      </Section>

      <Section title={t('detail.contacts')}>
        <div className="grid justify-items-start gap-1">
          {household.phoneE164 ? (
            <a
              href={`tel:${household.phoneE164}`}
              className="inline-flex items-center gap-2 rounded-s text-link underline decoration-link/40 underline-offset-3 hover:decoration-link max-md:min-h-11"
            >
              <Phone size={16} aria-hidden="true" />
              <span className="tabular-nums">{household.phoneE164}</span>
            </a>
          ) : null}
          {household.email ? (
            <a
              href={`mailto:${household.email}`}
              className="inline-flex items-center gap-2 rounded-s text-link break-all underline decoration-link/40 underline-offset-3 hover:decoration-link max-md:min-h-11"
            >
              <Mail size={16} aria-hidden="true" />
              {household.email}
            </a>
          ) : null}
          {!household.phoneE164 && !household.email ? (
            <p className="text-small text-text-muted">{t('detail.noContacts')}</p>
          ) : null}
          {household.preferredLocale ? (
            <p className="text-small text-text-muted">
              {locales.includes(household.preferredLocale)
                ? t('detail.language', {
                    language: LOCALE_NAMES[household.preferredLocale].name,
                  })
                : t('detail.languageOff', {
                    language: LOCALE_NAMES[household.preferredLocale].name,
                    fallback: LOCALE_NAMES[defaultLocale].name,
                  })}
            </p>
          ) : null}
          {household.note ? (
            <p className="mt-1 text-small text-text-secondary wrap-anywhere">{household.note}</p>
          ) : null}
        </div>
      </Section>

      <Section title={t('detail.history')}>
        <HouseholdHistory weddingId={weddingId} householdId={household.id} timezone={timezone} />
      </Section>

      {actions ? (
        <Section title={t('detail.household')}>
          <div className="flex flex-wrap gap-2">{actions}</div>
        </Section>
      ) : null}
    </div>
  );
}
