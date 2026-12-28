'use client';

import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import type { Locale } from '@wp/config/locales';
import type { FeedDto } from '@wp/core/contracts/rsvp';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { eventName, localized } from '@/components/events/event-text';
import { describeChanges } from '@/components/overview/changes';
import { when } from '@/components/wedding/when';
import { Button } from '@/components/ui/button';
import { Chip, ChipGroup } from '@/components/ui/chips';
import { EmptyState } from '@/components/ui/empty-state';
import { Notice } from '@/components/ui/inline-error';
import { LoadingRows, QueryError } from '@/components/timeline/query-state';
import { SearchInput } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { api } from '@/lib/api/client';
import { guestSnapshot } from '@/lib/query/day-plan';
import { useLiveFeed } from '@/lib/query/live';
import {
  FEED_AUTHORS,
  FEED_TOPICS,
  feedState,
  filterFeed,
  freshEntries,
  type FeedAuthor,
  type FeedTopic,
} from './model';

export function FeedScreen({
  weddingId,
  timezone,
  initial,
}: {
  weddingId: string;
  timezone: string;
  initial: FeedDto;
}) {
  const t = useTranslations('feed');
  const changes = useTranslations('guests.changes');
  const kinds = useTranslations('events.kind');
  const locale = useLocale() as Locale;
  const [author, setAuthor] = useState<FeedAuthor>('all');
  const [topic, setTopic] = useState<FeedTopic>('all');
  const [search, setSearch] = useState('');
  const client = useQueryClient();

  const feed = useInfiniteQuery({
    queryKey: ['feed', weddingId],
    queryFn: ({ pageParam, signal }) =>
      api<FeedDto>(
        `/weddings/${weddingId}/feed?limit=30${pageParam ? `&before=${pageParam}` : ''}`,
        { signal },
      ),
    initialPageParam: null as number | null,
    getNextPageParam: (page) => page.nextBefore,
    ...guestSnapshot(client, weddingId, { pages: [initial], pageParams: [null] }),
  });
  const pages = feed.data?.pages ?? [];

  // What was new when the page was opened stays marked while it is read.
  const [opened] = useState(() => ({
    unread: initial.unread ?? 0,
    head: initial.entries[0]?.seq ?? 0,
  }));
  const newest = pages[0]?.entries[0]?.seq ?? 0;
  const unseen = Boolean(feed.data) && (opened.unread > 0 || newest > opened.head);
  useEffect(() => {
    if (!unseen) return;
    api(`/weddings/${weddingId}/feed/seen`, { method: 'POST' }).catch(() => undefined);
  }, [unseen, newest, weddingId]);
  useLiveFeed(weddingId, () => void client.invalidateQueries({ queryKey: ['feed', weddingId] }));

  const names = {
    event: (id: string) => {
      const event = pages.flatMap((p) => p.events).find((e) => e.id === id);
      return event && eventName(event, locale, (kind) => kinds(kind));
    },
    dish: (id: string) => {
      const dish = pages.flatMap((p) => p.dishes).find((d) => d.id === id);
      return dish && localized(dish.label, locale);
    },
  };
  const all = pages.flatMap((p) => p.entries);
  const fresh = freshEntries(all, opened);
  const shown = filterFeed(all, { author, topic, search })
    .map((entry) => ({
      entry,
      lines: describeChanges(entry, (key, values) => changes(key as 'message', values), names),
    }))
    .filter((item) => item.lines.length > 0);

  const state = feedState(feed);
  if (state === 'error') return <QueryError query={feed} />;
  if (state === 'loading') return <LoadingRows />;
  if (state === 'empty') {
    return <EmptyState level={2} title={t('emptyTitle')} description={t('empty')} />;
  }
  return (
    <div className="max-w-170">
      <div className="mb-4 grid gap-3">
        <ChipGroup label={t('author.label')}>
          {FEED_AUTHORS.map((value) => (
            <Chip key={value} active={author === value} onClick={() => setAuthor(value)}>
              {t(`author.${value}`)}
            </Chip>
          ))}
        </ChipGroup>
        <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_14rem]">
          <SearchInput
            value={search}
            onValueChange={setSearch}
            aria-label={t('search')}
            placeholder={t('search')}
          />
          <Select
            aria-label={t('topic.label')}
            value={topic}
            onValueChange={(value) => setTopic(value as FeedTopic)}
            options={FEED_TOPICS.map((value) => ({ value, label: t(`topic.${value}`) }))}
          />
        </div>
      </div>

      <p role="status" className="sr-only">
        {t('found', { count: shown.length })}
      </p>
      {shown.length === 0 ? (
        <p className="border-y border-line py-8 text-center text-text-muted">{t('noMatch')}</p>
      ) : (
        <ol className="border-t border-line-strong">
          {shown.map(({ entry, lines }) => {
            const isNew = fresh.has(entry.seq);
            return (
              <li key={entry.seq} className="border-b border-line">
                <Link
                  href={`/app/w/${weddingId}/guests?household=${entry.householdId}`}
                  className="flex gap-3 py-4 -outline-offset-2 transition-colors hover:bg-surface"
                >
                  {fresh.size > 0 ? (
                    <span aria-hidden="true" className="w-2 shrink-0 pt-2">
                      {isNew ? <span className="block size-2 rounded-full bg-accent" /> : null}
                    </span>
                  ) : null}
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium wrap-anywhere">
                      {entry.householdName}
                      {isNew ? <span className="sr-only"> — {t('new')}</span> : null}
                    </span>
                    {lines.map((line, index) => (
                      <span key={index} className="block text-text-secondary wrap-anywhere">
                        {line}
                      </span>
                    ))}
                    <span className="mt-1 block text-caption text-text-muted tabular-nums">
                      {when(entry.createdAt, locale, timezone)}
                      {entry.actorType === 'guest' ? '' : ` · ${t('byTeam')}`}
                    </span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ol>
      )}

      {feed.isFetchNextPageError ? (
        <Notice tone="warn" className="mt-4">
          {t('failed')}
        </Notice>
      ) : null}
      {feed.hasNextPage ? (
        <Button
          className="mt-4"
          loading={feed.isFetchingNextPage}
          onClick={() => void feed.fetchNextPage()}
        >
          {t('older')}
        </Button>
      ) : null}
    </div>
  );
}
