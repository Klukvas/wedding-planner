'use client';

import { useQuery } from '@tanstack/react-query';
import type { Locale } from '@wp/config/locales';
import type { EventDto } from '@wp/core/contracts/events';
import type { HouseholdDto } from '@wp/core/contracts/guests';
import type { FeedDto } from '@wp/core/contracts/rsvp';
import { Mail, Phone } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { localized } from '@/components/events/event-text';
import { describeChanges } from '@/components/overview/changes';
import { when } from '@/components/wedding/when';
import { Tag } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api/client';
import { LOCALE_NAMES } from '@/lib/locales';
import { HouseholdLink } from './household-link';
import { eventState, guestName } from './model';
import { guestKeys, weddingPath } from './queries';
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

function History({
  weddingId,
  householdId,
  events,
  timezone,
}: {
  weddingId: string;
  householdId: string;
  events: readonly EventDto[];
  timezone: string;
}) {
  const t = useTranslations('guests');
  const changes = useTranslations('guests.changes');
  const locale = useLocale() as Locale;
  const label = useEventLabel();
  const [all, setAll] = useState(false);
  const feed = useQuery({
    queryKey: [...guestKeys.all(weddingId), 'feed'],
    queryFn: ({ signal }) => api<FeedDto>(`${weddingPath(weddingId)}/feed?limit=100`, { signal }),
  });
  if (!feed.data) return null;
  const names = {
    event: (id: string) => {
      const event = events.find((e) => e.id === id);
      return event && label(event);
    },
    dish: (id: string) => {
      const dish = feed.data.dishes.find((d) => d.id === id);
      return dish && localized(dish.label, locale);
    },
  };
  const entries = feed.data.entries
    .filter((entry) => entry.householdId === householdId)
    .map((entry) => ({
      entry,
      lines: describeChanges(entry, (key, values) => changes(key as 'message', values), names),
    }))
    .filter((item) => item.lines.length > 0);
  if (entries.length === 0) return null;
  return (
    <Section title={t('detail.history')}>
      <ol className="grid gap-3">
        {(all ? entries : entries.slice(0, 3)).map(({ entry, lines }) => (
          <li key={entry.seq}>
            <p className="text-caption text-text-muted tabular-nums">
              {when(entry.createdAt, locale, timezone)} · {t(`actor.${entry.actorType}`)}
            </p>
            {lines.map((line, index) => (
              <p key={index} className="text-small wrap-anywhere">
                {line}
              </p>
            ))}
          </li>
        ))}
      </ol>
      {entries.length > 3 && !all ? (
        <Button size="xs" variant="quiet" className="mt-2 -ml-2" onClick={() => setAll(true)}>
          {t('detail.showAll', { count: entries.length })}
        </Button>
      ) : null}
    </Section>
  );
}

export function HouseholdDetail({
  weddingId,
  household,
  events,
  timezone,
  defaultLocale,
  dietary,
  canWrite,
  linkAccess,
  onAnswers,
}: {
  weddingId: string;
  household: HouseholdDto;
  events: readonly EventDto[];
  timezone: string;
  defaultLocale: Locale;
  dietary: ReadonlyMap<string, string> | null;
  canWrite: boolean;
  /** null without access to invitations. */
  linkAccess: { write: boolean } | null;
  onAnswers: () => void;
}) {
  const t = useTranslations('guests');
  const locale = useLocale() as Locale;
  const label = useEventLabel();
  const invited = events.filter((e) => household.eventIds.includes(e.id));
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
          guestLocale={household.preferredLocale ?? defaultLocale}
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
            <Button size="sm" onClick={onAnswers}>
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
            {t('detail.plusOnes', { count: household.plusOnesAllowed })}
          </p>
        ) : null}
      </Section>

      <Section title={t('detail.contacts')}>
        <div className="grid justify-items-start gap-1">
          {household.phoneE164 ? (
            <a
              href={`tel:${household.phoneE164}`}
              className="inline-flex items-center gap-2 rounded-s text-accent max-md:min-h-11"
            >
              <Phone size={16} aria-hidden="true" />
              <span className="tabular-nums">{household.phoneE164}</span>
            </a>
          ) : null}
          {household.email ? (
            <a
              href={`mailto:${household.email}`}
              className="inline-flex items-center gap-2 rounded-s text-accent break-all max-md:min-h-11"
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
              {t('detail.language', { language: LOCALE_NAMES[household.preferredLocale].name })}
            </p>
          ) : null}
          {household.note ? (
            <p className="mt-1 text-small text-text-secondary wrap-anywhere">{household.note}</p>
          ) : null}
        </div>
      </Section>

      <History
        weddingId={weddingId}
        householdId={household.id}
        events={events}
        timezone={timezone}
      />
    </div>
  );
}
