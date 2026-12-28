'use client';

import type { Locale } from '@wp/config/locales';
import type { DayContactDto } from '@wp/core/contracts/day-contacts';
import type { TimelineDto, TimelineItemDto } from '@wp/core/contracts/timeline';
import { zoneCaption } from '@wp/core/print';
import { reorder, sortSchedule } from '@wp/core/timeline';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, FileDown, Pencil, Plus, TriangleAlert } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type KeyboardEvent } from 'react';
import { UpgradeLink } from '@/components/billing/plan-link';
import { Sprig } from '@/components/botanical/sprig';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { IconButton } from '@/components/ui/icon-button';
import { Notice } from '@/components/ui/inline-error';
import { Tab, TabList, TabPanel, Tabs } from '@/components/ui/tabs';
import { useToast } from '@/components/ui/toast';
import type { ShareSettings } from '@/i18n/timeline-messages';
import { ApiError } from '@/lib/api/client';
import { dayPlanWrite, planExportsKey, refreshEvents } from '@/lib/query/day-plan';
import { useOptimisticMutation } from '@/lib/query/optimistic';
import { CallLink } from './call-link';
import { itemDetails, editorEvent, responsibleCall } from './contact-model';
import { LoadingRows, QueryError, useDayPlanRevision, useScheduleQueries } from './query-state';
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
  contacts,
  canWrite,
  onMove,
  onEdit,
}: {
  event: TimelineEvent;
  contacts: ReadonlyMap<string, DayContactDto>;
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
      {event.items.map((item, i) => {
        const call = responsibleCall(item.responsibleContact, contacts);
        return (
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
              {item.location || item.responsible || item.responsibleContact ? (
                <p className="text-caption wrap-anywhere text-text-muted">{itemDetails(item)}</p>
              ) : null}
              {call ? <CallLink name={call.name} phone={call.phoneE164} /> : null}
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
        );
      })}
    </ol>
  );
}

interface ScreenProps {
  weddingId: string;
  events: EventHead[];
  sharing: ShareSettings;
  canPrint: boolean;
  defaultLocale: Locale;
}

export function TimelineScreen(props: ScreenProps) {
  const plan = useScheduleQueries(props.weddingId, props.canPrint);
  const revision = useDayPlanRevision(props.weddingId);
  return <Schedule key={revision} {...props} {...plan} />;
}

function Schedule({
  weddingId,
  events,
  sharing,
  canPrint,
  defaultLocale,
  contacts,
  links,
  query,
  print,
}: ScreenProps & ReturnType<typeof useScheduleQueries>) {
  const t = useTranslations('timeline');
  const locale = useLocale() as Locale;
  const router = useRouter();
  const toast = useToast();
  const client = useQueryClient();
  const queryKey = ['timeline', weddingId];
  const timeline = query.data;
  const canWrite = Boolean(timeline?.canWrite && timeline.included);
  const [selected, setEventId] = useState('');
  const event =
    timeline?.events.find((e) => e.id === selected) ??
    timeline?.events.find((e) => e.items.length > 0) ??
    timeline?.events[0];
  if (timeline && selected !== (event?.id ?? '')) setEventId(event?.id ?? '');
  const [editing, setEditing] = useState<{ eventId: string; item: TimelineItemDto | null } | null>(
    null,
  );
  const available = events.filter((head) => editorEvent(head.id, timeline?.events ?? [], events));
  const canEdit = canWrite && available.some((head) => head.id === event?.id);
  const [announcement, setAnnouncement] = useState('');

  const move = useOptimisticMutation<TimelineDto, Move>({
    queryKey,
    mutationFn: (body) =>
      dayPlanWrite(client, weddingId, `/weddings/${weddingId}/timeline/reorder`, {
        method: 'POST',
        body,
      }),
    apply: applyMove,
  });
  const pdf = useMutation({
    mutationKey: planExportsKey(weddingId),
    mutationFn: () =>
      dayPlanWrite(client, weddingId, `/weddings/${weddingId}/exports`, {
        method: 'POST',
        body: { kind: 'timeline', eventId: event?.id, locale: defaultLocale },
      }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['exports', weddingId] });
      router.push(`/app/w/${weddingId}/print`);
    },
  });

  if (
    editing &&
    (!canWrite || (editing.item && !available.some((head) => head.id === editing.eventId)))
  )
    setEditing(null);
  if (!timeline) {
    const error = query.error ?? contacts.error ?? links.error ?? print.error;
    return (
      <>
        {query.isPending || query.isFetching ? (
          <LoadingRows />
        ) : (
          <QueryError
            query={{
              error: error ?? new ApiError('forbidden', 403),
              refetch: () => refreshEvents(client, weddingId),
            }}
          />
        )}
        {query.isError && links.data ? (
          <Shares
            weddingId={weddingId}
            events={events}
            canCreate={false}
            hasEvents={false}
            sharing={sharing}
            query={links}
          />
        ) : null}
      </>
    );
  }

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
      {canPrint &&
      print.data?.pdfIncluded &&
      timeline.included &&
      event &&
      event.items.length > 0 ? (
        <Button
          className="justify-self-end"
          icon={FileDown}
          loading={pdf.isPending}
          onClick={() => pdf.mutate()}
        >
          {t('pdf')}
        </Button>
      ) : null}
      {!timeline.included ? (
        <Notice action={<UpgradeLink from="timeline" />}>{t('notIncluded')}</Notice>
      ) : !timeline.canWrite ? (
        <Notice>{t('readOnly')}</Notice>
      ) : null}
      {query.isError ? <QueryError query={query} /> : null}
      {contacts.isError ? <QueryError query={contacts} /> : null}
      {canPrint && print.isError ? <QueryError query={print} /> : null}
      <div className="grid grid-cols-1 items-start gap-10 lg:grid-cols-[minmax(0,1fr)_22rem]">
        {!event ? (
          <p className="text-text-muted">{t('noEvents')}</p>
        ) : (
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
                    canEdit ? (
                      <Button
                        variant="primary"
                        icon={Plus}
                        onClick={() => setEditing({ eventId: event.id, item: null })}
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
                    contacts={new Map(contacts.data?.contacts.map((c) => [c.id, c]))}
                    canWrite={canEdit}
                    onMove={onMove}
                    onEdit={(item) => setEditing({ eventId: event.id, item })}
                  />
                  {canEdit ? (
                    <>
                      <Button
                        variant="primary"
                        icon={Plus}
                        className="justify-self-start"
                        onClick={() => setEditing({ eventId: event.id, item: null })}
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
        )}
        <Shares
          weddingId={weddingId}
          events={events}
          hasEvents={Boolean(event)}
          canCreate={canWrite && contacts.data?.canWrite === true}
          query={links}
          sharing={sharing}
        />
      </div>
      <p role="status" className="sr-only">
        {announcement}
      </p>
      {editing && canWrite ? (
        <ItemDialog
          weddingId={weddingId}
          eventId={editing.eventId}
          events={available}
          item={editing.item}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </div>
  );
}
