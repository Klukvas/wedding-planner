'use client';

import { useInfiniteQuery } from '@tanstack/react-query';
import type { Locale } from '@wp/config/locales';
import type { HistoryEntryDto, HouseholdHistoryDto } from '@wp/core/contracts/history';
import { useLocale, useTranslations } from 'next-intl';
import { eventName, localized } from '@/components/events/event-text';
import { describeChanges } from '@/components/overview/changes';
import { when } from '@/components/wedding/when';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { api } from '@/lib/api/client';
import { guestKeys, weddingPath } from './queries';

/** Replies, sends and the link's life of one household, newest first. */
export function HouseholdHistory({
  weddingId,
  householdId,
  timezone,
}: {
  weddingId: string;
  householdId: string;
  timezone: string;
}) {
  const t = useTranslations('guests.historyLog');
  const actor = useTranslations('guests.actor');
  const channel = useTranslations('guests.channel');
  const changes = useTranslations('guests.changes');
  const kinds = useTranslations('events.kind');
  const locale = useLocale() as Locale;
  const history = useInfiniteQuery({
    // Under the guest keys, so every change to the list reads the history again.
    queryKey: [...guestKeys.all(weddingId), 'history', householdId],
    queryFn: ({ pageParam, signal }) =>
      api<HouseholdHistoryDto>(
        `${weddingPath(weddingId)}/households/${householdId}/history?limit=8` +
          (pageParam ? `&before=${encodeURIComponent(pageParam)}` : ''),
        { signal },
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextBefore,
  });

  if (history.isPending) return <Skeleton className="h-16 w-full" />;
  if (!history.data) return <p className="text-small text-text-muted">{t('failed')}</p>;

  const names = {
    event: (id: string) => {
      const event = history.data.pages.flatMap((p) => p.events).find((e) => e.id === id);
      return event && eventName(event, locale, (kind) => kinds(kind));
    },
    dish: (id: string) => {
      const dish = history.data.pages.flatMap((p) => p.dishes).find((d) => d.id === id);
      return dish && localized(dish.label, locale);
    },
  };

  const lines = (entry: HistoryEntryDto): string[] => {
    switch (entry.kind) {
      case 'response':
        return describeChanges(
          {
            seq: 0,
            createdAt: entry.at,
            actorType: entry.actorType,
            householdId,
            householdName: '',
            changes: entry.changes,
          },
          (key, values) => changes(key as 'message', values),
          names,
        );
      case 'delivery': {
        const values = { channel: channel(entry.channel) };
        const reminder = entry.purpose === 'reminder';
        if (entry.status === 'failed')
          return [t(reminder ? 'reminderFailed' : 'failedSend', values)];
        if (entry.status === 'queued') return [t(reminder ? 'reminderQueued' : 'queued', values)];
        return [t(reminder ? 'reminded' : 'sent', values)];
      }
      case 'link':
        return [t(`link.${entry.event}`)];
      case 'regroup':
        return [t(`regroup.${entry.event}`, { name: entry.otherName, count: entry.guests })];
    }
  };
  const who = (entry: HistoryEntryDto) => {
    if (entry.kind === 'link') return null;
    if (entry.kind === 'response') return entry.byName ?? actor(entry.actorType);
    if (entry.kind === 'regroup') return entry.byName;
    return entry.byName ?? actor('system');
  };

  const entries = history.data.pages
    .flatMap((page) => page.entries)
    .map((entry) => ({ entry, text: lines(entry) }))
    .filter((item) => item.text.length > 0);
  if (entries.length === 0) return <p className="text-small text-text-muted">{t('empty')}</p>;

  return (
    <>
      <ol className="grid gap-3">
        {entries.map(({ entry, text }) => (
          <li key={`${entry.kind}-${entry.id}`}>
            <p className="text-caption text-text-muted tabular-nums">
              {[when(entry.at, locale, timezone), who(entry)].filter(Boolean).join(' · ')}
            </p>
            {text.map((line, index) => (
              <p key={index} className="text-small wrap-anywhere">
                {line}
              </p>
            ))}
          </li>
        ))}
      </ol>
      {history.hasNextPage ? (
        <Button
          size="xs"
          variant="quiet"
          className="mt-2 -ml-2"
          loading={history.isFetchingNextPage}
          onClick={() => void history.fetchNextPage()}
        >
          {t('older')}
        </Button>
      ) : null}
    </>
  );
}
