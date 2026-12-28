'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { Locale } from '@wp/config/locales';
import type { EventDto, EventListDto } from '@wp/core/contracts/events';
import { ArrowDown, ArrowUp, ChevronRight, Plus } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { Sprig } from '@/components/botanical/sprig';
import { useEventLabel } from '@/components/guests/toolbar';
import { useEvents } from '@/components/guests/queries';
import { dayMonth } from '@/components/wedding/when';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { IconButton } from '@/components/ui/icon-button';
import { Notice } from '@/components/ui/inline-error';
import { api } from '@/lib/api/client';
import { refreshEvents } from '@/lib/query/day-plan';
import { localized } from './event-text';
import { EventPanel } from './event-panel';

export function EventsSettings({
  weddingId,
  initial,
  weddingDate,
  locales,
  households,
  canWrite,
}: {
  weddingId: string;
  initial: EventListDto;
  weddingDate: string;
  locales: readonly Locale[];
  households: number;
  canWrite: boolean;
}) {
  const t = useTranslations('events');
  const locale = useLocale() as Locale;
  const label = useEventLabel();
  const client = useQueryClient();
  const events = useEvents(weddingId, initial).data.events;
  const [open, setOpen] = useState<string | 'new' | null>(null);
  const current = events.find((e) => e.id === open);
  const key = ['events', weddingId];
  const refresh = () => client.invalidateQueries({ queryKey: key });

  const reorder = useMutation({
    mutationFn: (ids: string[]) =>
      api<EventListDto>(`/weddings/${weddingId}/events/order`, {
        method: 'PUT',
        body: { eventIds: ids },
      }),
    onMutate: (ids) => {
      client.setQueryData<EventListDto>(
        key,
        (data) => data && { events: ids.map((id) => data.events.find((e) => e.id === id)!) },
      );
    },
    onSettled: refresh,
  });
  const move = (index: number, by: number) => {
    const ids = events.map((e) => e.id);
    [ids[index], ids[index + by]] = [ids[index + by]!, ids[index]!];
    reorder.mutate(ids);
  };
  const add = (
    <Button
      variant={events.length === 0 ? 'primary' : 'secondary'}
      icon={Plus}
      onClick={() => setOpen('new')}
    >
      {t('add')}
    </Button>
  );
  const summary = (event: EventDto) =>
    [`${dayMonth(event.date, locale)}, ${event.startTime}`, event.venueName]
      .filter(Boolean)
      .join(' · ');

  return (
    <div className="max-w-3xl">
      {canWrite ? null : <Notice className="mb-4">{t('readOnly')}</Notice>}
      {events.length === 0 ? (
        <EmptyState
          ornament={<Sprig />}
          title={t('emptyTitle')}
          description={t('emptyBody')}
          action={canWrite ? add : null}
        />
      ) : (
        <>
          <ul className="border-t border-line-strong">
            {events.map((event, index) => (
              <li key={event.id} className="flex items-center gap-1 border-b border-line">
                <button
                  type="button"
                  onClick={() => setOpen(event.id)}
                  className="flex min-h-18 min-w-0 flex-1 items-center gap-3 py-3 text-left -outline-offset-2 hover:bg-surface md:px-3"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block text-body-touch font-medium wrap-anywhere">
                      {label(event)}
                    </span>
                    <span className="block text-small text-text-muted tabular-nums wrap-anywhere">
                      {summary(event)}
                    </span>
                    <span className="block text-caption text-text-muted wrap-anywhere">
                      {event.menu.length > 0
                        ? t('menuList', {
                            dishes: event.menu.map((o) => localized(o.label, locale)).join(', '),
                          })
                        : t('noMenu')}
                    </span>
                  </span>
                  <ChevronRight size={16} aria-hidden="true" className="text-text-muted" />
                </button>
                {canWrite && events.length > 1 ? (
                  <span className="flex flex-col md:flex-row">
                    <IconButton
                      icon={ArrowUp}
                      size="sm"
                      label={t('moveUp', { name: label(event) })}
                      disabled={index === 0}
                      onClick={() => move(index, -1)}
                    />
                    <IconButton
                      icon={ArrowDown}
                      size="sm"
                      label={t('moveDown', { name: label(event) })}
                      disabled={index === events.length - 1}
                      onClick={() => move(index, 1)}
                    />
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
          {canWrite ? <div className="mt-4">{add}</div> : null}
        </>
      )}
      {open === 'new' || current ? (
        <EventPanel
          key={open}
          weddingId={weddingId}
          event={current}
          weddingDate={weddingDate}
          locales={locales}
          households={households}
          canWrite={canWrite}
          title={current ? label(current) : t('newTitle')}
          onClose={() => setOpen(null)}
          onSaved={(event) => setOpen(event.id)}
          onChanged={() => refreshEvents(client, weddingId)}
        />
      ) : null}
    </div>
  );
}
