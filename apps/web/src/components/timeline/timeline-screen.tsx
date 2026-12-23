'use client';

import type { Locale } from '@wp/config/locales';
import type { TimelineDto, TimelineItemDto, TimelineShareDto } from '@wp/core/contracts/timeline';
import { zoneCaption } from '@wp/core/print';
import { reorder, sortSchedule } from '@wp/core/timeline';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, FileDown, Pencil, Plus, TriangleAlert } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type KeyboardEvent } from 'react';
import { UpgradeLink } from '@/components/billing/plan-link';
import { Sprig } from '@/components/botanical/olive-branch';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { IconButton } from '@/components/ui/icon-button';
import { Notice } from '@/components/ui/inline-error';
import { PageHeader } from '@/components/ui/page-header';
import { Tab, TabList, TabPanel, Tabs } from '@/components/ui/tabs';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api/client';
import { useOptimisticMutation } from '@/lib/query/optimistic';
import { ItemDialog } from './item-dialog';
import { Shares } from './shares';

type TimelineEvent = TimelineDto['events'][number];

interface EventHead {
  id: string;
  name: string;
  date: string;
  /** HH:mm */
  startTime: string;
}

interface Move {
  eventId: string;
  itemIds: string[];
}

/** The plan as it will read once the server has stored the new order. */
function applyMove(timeline: TimelineDto, { eventId, itemIds }: Move): TimelineDto {
  return {
    ...timeline,
    events: timeline.events.map((event) => {
      if (event.id !== eventId) return event;
      const changes = reorder(event.items, itemIds);
      if (!changes) return event;
      const byId = new Map(changes.map((change) => [change.id, change]));
      return {
        ...event,
        items: sortSchedule(event.items.map((item) => ({ ...item, ...byId.get(item.id) }))),
        // Recomputed by the server; stale pairs would point at the wrong neighbours.
        overlaps: [],
      };
    }),
  };
}

const buttonId = (item: string, direction: -1 | 1) =>
  `move-${direction < 0 ? 'up' : 'down'}-${item}`;

function Items({
  event,
  canWrite,
  onMove,
  onEdit,
}: {
  event: TimelineEvent;
  canWrite: boolean;
  onMove: (item: TimelineItemDto, direction: -1 | 1) => void;
  onEdit: (item: TimelineItemDto) => void;
}) {
  const t = useTranslations('timeline');
  const byId = new Map(event.items.map((item) => [item.id, item]));
  const warnings = new Map<string, { title: string; same: boolean }[]>();
  for (const { itemIds, sameResponsible } of event.overlaps) {
    const other = byId.get(itemIds[0]);
    if (!other) continue;
    const list = warnings.get(itemIds[1]) ?? [];
    list.push({ title: other.title, same: sameResponsible });
    warnings.set(itemIds[1], list);
  }
  const keys = (item: TimelineItemDto) => (e: KeyboardEvent) => {
    if (!canWrite || !e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    onMove(item, e.key === 'ArrowUp' ? -1 : 1);
  };

  return (
    <ol className="divide-y divide-line border-y border-line-strong">
      {event.items.map((item, i) => (
        <li
          key={item.id}
          onKeyDown={keys(item)}
          className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3 py-3 md:grid-cols-[5rem_minmax(0,1fr)_auto]"
        >
          <div className="tabular-nums">
            <p className="text-display-s font-medium">{item.startTime}</p>
            {item.durationMin ? (
              <p className="text-caption text-text-muted">
                {t('duration', {
                  hours: Math.floor(item.durationMin / 60),
                  minutes: item.durationMin % 60,
                })}
              </p>
            ) : null}
            {item.dayOffset > 0 ? (
              <p className="text-caption text-text-muted">{t('nextDay')}</p>
            ) : null}
          </div>
          <div className="min-w-0">
            <p className="font-medium break-words">{item.title}</p>
            {item.description ? (
              <p className="text-small break-words whitespace-pre-line text-text-secondary">
                {item.description}
              </p>
            ) : null}
            {item.location || item.responsible ? (
              <p className="text-caption break-words text-text-muted">
                {[item.location, item.responsible].filter(Boolean).join(' · ')}
              </p>
            ) : null}
            {warnings.get(item.id)?.map((warning) => (
              <p
                key={warning.title}
                className="mt-1 flex items-start gap-1.5 text-caption text-warn"
              >
                <TriangleAlert size={14} aria-hidden="true" className="mt-px shrink-0" />
                <span className="min-w-0 break-words">
                  {t(warning.same ? 'overlapSame' : 'overlap', { title: warning.title })}
                </span>
              </p>
            ))}
          </div>
          {canWrite ? (
            <div className="col-start-2 flex gap-1 md:col-start-3 md:row-start-1 md:items-start">
              <IconButton
                id={buttonId(item.id, -1)}
                icon={ArrowUp}
                label={t('moveUp', { name: item.title })}
                disabled={i === 0}
                onClick={() => onMove(item, -1)}
              />
              <IconButton
                id={buttonId(item.id, 1)}
                icon={ArrowDown}
                label={t('moveDown', { name: item.title })}
                disabled={i === event.items.length - 1}
                onClick={() => onMove(item, 1)}
              />
              <IconButton
                icon={Pencil}
                label={t('edit', { name: item.title })}
                onClick={() => onEdit(item)}
              />
            </div>
          ) : null}
        </li>
      ))}
    </ol>
  );
}

export function TimelineScreen({
  weddingId,
  events,
  initial,
  initialShares,
  defaultLocale,
  printHref,
}: {
  weddingId: string;
  events: EventHead[];
  initial: TimelineDto;
  initialShares: TimelineShareDto[];
  defaultLocale: Locale;
  /** null when PDF files are not open to this person or plan. */
  printHref: string | null;
}) {
  const t = useTranslations('timeline');
  const tc = useTranslations('common');
  const locale = useLocale() as Locale;
  const router = useRouter();
  const toast = useToast();
  const queryKey = ['timeline', weddingId];
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => api<TimelineDto>(`/weddings/${weddingId}/timeline`, { signal }),
    initialData: initial,
  });
  const timeline = query.data;
  const canWrite = timeline.canWrite && timeline.included;
  const [eventId, setEventId] = useState(
    () => (initial.events.find((e) => e.items.length > 0) ?? initial.events[0])?.id ?? '',
  );
  const [editing, setEditing] = useState<{ item: TimelineItemDto | null } | null>(null);
  const [announcement, setAnnouncement] = useState('');

  const move = useOptimisticMutation<TimelineDto, Move>({
    queryKey,
    mutationFn: (body) => api(`/weddings/${weddingId}/timeline/reorder`, { method: 'POST', body }),
    apply: applyMove,
  });
  const pdf = useMutation({
    mutationFn: () =>
      api(`/weddings/${weddingId}/exports`, {
        method: 'POST',
        body: { kind: 'timeline', eventId, locale: defaultLocale },
      }),
    onSuccess: () => router.push(printHref!),
  });

  const event = timeline.events.find((e) => e.id === eventId) ?? timeline.events[0] ?? null;

  const onMove = (item: TimelineItemDto, direction: -1 | 1) => {
    if (!event) return;
    const ids = event.items.map((i) => i.id);
    const from = ids.indexOf(item.id);
    const to = from + direction;
    if (to < 0 || to >= ids.length) return;
    ids.splice(to, 0, ...ids.splice(from, 1));
    const changes = reorder(event.items, ids);
    if (!changes) {
      toast({ id: 'timeline-range', tone: 'error', message: t('form.outOfRange') });
      return;
    }
    move.mutate({ eventId: event.id, itemIds: ids });
    setAnnouncement(
      t('moved', {
        name: item.title,
        position: to + 1,
        total: ids.length,
        time: changes.find((c) => c.id === item.id)!.startTime,
      }),
    );
    // Moving a row in the document drops the focus; keep it on the same control.
    const focused = document.activeElement?.id;
    requestAnimationFrame(() => {
      if (!focused) return;
      const same = document.getElementById(focused) as HTMLButtonElement | null;
      const other = document.getElementById(buttonId(item.id, direction < 0 ? 1 : -1));
      (same && !same.disabled ? same : other)?.focus();
    });
  };

  return (
    <div className="grid grid-cols-1 gap-6">
      <PageHeader
        title={t('title')}
        description={t('description')}
        className="mb-0"
        actions={
          printHref && timeline.included && event && event.items.length > 0 ? (
            <Button icon={FileDown} loading={pdf.isPending} onClick={() => pdf.mutate()}>
              {t('pdf')}
            </Button>
          ) : null
        }
      />
      {!timeline.included ? (
        <Notice action={<UpgradeLink from="timeline" />}>{t('notIncluded')}</Notice>
      ) : !timeline.canWrite ? (
        <Notice>{t('readOnly')}</Notice>
      ) : null}
      {query.isError ? (
        <Notice
          tone="warn"
          action={
            <Button size="sm" onClick={() => void query.refetch()}>
              {tc('retry')}
            </Button>
          }
        >
          {tc('errorBody')}
        </Notice>
      ) : null}

      {!event ? (
        <p className="text-text-muted">{t('noEvents')}</p>
      ) : (
        <div className="grid grid-cols-1 items-start gap-10 lg:grid-cols-[minmax(0,1fr)_22rem]">
          <Tabs value={event.id} onValueChange={setEventId}>
            {timeline.events.length > 1 ? (
              <TabList aria-label={t('eventsLabel')}>
                {timeline.events.map((e) => (
                  <Tab key={e.id} value={e.id} count={e.items.length}>
                    {events.find((head) => head.id === e.id)?.name ?? e.kind}
                  </Tab>
                ))}
              </TabList>
            ) : null}
            <TabPanel value={event.id} className="grid grid-cols-1 gap-4 pt-4">
              <p className="text-small text-text-muted">
                {events.find((head) => head.id === event.id)?.date}
                {' · '}
                {t('zone', {
                  zone: zoneCaption(event.zone.timezone, locale, event.zone.label),
                })}
              </p>
              {event.items.length === 0 ? (
                <EmptyState
                  className="py-2"
                  ornament={<Sprig />}
                  title={t('emptyTitle')}
                  description={t('emptyBody')}
                  action={
                    canWrite ? (
                      <Button
                        variant="primary"
                        icon={Plus}
                        onClick={() => setEditing({ item: null })}
                      >
                        {t('addItem')}
                      </Button>
                    ) : null
                  }
                />
              ) : (
                <>
                  <Items
                    event={event}
                    canWrite={canWrite}
                    onMove={onMove}
                    onEdit={(item) => setEditing({ item })}
                  />
                  {canWrite ? (
                    <>
                      <Button
                        variant="primary"
                        icon={Plus}
                        className="justify-self-start"
                        onClick={() => setEditing({ item: null })}
                      >
                        {t('addItem')}
                      </Button>
                      <p className="text-caption text-text-muted">{t('reorderHint')}</p>
                    </>
                  ) : null}
                </>
              )}
            </TabPanel>
          </Tabs>
          <Shares
            weddingId={weddingId}
            events={events}
            initial={initialShares}
            canCreate={canWrite}
            canRevoke={timeline.canWrite}
          />
        </div>
      )}
      <p role="status" className="sr-only">
        {announcement}
      </p>
      {editing && event ? (
        <ItemDialog
          weddingId={weddingId}
          eventId={event.id}
          eventStart={events.find((head) => head.id === event.id)?.startTime ?? ''}
          item={editing.item}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </div>
  );
}
